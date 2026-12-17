//! ZJU WebVPN (wengine / wrdvpn) client.
//!
//! The gateway exposes internal sites as reverse-proxied paths:
//! `https://webvpn.zju.edu.cn/<scheme>[-<port>]/<encrypted-host>/<path>?vpn-12-o2-<host>&<query>`.
//! Host names are encrypted with AES-128-CFB using a fixed key/IV; the login password is
//! encrypted with AES-128-CFB using key/IV parameters embedded in the login page script.
use aes::cipher::{AsyncStreamCipher, KeyIvInit};
use anyhow::{anyhow, bail, Context, Result};
use log::info;
use reqwest::cookie::Jar;
use reqwest::header::{HeaderMap, HeaderValue, CONTENT_TYPE, ORIGIN, REFERER, USER_AGENT};
use reqwest::redirect::Policy;
use reqwest::Client;
use serde::Serialize;
use serde_json::Value;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};
use tokio::sync::Mutex;
use url::Url;

pub const WEBVPN_BASE: &str = "https://webvpn.zju.edu.cn";
pub const TICKET_COOKIE: &str = "wengine_vpn_ticketwebvpn_zju_edu_cn";
const URL_KEY: &str = "wrdvpnisthebest!";
const USER_AGENT_VALUE: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36";
const CREDENTIAL_SERVICE: &str = "zju-assist";
const CREDENTIAL_USER: &str = "webvpn";
/// Do not auto-retry a failed password/2FA login within this window; repeated failures
/// can lock the network account.
const AUTO_FAILURE_COOLDOWN: Duration = Duration::from_secs(60);

type Aes128CfbEnc = cfb_mode::Encryptor<aes::Aes128>;
type Aes128CfbDec = cfb_mode::Decryptor<aes::Aes128>;

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
}

fn hex_decode(text: &str) -> Option<Vec<u8>> {
    if text.len() % 2 != 0 || !text.is_ascii() {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).ok())
        .collect()
}

fn cfb_encrypt(plain: &[u8], key: &[u8], iv: &[u8]) -> Result<Vec<u8>> {
    let key: [u8; 16] = key
        .try_into()
        .map_err(|_| anyhow!("WebVPN 加密参数长度无效"))?;
    let iv: [u8; 16] = iv
        .try_into()
        .map_err(|_| anyhow!("WebVPN 加密参数长度无效"))?;
    let mut buf = plain.to_vec();
    let cipher = Aes128CfbEnc::new(&key.into(), &iv.into());
    cipher.encrypt(&mut buf);
    Ok(buf)
}

fn cfb_decrypt(ciphertext: &[u8], key: &[u8], iv: &[u8]) -> Result<Vec<u8>> {
    let key: [u8; 16] = key
        .try_into()
        .map_err(|_| anyhow!("WebVPN 加密参数长度无效"))?;
    let iv: [u8; 16] = iv
        .try_into()
        .map_err(|_| anyhow!("WebVPN 加密参数长度无效"))?;
    let mut buf = ciphertext.to_vec();
    let cipher = Aes128CfbDec::new(&key.into(), &iv.into());
    cipher.decrypt(&mut buf);
    Ok(buf)
}

/// Encrypts the WebVPN login password exactly like the login page script:
/// right-pad the UTF-16 text with `'0'` to a 16-character boundary, AES-128-CFB,
/// then return `hex(iv) + hex(ciphertext)` truncated to the original UTF-16 length.
pub fn encrypt_password(password: &str, key: &str, iv: &str) -> Result<String> {
    let text_len = password.encode_utf16().count();
    let mut text = password.to_owned();
    if text_len % 16 != 0 {
        for _ in 0..(16 - text_len % 16) {
            text.push('0');
        }
    }
    let encrypted = cfb_encrypt(text.as_bytes(), key.as_bytes(), iv.as_bytes())?;
    let mut out = hex_encode(iv.as_bytes());
    out.push_str(&hex_encode(&encrypted));
    out.truncate(iv.len() * 2 + text_len * 2);
    Ok(out)
}

/// Encrypts a target host name for a WebVPN URL.
pub fn encode_host(host: &str) -> Result<String> {
    let key = URL_KEY.as_bytes();
    let encrypted = cfb_encrypt(host.to_ascii_lowercase().as_bytes(), key, key)?;
    Ok(format!("{}{}", hex_encode(key), hex_encode(&encrypted)))
}

/// Decrypts a WebVPN host segment.
pub fn decode_host(encoded: &str) -> Option<String> {
    let key = URL_KEY.as_bytes();
    let prefix = hex_encode(key);
    let rest = encoded.strip_prefix(&prefix)?;
    let bytes = hex_decode(rest)?;
    let plain = cfb_decrypt(&bytes, key, key).ok()?;
    let host = String::from_utf8(plain).ok()?;
    if host.is_empty()
        || host
            .chars()
            .any(|c| !(c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == ':'))
    {
        return None;
    }
    Some(host)
}

/// Whether a URL host belongs to ZJU campus sites that should travel through WebVPN.
pub fn is_campus_host(host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    matches!(host.as_str(), "zju.edu.cn") || host.ends_with(".zju.edu.cn")
}

/// Hosts that stay direct even in WebVPN mode. Only the gateway itself must never be
/// wrapped: on many off-campus networks every other `*.zju.edu.cn` host (including
/// `zjuam.zju.edu.cn`) is blocked at the network layer while WebVPN remains reachable.
pub fn is_direct_host(host: &str) -> bool {
    host.eq_ignore_ascii_case("webvpn.zju.edu.cn")
}

pub fn should_rewrite(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url
            .host_str()
            .is_some_and(|host| is_campus_host(host) && !is_direct_host(host))
}

/// Converts a real URL into its WebVPN gateway form.
///
/// The `vpn-12-o2-<host>` marker must be the **first** query parameter: the gateway only
/// treats it as its routing marker when it leads the query string, strips it from the
/// forwarded query, and rewrites upstream `Location` headers correctly. Appending it at the
/// end leaks the marker into the target query and makes CAS service redirects loop back to
/// the login page.
pub fn rewrite_url(real: &Url) -> Result<Url> {
    if real.host_str() == Some("webvpn.zju.edu.cn") {
        return Ok(real.clone());
    }
    let host = real
        .host_str()
        .ok_or_else(|| anyhow!("URL 缺少主机名"))?
        .to_ascii_lowercase();
    let scheme = real.scheme();
    let scheme_part = match real.port() {
        None => scheme.to_owned(),
        Some(port) if (scheme == "https" && port == 443) || (scheme == "http" && port == 80) => {
            scheme.to_owned()
        }
        Some(port) => format!("{scheme}-{port}"),
    };
    let encoded = encode_host(&host)?;
    let query = real.query().unwrap_or("");
    let mut text = format!("{WEBVPN_BASE}/{scheme_part}/{encoded}{}?", real.path());
    text.push_str("vpn-12-o2-");
    text.push_str(&host);
    if !query.is_empty() {
        text.push('&');
        text.push_str(query);
    }
    Url::parse(&text).map_err(|error| anyhow!("无法生成 WebVPN 地址：{error}"))
}

/// Parses a WebVPN path segment (`/<scheme>[-<port>]/<encoded-host>/<path>`).
fn parse_webvpn_parts(url: &Url) -> Option<(&str, u16, String, String)> {
    let rest = url.path().strip_prefix('/')?;
    let (scheme_part, after_scheme) = rest.split_once('/')?;
    let (scheme, port) = match scheme_part.split_once('-') {
        Some((scheme, port)) => (scheme, port.parse::<u16>().ok()?),
        None => (scheme_part, 0),
    };
    if !matches!(scheme, "http" | "https") {
        return None;
    }
    let (encoded_host, target_path) = after_scheme.split_once('/')?;
    let host = decode_host(encoded_host)?;
    Some((scheme, port, host, format!("/{target_path}")))
}

fn strip_vpn_query_params(query: &str) -> String {
    query
        .split('&')
        .filter(|pair| {
            let key = pair.split_once('=').map(|(key, _)| key).unwrap_or(pair);
            !key.starts_with("vpn-12-o2-")
        })
        .collect::<Vec<_>>()
        .join("&")
}

/// Converts a WebVPN gateway URL back to the real target URL. Non-WebVPN URLs are returned unchanged.
pub fn unwrap_url(url: &Url) -> Url {
    if url.host_str() != Some("webvpn.zju.edu.cn") {
        return url.clone();
    }
    let Some((scheme, port, host, path)) = parse_webvpn_parts(url) else {
        return url.clone();
    };
    let authority = if port == 0 {
        host
    } else {
        format!("{host}:{port}")
    };
    let mut text = format!("{scheme}://{authority}{path}");
    let query = strip_vpn_query_params(url.query().unwrap_or(""));
    if !query.is_empty() {
        text.push('?');
        text.push_str(&query);
    }
    Url::parse(&text).unwrap_or_else(|_| url.clone())
}

/// Whether a redirect target points at the WebVPN login page (session expired/missing).
pub fn is_webvpn_login_url(url: &Url) -> bool {
    url.host_str() == Some("webvpn.zju.edu.cn") && url.path() == "/login"
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum WebVpnLoginOutcome {
    Connected,
    NeedPhoneCode { phone: String },
    NeedTotp,
}

#[derive(Debug, Clone, Serialize)]
pub struct WebVpnStatus {
    pub connected: bool,
    pub username: Option<String>,
    pub saved_username: Option<String>,
    pub pending_second_step: bool,
    pub phone: Option<String>,
    pub totp: bool,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SecondStepKind {
    Phone,
    Totp,
}

struct PendingLogin {
    kind: SecondStepKind,
    phone: Option<String>,
    username: String,
    password: String,
    remember: bool,
    explicit: bool,
    jar: Arc<Jar>,
}

struct GatewayState {
    jar: Arc<Jar>,
    username: Option<String>,
    password: Option<String>,
    pending: Option<PendingLogin>,
    last_error: Option<String>,
    last_failure: Option<(Instant, String)>,
}

struct LoginPageFields {
    csrf: String,
    captcha_id: String,
    key: String,
    iv: String,
}

fn parse_login_page(html: &str) -> Result<LoginPageFields> {
    let capture = |pattern: &str| -> Option<String> {
        let re = regex::Regex::new(pattern).ok()?;
        re.captures(html)
            .and_then(|cap| cap.get(1).map(|m| m.as_str().to_owned()))
    };
    let csrf = capture(r#"name="_csrf"\s+value="([^"]+)""#)
        .or_else(|| capture(r#"value="([^"]+)"\s+name="_csrf""#))
        .ok_or_else(|| anyhow!("WebVPN 登录页缺少 _csrf 字段"))?;
    let captcha_id = capture(r#"name="captcha_id"\s+value="([^"]+)""#)
        .or_else(|| capture(r#"value="([^"]+)"\s+name="captcha_id""#))
        .ok_or_else(|| anyhow!("WebVPN 登录页缺少 captcha_id 字段"))?;
    let keyiv = regex::Regex::new(r#"encrypt\s*\([^,]+,\s*"([^"]+)"\s*,\s*"([^"]+)"\s*\)"#)
        .ok()
        .and_then(|re| {
            re.captures(html)
                .map(|cap| (cap[1].to_owned(), cap[2].to_owned()))
        })
        .ok_or_else(|| anyhow!("WebVPN 登录页未找到密码加密参数"))?;
    Ok(LoginPageFields {
        csrf,
        captcha_id,
        key: keyiv.0,
        iv: keyiv.1,
    })
}

fn gateway_client(jar: Arc<Jar>, timeout: Duration, no_proxy: bool) -> Result<Client> {
    let builder = Client::builder()
        .cookie_provider(jar)
        .redirect(Policy::limited(5))
        .timeout(timeout)
        .connect_timeout(Duration::from_secs(10))
        .default_headers({
            let mut headers = HeaderMap::new();
            headers.insert(USER_AGENT, HeaderValue::from_static(USER_AGENT_VALUE));
            headers.insert(
                "Accept",
                HeaderValue::from_static("application/json, text/plain, */*"),
            );
            headers
        });
    let builder = if no_proxy {
        builder.no_proxy()
    } else {
        builder
    };
    builder.build().context("无法创建 WebVPN 客户端")
}

async fn fetch_login_page(
    client: &Client,
    login_url: &str,
) -> Result<reqwest::Response, reqwest::Error> {
    client
        .get(login_url)
        .header(REFERER, format!("{WEBVPN_BASE}/"))
        .send()
        .await
}

async fn send_second_step(pending: &PendingLogin, code: &str) -> Result<String> {
    let client = gateway_client(pending.jar.clone(), Duration::from_secs(15), false)?;
    let form = [("username", pending.username.as_str()), ("code", code)];
    let response = client
        .post(format!("{WEBVPN_BASE}/do-second-login"))
        .header(
            CONTENT_TYPE,
            "application/x-www-form-urlencoded; charset=UTF-8",
        )
        .header(REFERER, format!("{WEBVPN_BASE}/login"))
        .header(ORIGIN, WEBVPN_BASE)
        .header("X-Requested-With", "XMLHttpRequest")
        .form(&form)
        .send()
        .await
        .map_err(|error| anyhow!("WebVPN 二次验证请求失败：{}", error.without_url()))?;
    Ok(response.text().await.unwrap_or_default())
}

fn json_payload(text: &str) -> Value {
    serde_json::from_str(text).unwrap_or(Value::Null)
}

fn payload_message(payload: &Value) -> String {
    payload["message"]
        .as_str()
        .or_else(|| payload["msg"].as_str())
        .or_else(|| payload["error"].as_str())
        .unwrap_or("")
        .trim()
        .to_owned()
}

fn map_login_error(error_code: &str, payload: &Value) -> String {
    let message = payload_message(payload);
    let detail = if message.is_empty() {
        error_code.to_owned()
    } else {
        message
    };
    match error_code {
        "INVALID_ACCOUNT" => format!(
            "WebVPN 账号或密码错误。请确认填写的是上网账号（VPN 账号）及其密码，而非统一身份认证密码；连续错误可能锁定账号。{}",
            if detail.is_empty() { String::new() } else { format!("（{detail}）") }
        ),
        "TOO_MANY_ATTEMPTS" => "WebVPN 登录尝试次数过多，请稍后再试。".to_owned(),
        "CAPTCHA_FAILED" => {
            "WebVPN 要求图形验证码。请先在浏览器中访问 webvpn.zju.edu.cn 登录一次后再重试。".to_owned()
        }
        "WEEK_PASSWORD_FORBID" => format!("WebVPN 拒绝了弱密码登录，请先修改上网账号密码。{detail}"),
        "IP_FORBIDDEN" => format!("当前网络 IP 被 WebVPN 拒绝。{detail}"),
        "NEED_TWO_STEP" => "WebVPN 需要短信验证码或动态口令。".to_owned(),
        "NEED_TWO_STEP_TOTP" => "WebVPN 需要动态口令（TOTP）。".to_owned(),
        "WECHAT_BINDING" => "WebVPN 要求先绑定微信后才能登录。".to_owned(),
        _ => {
            if detail.is_empty() {
                "WebVPN 登录失败".to_owned()
            } else {
                format!("WebVPN 登录失败：{detail}")
            }
        }
    }
}

fn ticket_value(jar: &Jar) -> Option<String> {
    let url = Url::parse(WEBVPN_BASE).ok()?;
    use reqwest::cookie::CookieStore;
    let header = jar.cookies(&url)?;
    let header = header.to_str().ok()?;
    header.split(';').find_map(|pair| {
        let pair = pair.trim();
        pair.strip_prefix(TICKET_COOKIE)
            .and_then(|rest| rest.strip_prefix('='))
            .map(str::to_owned)
    })
}

fn has_ticket(jar: &Jar) -> bool {
    ticket_value(jar).is_some_and(|value| !value.is_empty())
}

/// Loads saved WebVPN credentials from the system keyring.
pub fn load_credentials() -> std::result::Result<Option<(String, String)>, String> {
    let entry = keyring::Entry::new(CREDENTIAL_SERVICE, CREDENTIAL_USER)
        .map_err(|error| error.to_string())?;
    let content = match entry.get_password() {
        Ok(content) => content,
        Err(keyring::Error::NoEntry) => return Ok(None),
        Err(error) => return Err(error.to_string()),
    };
    let mut lines = content.splitn(2, '\n');
    let username = lines.next().unwrap_or("").to_owned();
    let password = lines.next().unwrap_or("").to_owned();
    if username.is_empty() || password.is_empty() {
        Ok(None)
    } else {
        Ok(Some((username, password)))
    }
}

/// Saves WebVPN credentials in the system keyring.
pub fn save_credentials(username: &str, password: &str) -> std::result::Result<(), String> {
    let entry = keyring::Entry::new(CREDENTIAL_SERVICE, CREDENTIAL_USER)
        .map_err(|error| error.to_string())?;
    entry
        .set_password(&format!("{username}\n{password}"))
        .map_err(|error| error.to_string())
}

/// Removes saved WebVPN credentials.
pub fn clear_credentials() -> std::result::Result<(), String> {
    let entry = keyring::Entry::new(CREDENTIAL_SERVICE, CREDENTIAL_USER)
        .map_err(|error| error.to_string())?;
    match entry.delete_password() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

pub struct WebVpnSession {
    state: StdMutex<GatewayState>,
    login_lock: Mutex<()>,
}

impl Default for WebVpnSession {
    fn default() -> Self {
        Self::new()
    }
}

impl WebVpnSession {
    pub fn new() -> Self {
        Self {
            state: StdMutex::new(GatewayState {
                jar: Arc::new(Jar::default()),
                username: None,
                password: None,
                pending: None,
                last_error: None,
                last_failure: None,
            }),
            login_lock: Mutex::new(()),
        }
    }

    pub fn gateway_jar(&self) -> Arc<Jar> {
        self.state.lock().unwrap().jar.clone()
    }

    pub fn is_connected(&self) -> bool {
        let jar = self.gateway_jar();
        has_ticket(&jar)
    }

    pub fn ticket_value(&self) -> Option<String> {
        ticket_value(&self.gateway_jar())
    }

    pub fn status(&self, saved_username: Option<String>) -> WebVpnStatus {
        let state = self.state.lock().unwrap();
        let jar = state.jar.clone();
        let connected = has_ticket(&jar);
        WebVpnStatus {
            connected,
            username: state.username.clone(),
            saved_username,
            pending_second_step: state.pending.is_some(),
            phone: state.pending.as_ref().and_then(|p| p.phone.clone()),
            totp: state
                .pending
                .as_ref()
                .is_some_and(|p| p.kind == SecondStepKind::Totp),
            last_error: state.last_error.clone(),
        }
    }

    fn beginning_second_step(payload: &Value) -> bool {
        payload["error"].as_str() == Some("NEED_TWO_STEP")
            || payload["error"].as_str() == Some("NEED_TWO_STEP_TOTP")
    }

    async fn perform_login(
        &self,
        username: &str,
        password: &str,
        remember: bool,
        explicit: bool,
    ) -> Result<WebVpnLoginOutcome> {
        if explicit {
            // A fresh manual attempt supersedes any previous pending second-step login.
            self.state.lock().unwrap().pending = None;
        } else {
            let state = self.state.lock().unwrap();
            if let Some((at, error)) = &state.last_failure {
                if at.elapsed() < AUTO_FAILURE_COOLDOWN {
                    bail!("WebVPN 上次登录失败（{error}），请手动重试");
                }
            }
            if state.pending.is_some() {
                bail!("WebVPN 账号需要二次验证，请先完成验证");
            }
        }
        let jar = Arc::new(Jar::default());
        let mut client = gateway_client(jar.clone(), Duration::from_secs(15), false)?;
        let login_url = format!("{WEBVPN_BASE}/login");
        let page = match fetch_login_page(&client, &login_url).await {
            Ok(page) => page,
            Err(proxy_error) => {
                let direct = gateway_client(jar.clone(), Duration::from_secs(15), true)?;
                match fetch_login_page(&direct, &login_url).await {
                    Ok(page) => {
                        client = direct;
                        page
                    }
                    Err(_) => {
                        return Err(anyhow!(
                            "无法访问 WebVPN 登录页：{}",
                            proxy_error.without_url()
                        ))
                    }
                }
            }
        };
        if !page.status().is_success() {
            bail!("WebVPN 登录页返回 HTTP {}", page.status().as_u16());
        }
        let html = page.text().await.context("读取 WebVPN 登录页失败")?;
        let fields = parse_login_page(&html)?;
        let encrypted = encrypt_password(password, &fields.key, &fields.iv)?;
        let form = [
            ("_csrf", fields.csrf.as_str()),
            ("auth_type", "local"),
            ("username", username),
            ("sms_code", ""),
            ("password", encrypted.as_str()),
            ("captcha", ""),
            ("needCaptcha", "false"),
            ("captcha_id", fields.captcha_id.as_str()),
        ];
        let do_login = format!("{WEBVPN_BASE}/do-login");
        let request = |url: &str| {
            client
                .post(url)
                .header(
                    CONTENT_TYPE,
                    "application/x-www-form-urlencoded; charset=UTF-8",
                )
                .header(REFERER, &login_url)
                .header(ORIGIN, WEBVPN_BASE)
                .header("X-Requested-With", "XMLHttpRequest")
                .form(&form)
        };
        let response = request(&do_login)
            .send()
            .await
            .map_err(|error| anyhow!("WebVPN 登录请求失败：{}", error.without_url()))?;
        let status = response.status();
        if !status.is_success() && !status.is_redirection() {
            bail!("WebVPN 登录请求返回 HTTP {}", status.as_u16());
        }
        let text = response.text().await.unwrap_or_default();
        let payload = json_payload(&text);
        let error_code = payload["error"].as_str().unwrap_or("");
        let explicit_failure =
            !error_code.is_empty() || payload["success"].as_bool() == Some(false);
        if error_code.is_empty() && !explicit_failure {
            // Login succeeded (JSON success or a redirected page with cookies set on the fresh jar).
        } else if error_code == "NEED_CONFIRM" {
            let confirm = format!("{WEBVPN_BASE}/do-confirm-login");
            let response = request(&confirm)
                .send()
                .await
                .map_err(|error| anyhow!("WebVPN 确认登录失败：{}", error.without_url()))?;
            let text = response.text().await.unwrap_or_default();
            let payload = json_payload(&text);
            let confirm_error = payload["error"].as_str().unwrap_or("");
            let confirm_failure =
                !confirm_error.is_empty() || payload["success"].as_bool() == Some(false);
            if confirm_failure {
                let message = map_login_error(
                    if confirm_error.is_empty() {
                        "UNKNOWN"
                    } else {
                        confirm_error
                    },
                    &payload,
                );
                self.record_failure(&message);
                bail!(message);
            }
        } else if Self::beginning_second_step(&payload) {
            let totp = error_code == "NEED_TWO_STEP_TOTP";
            let phone = payload["phone"].as_str().map(str::to_owned);
            let display_phone = phone
                .as_deref()
                .map(|phone| {
                    if phone.len() >= 11 {
                        format!("{}****{}", &phone[..3], &phone[7..])
                    } else {
                        phone.to_owned()
                    }
                })
                .unwrap_or_default();
            let mut state = self.state.lock().unwrap();
            state.pending = Some(PendingLogin {
                kind: if totp {
                    SecondStepKind::Totp
                } else {
                    SecondStepKind::Phone
                },
                phone: phone.map(|_| display_phone.clone()),
                username: username.to_owned(),
                password: password.to_owned(),
                remember,
                explicit,
                jar: jar.clone(),
            });
            state.last_error = None;
            if !explicit {
                state.last_failure = Some((Instant::now(), "需要二次验证".to_owned()));
            }
            drop(state);
            info!(
                "WebVPN login requires second step kind={}",
                if totp { "totp" } else { "phone" }
            );
            return Ok(if totp {
                WebVpnLoginOutcome::NeedTotp
            } else {
                WebVpnLoginOutcome::NeedPhoneCode {
                    phone: display_phone,
                }
            });
        } else {
            let message = map_login_error(
                if error_code.is_empty() {
                    "UNKNOWN"
                } else {
                    error_code
                },
                &payload,
            );
            self.record_failure(&message);
            bail!(message);
        }

        if !has_ticket(&jar) {
            let message = "WebVPN 登录后未获得有效票据，请稍后重试".to_owned();
            self.record_failure(&message);
            bail!(message);
        }
        self.finish_login(jar, username, password, explicit.then_some(remember))
            .await
    }

    /// `remember`: `Some(true)` saves credentials, `Some(false)` clears saved credentials,
    /// `None` leaves saved credentials untouched (automatic reconnects must not delete them).
    async fn finish_login(
        &self,
        jar: Arc<Jar>,
        username: &str,
        password: &str,
        remember: Option<bool>,
    ) -> Result<WebVpnLoginOutcome> {
        {
            let mut state = self.state.lock().unwrap();
            state.jar = jar;
            state.username = Some(username.to_owned());
            state.password = Some(password.to_owned());
            state.pending = None;
            state.last_error = None;
            state.last_failure = None;
        }
        let mut warning = None;
        match remember {
            Some(true) => {
                let username = username.to_owned();
                let password = password.to_owned();
                match tokio::task::spawn_blocking(move || save_credentials(&username, &password))
                    .await
                {
                    Ok(Ok(())) => {}
                    Ok(Err(error)) => {
                        log::warn!("Save WebVPN credentials failed: {error}");
                        warning = Some(format!("已连接 WebVPN，但无法保存凭据：{error}"));
                    }
                    Err(error) => {
                        log::warn!("Save WebVPN credentials task failed: {error}");
                        warning = Some(format!("已连接 WebVPN，但无法保存凭据：{error}"));
                    }
                }
            }
            Some(false) => match tokio::task::spawn_blocking(clear_credentials).await {
                Ok(Ok(())) => {}
                Ok(Err(error)) => {
                    log::warn!("Clear WebVPN saved credentials failed: {error}");
                    warning = Some(format!("已连接 WebVPN，但无法清除已保存的凭据：{error}"));
                }
                Err(error) => {
                    log::warn!("Clear WebVPN saved credentials task failed: {error}");
                    warning = Some(format!("已连接 WebVPN，但无法清除已保存的凭据：{error}"));
                }
            },
            None => {}
        }
        if let Some(warning) = warning {
            self.state.lock().unwrap().last_error = Some(warning);
        }
        info!("WebVPN login succeeded");
        Ok(WebVpnLoginOutcome::Connected)
    }

    fn record_failure(&self, message: &str) {
        let mut state = self.state.lock().unwrap();
        state.last_error = Some(message.to_owned());
        state.last_failure = Some((Instant::now(), message.to_owned()));
    }

    pub async fn connect(
        &self,
        username: &str,
        password: &str,
        remember: bool,
    ) -> Result<WebVpnLoginOutcome> {
        let username = username.trim();
        if username.is_empty() || password.is_empty() {
            bail!("请输入 WebVPN 账号和密码");
        }
        let _guard = self.login_lock.lock().await;
        self.perform_login(username, password, remember, true).await
    }

    /// Connects using credentials saved in the system keyring, without prompting.
    pub async fn connect_saved(&self) -> Result<WebVpnLoginOutcome> {
        let _guard = self.login_lock.lock().await;
        let credentials = self.credential_for_auto(true).await?;
        self.perform_login(&credentials.0, &credentials.1, true, false)
            .await
    }

    async fn credential_for_auto(&self, allow_saved: bool) -> Result<(String, String)> {
        let credentials = {
            let state = self.state.lock().unwrap();
            if let (Some(username), Some(password)) = (&state.username, &state.password) {
                Some((username.clone(), password.clone()))
            } else {
                None
            }
        };
        if let Some(credentials) = credentials {
            return Ok(credentials);
        }
        if !allow_saved {
            bail!("未保存 WebVPN 凭据");
        }
        match tokio::task::spawn_blocking(load_credentials).await {
            Ok(Ok(Some(credentials))) => Ok(credentials),
            Ok(Ok(None)) => bail!("未保存 WebVPN 凭据"),
            Ok(Err(error)) => bail!("读取已保存的 WebVPN 凭据失败：{error}"),
            Err(error) => bail!("读取已保存的 WebVPN 凭据失败：{error}"),
        }
    }

    pub async fn submit_second_step(
        &self,
        code: &str,
        remember: bool,
    ) -> Result<WebVpnLoginOutcome> {
        let code = code.trim();
        if code.is_empty() {
            bail!("请输入验证码");
        }
        let _guard = self.login_lock.lock().await;
        let pending = {
            let mut state = self.state.lock().unwrap();
            state.pending.take()
        };
        let Some(pending) = pending else {
            bail!("没有等待完成的 WebVPN 二次验证，请重新登录");
        };
        let text = match send_second_step(&pending, code).await {
            Ok(text) => text,
            Err(error) => {
                let message = error.to_string();
                let mut state = self.state.lock().unwrap();
                state.pending = Some(pending);
                state.last_error = Some(message.clone());
                bail!(message);
            }
        };
        let payload = json_payload(&text);
        if payload["success"].as_bool() != Some(true) {
            let message = if payload_message(&payload).is_empty() {
                "WebVPN 验证码错误或已过期，请重新获取".to_owned()
            } else {
                format!("WebVPN 验证码错误：{}", payload_message(&payload))
            };
            // Preserve pending state so the user can retry another code, unless the server rejected it outright.
            let mut state = self.state.lock().unwrap();
            state.pending = Some(pending);
            state.last_error = Some(message.clone());
            bail!(message);
        }
        if !has_ticket(&pending.jar) {
            let message = "WebVPN 二次验证后未获得有效票据，请重新登录".to_owned();
            let mut state = self.state.lock().unwrap();
            state.pending = Some(pending);
            state.last_error = Some(message.clone());
            bail!(message);
        }
        let saved_remember = pending.explicit.then_some(pending.remember || remember);
        self.finish_login(
            pending.jar,
            &pending.username,
            &pending.password,
            saved_remember,
        )
        .await
    }

    pub async fn disconnect(&self) {
        let _guard = self.login_lock.lock().await;
        let mut state = self.state.lock().unwrap();
        state.jar = Arc::new(Jar::default());
        state.username = None;
        state.password = None;
        state.pending = None;
        state.last_error = None;
        state.last_failure = None;
    }

    /// Drops any pending second-step login so the user can enter a different account.
    pub fn cancel_pending(&self) {
        let mut state = self.state.lock().unwrap();
        state.pending = None;
        state.last_error = None;
        state.last_failure = None;
    }

    /// Ensures a ticket is present before a WebVPN-transport request. Uses in-memory credentials,
    /// or saved credentials when `allow_saved` is true.
    pub async fn ensure_connected(&self, allow_saved: bool) -> Result<()> {
        if self.is_connected() {
            return Ok(());
        }
        let _guard = self.login_lock.lock().await;
        if self.is_connected() {
            return Ok(());
        }
        let credentials = match self.credential_for_auto(allow_saved).await {
            Ok(credentials) => credentials,
            Err(error) if allow_saved => return Err(error),
            Err(_) => bail!("当前不在校园网，请先连接 WebVPN"),
        };
        let outcome = self
            .perform_login(&credentials.0, &credentials.1, false, false)
            .await
            .map_err(|error| anyhow!("WebVPN 自动连接失败：{error}"))?;
        match outcome {
            WebVpnLoginOutcome::Connected => Ok(()),
            WebVpnLoginOutcome::NeedPhoneCode { .. } | WebVpnLoginOutcome::NeedTotp => {
                bail!("WebVPN 账号需要二次验证，请在登录页完成验证")
            }
        }
    }

    /// Re-authenticates after the gateway reports an expired ticket. Concurrent callers share one login.
    pub async fn relogin(&self, stale_ticket: Option<String>, allow_reconnect: bool) -> Result<()> {
        let _guard = self.login_lock.lock().await;
        let current = self.ticket_value();
        if current.is_some()
            && current != stale_ticket
            && current.as_deref().is_some_and(|value| !value.is_empty())
        {
            return Ok(());
        }
        if !allow_reconnect {
            bail!("WebVPN 会话已过期，请重新连接 WebVPN");
        }
        let credentials = self
            .credential_for_auto(true)
            .await
            .map_err(|_| anyhow!("WebVPN 会话已过期，请重新连接 WebVPN"))?;
        let outcome = self
            .perform_login(&credentials.0, &credentials.1, false, false)
            .await
            .map_err(|error| anyhow!("WebVPN 重新登录失败：{error}"))?;
        match outcome {
            WebVpnLoginOutcome::Connected => Ok(()),
            WebVpnLoginOutcome::NeedPhoneCode { .. } | WebVpnLoginOutcome::NeedTotp => {
                bail!("WebVPN 账号需要二次验证，请在设置中重新连接 WebVPN")
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_courses_host_matching_gateway() {
        assert_eq!(
            encode_host("courses.zju.edu.cn").unwrap(),
            "77726476706e69737468656265737421f3f8548e34357b1e64029ce29d51367b72b0"
        );
    }

    #[test]
    fn decodes_encoded_hosts() {
        let encoded = encode_host("classroom.zju.edu.cn").unwrap();
        assert_eq!(
            decode_host(&encoded).as_deref(),
            Some("classroom.zju.edu.cn")
        );
        assert_eq!(decode_host("not-hex"), None);
    }

    #[test]
    fn password_encryption_matches_page_algorithm() {
        // 16-char boundary: no padding.
        let out =
            encrypt_password("abcdefghijklmnop", "wrdvpnisawesome!", "wrdvpnisawesome!").unwrap();
        assert_eq!(out.len(), 32 + 32);
        let key = b"wrdvpnisawesome!";
        let bytes = hex_decode(&out[32..]).unwrap();
        let plain = cfb_decrypt(&bytes, key, key).unwrap();
        assert_eq!(plain, b"abcdefghijklmnop");

        // Short password: padded with '0' for encryption but truncated to 2*len hex chars.
        let out = encrypt_password("pw", "wrdvpnisawesome!", "wrdvpnisawesome!").unwrap();
        assert_eq!(out.len(), 32 + 4);
        let bytes = hex_decode(&out[32..]).unwrap();
        let mut padded = b"pw".to_vec();
        padded.resize(16, b'0');
        let plain = cfb_decrypt(&bytes, key, key).unwrap();
        assert_eq!(&plain[..2], b"pw");
        // first block depends on padded input, which matches the JS implementation
        let full = cfb_encrypt(&padded, key, key).unwrap();
        assert_eq!(bytes, full[..2].to_vec());
    }

    #[test]
    fn rewrite_and_unwrap_roundtrip() {
        let real = Url::parse("https://courses.zju.edu.cn/api/my-courses?page=2&x=a%20b").unwrap();
        let vpn = rewrite_url(&real).unwrap();
        assert_eq!(vpn.host_str(), Some("webvpn.zju.edu.cn"));
        assert!(vpn.path().starts_with("/https/77726476706e69737468656265737421f3f8548e34357b1e64029ce29d51367b72b0/api/my-courses"));
        assert_eq!(
            vpn.query(),
            Some("vpn-12-o2-courses.zju.edu.cn&page=2&x=a%20b")
        );
        assert_eq!(
            unwrap_url(&vpn).as_str(),
            "https://courses.zju.edu.cn/api/my-courses?page=2&x=a%20b"
        );
    }

    #[test]
    fn rewrite_keeps_nondefault_port_in_scheme_segment() {
        let real = Url::parse("http://example.zju.edu.cn:8080/a/b?q=1").unwrap();
        let vpn = rewrite_url(&real).unwrap();
        assert!(vpn.path().starts_with("/http-8080/"));
        assert_eq!(
            unwrap_url(&vpn).as_str(),
            "http://example.zju.edu.cn:8080/a/b?q=1"
        );
    }

    #[test]
    fn campus_hosts_are_rewritten_except_gateway() {
        // CAS is blocked on some off-campus networks unless it travels through WebVPN too.
        assert!(should_rewrite(
            &Url::parse("https://zjuam.zju.edu.cn/cas/login").unwrap()
        ));
        assert!(should_rewrite(
            &Url::parse("https://mirrors.zju.edu.cn/api/is_campus_network").unwrap()
        ));
        assert!(!should_rewrite(
            &Url::parse("https://webvpn.zju.edu.cn/login").unwrap()
        ));
        assert!(!should_rewrite(
            &Url::parse("https://example.com/").unwrap()
        ));
        assert!(should_rewrite(
            &Url::parse("https://course-wps.zju.edu.cn/x").unwrap()
        ));
        assert!(should_rewrite(
            &Url::parse("https://tcmedia.zju.edu.cn/x").unwrap()
        ));
    }

    #[test]
    fn parses_login_page_fields() {
        let html = r#"
            <input type="hidden" name="_csrf" value="csrf-value">
            <input type="hidden" name="captcha_id" value="captcha-value">
            <script>var password = encrypt(data[i].value, "0123456789abcdef", "fedcba0987654321")</script>
        "#;
        let fields = parse_login_page(html).unwrap();
        assert_eq!(fields.csrf, "csrf-value");
        assert_eq!(fields.captcha_id, "captcha-value");
        assert_eq!(fields.key, "0123456789abcdef");
        assert_eq!(fields.iv, "fedcba0987654321");
    }

    #[test]
    fn maps_common_login_errors() {
        let msg = map_login_error(
            "INVALID_ACCOUNT",
            &serde_json::json!({"error": "INVALID_ACCOUNT", "message": "用户名或密码错误"}),
        );
        assert!(msg.contains("上网账号"));
        assert!(msg.contains("用户名或密码错误"));
        assert!(
            map_login_error("TOO_MANY_ATTEMPTS", &serde_json::json!({})).contains("尝试次数过多")
        );
    }
}
