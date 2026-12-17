use super::webvpn::{is_webvpn_login_url, rewrite_url, unwrap_url};
use super::{NetworkRoute, ZjuAssist};
use bytes::Bytes;
use futures::stream::{BoxStream, StreamExt};
use log::info;
use reqwest::cookie::{CookieStore, Jar};
use reqwest::header::{HeaderMap, HeaderValue, AUTHORIZATION, CONTENT_TYPE, LOCATION, USER_AGENT};
use reqwest::{Client, IntoUrl, Method, Response, StatusCode};
use serde::de::DeserializeOwned;
use serde::Serialize;
use std::fmt;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;
use url::Url;

const USER_AGENT_VALUE: &str =
    "Mozilla/5.0 (X11; Linux x86_64; rv:88.0) Gecko/20100101 Firefox/88.0";
const DEFAULT_REQUEST_TIMEOUT: Duration = Duration::from_secs(60);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_REDIRECTS: usize = 10;

/// Error returned by the ZJU transport. It wraps transport errors while keeping the
/// interface used by the rest of the app (`without_url`, network error classification).
pub struct ZjuError {
    kind: ZjuErrorKind,
}

enum ZjuErrorKind {
    Reqwest(reqwest::Error),
    Message(String),
}

impl ZjuError {
    pub fn message(message: impl Into<String>) -> Self {
        Self {
            kind: ZjuErrorKind::Message(message.into()),
        }
    }

    pub fn without_url(self) -> Self {
        match self.kind {
            ZjuErrorKind::Reqwest(error) => Self {
                kind: ZjuErrorKind::Reqwest(error.without_url()),
            },
            other => Self { kind: other },
        }
    }

    pub fn is_timeout(&self) -> bool {
        matches!(&self.kind, ZjuErrorKind::Reqwest(error) if error.is_timeout())
    }

    pub fn is_connect(&self) -> bool {
        matches!(&self.kind, ZjuErrorKind::Reqwest(error) if error.is_connect())
    }

    pub fn is_request(&self) -> bool {
        matches!(&self.kind, ZjuErrorKind::Reqwest(error) if error.is_request())
    }

    pub fn is_body(&self) -> bool {
        matches!(&self.kind, ZjuErrorKind::Reqwest(error) if error.is_body())
    }

    fn is_retryable_transport(&self) -> bool {
        matches!(self.kind, ZjuErrorKind::Reqwest(_))
    }
}

impl fmt::Display for ZjuError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match &self.kind {
            ZjuErrorKind::Reqwest(error) => fmt::Display::fmt(error, f),
            ZjuErrorKind::Message(message) => f.write_str(message),
        }
    }
}

impl fmt::Debug for ZjuError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match &self.kind {
            ZjuErrorKind::Reqwest(error) => fmt::Debug::fmt(error, f),
            ZjuErrorKind::Message(message) => f.debug_tuple("ZjuError").field(message).finish(),
        }
    }
}

impl std::error::Error for ZjuError {}

impl From<reqwest::Error> for ZjuError {
    fn from(error: reqwest::Error) -> Self {
        Self {
            kind: ZjuErrorKind::Reqwest(error),
        }
    }
}

/// Response wrapper whose `url()` and `Location` reflect the real (virtual) upstream URL
/// even when requests traveled through the WebVPN gateway.
pub struct ZjuResponse {
    inner: Response,
    url: Url,
    headers: HeaderMap,
}

impl ZjuResponse {
    fn new(inner: Response, url: Url, headers: HeaderMap) -> Self {
        Self {
            inner,
            url,
            headers,
        }
    }

    pub fn url(&self) -> &Url {
        &self.url
    }

    pub fn headers(&self) -> &HeaderMap {
        &self.headers
    }

    pub fn status(&self) -> StatusCode {
        self.inner.status()
    }

    pub fn content_length(&self) -> Option<u64> {
        self.inner.content_length()
    }

    pub fn error_for_status(self) -> Result<Self, ZjuError> {
        match self.inner.error_for_status_ref() {
            Ok(_) => Ok(self),
            Err(error) => Err(ZjuError::from(error.without_url())),
        }
    }

    pub async fn text(self) -> Result<String, ZjuError> {
        self.inner
            .text()
            .await
            .map_err(|error| ZjuError::from(error.without_url()))
    }

    pub async fn json<T: DeserializeOwned>(self) -> Result<T, ZjuError> {
        self.inner
            .json()
            .await
            .map_err(|error| ZjuError::from(error.without_url()))
    }

    pub async fn bytes(self) -> Result<Bytes, ZjuError> {
        self.inner
            .bytes()
            .await
            .map_err(|error| ZjuError::from(error.without_url()))
    }

    pub fn bytes_stream(self) -> BoxStream<'static, Result<Bytes, ZjuError>> {
        self.inner
            .bytes_stream()
            .map(|chunk| chunk.map_err(|error| ZjuError::from(error.without_url())))
            .boxed()
    }
}

/// Cookie store that routes cookies by the real (virtual) site URL.
///
/// Upstream `Set-Cookie` headers arrive on the WebVPN gateway URL. Cookies for the target
/// site are rewritten back onto the virtual host/path so existing code can read them by
/// real URL, while gateway cookies (ticket, route) stay on the gateway jar.
struct ZjuCookieStore {
    app: Arc<Jar>,
    session: Arc<super::WebVpnSession>,
}

fn is_gateway_cookie(name: &str) -> bool {
    name.starts_with("wengine_vpn_ticket") || matches!(name, "route" | "refresh")
}

fn is_encoded_gateway_url(url: &Url) -> bool {
    if url.host_str() != Some("webvpn.zju.edu.cn") {
        return false;
    }
    let path = url.path();
    let mut parts = path.trim_start_matches('/').splitn(3, '/');
    let Some(scheme) = parts.next() else {
        return false;
    };
    let scheme = scheme.split('-').next().unwrap_or("");
    if !matches!(scheme, "http" | "https") {
        return false;
    }
    parts
        .next()
        .is_some_and(|encoded_host| super::webvpn::decode_host(encoded_host).is_some())
}

/// Rewrites an upstream Set-Cookie header received through the gateway so it applies to
/// the real site URL/path. Returns `None` for cookies that cannot be parsed.
fn rewrite_cookie_for_real_url(header: &str, gateway_url: &Url, real_url: &Url) -> Option<String> {
    let mut segments = header.split(';');
    let first = segments.next()?.trim();
    let (name, _) = first.split_once('=')?;
    if name.trim().is_empty() {
        return None;
    }
    let gateway_path = gateway_url.path();
    let prefix = {
        // Gateway prefix is /<scheme-part>/<encrypted-host>
        let mut parts = gateway_path.trim_start_matches('/').splitn(3, '/');
        match (parts.next(), parts.next()) {
            (Some(scheme), Some(host)) => format!("/{scheme}/{host}"),
            _ => String::new(),
        }
    };
    let mut out = first.to_owned();
    for segment in segments {
        let trimmed = segment.trim();
        if trimmed.is_empty() {
            continue;
        }
        let (key, value) = match trimmed.split_once('=') {
            Some((key, value)) => (key.trim(), value.trim()),
            None => (trimmed, ""),
        };
        match key.to_ascii_lowercase().as_str() {
            "domain" => {
                let domain = value.trim_start_matches('.').to_ascii_lowercase();
                // Gateway host cookies belong to the real host instead; other ZJU domains
                // (e.g. .zju.edu.cn) are preserved so shared SSO cookies keep working.
                if domain == "webvpn.zju.edu.cn" || domain.is_empty() {
                    continue;
                }
                if real_url
                    .host_str()
                    .is_some_and(|host| domain == host || host.ends_with(&format!(".{domain}")))
                {
                    out.push_str(&format!("; Domain={value}"));
                } else {
                    continue;
                }
            }
            "path" => {
                if !prefix.is_empty()
                    && (value == prefix || value.starts_with(&format!("{prefix}/")))
                {
                    let stripped = &value[prefix.len()..];
                    let path = if stripped.is_empty() || !stripped.starts_with('/') {
                        let candidate = format!("/{stripped}");
                        if stripped.is_empty() {
                            "/".to_owned()
                        } else {
                            candidate
                        }
                    } else {
                        stripped.to_owned()
                    };
                    out.push_str(&format!("; Path={path}"));
                } else if value.starts_with('/') {
                    out.push_str(&format!("; Path={value}"));
                }
            }
            _ => {
                out.push_str("; ");
                out.push_str(trimmed);
            }
        }
    }
    let real_host = real_url.host_str()?.to_ascii_lowercase();
    if real_host.is_empty() {
        return None;
    }
    Some(out)
}

impl CookieStore for ZjuCookieStore {
    fn set_cookies(&self, cookie_headers: &mut dyn Iterator<Item = &HeaderValue>, url: &Url) {
        if url.host_str() == Some("webvpn.zju.edu.cn") && is_encoded_gateway_url(url) {
            let real_url = unwrap_url(url);
            let gateway_jar = self.session.gateway_jar();
            let gateway_url =
                Url::parse(super::webvpn::WEBVPN_BASE).unwrap_or_else(|_| url.clone());
            for header in cookie_headers {
                let Ok(header) = header.to_str() else {
                    continue;
                };
                let first = header.split(';').next().unwrap_or("");
                let name = first
                    .split_once('=')
                    .map(|(name, _)| name.trim())
                    .unwrap_or("");
                if is_gateway_cookie(name) {
                    // Ticket refreshes come from the login flow; ignore anonymous tickets
                    // issued with login redirects so a valid ticket is not clobbered.
                    if name.starts_with("wengine_vpn_ticket") {
                        continue;
                    }
                    let mut value = header.to_owned();
                    if !value.contains("Path=") && !value.contains("path=") {
                        value.push_str("; Path=/");
                    }
                    gateway_jar.add_cookie_str(&value, &gateway_url);
                    continue;
                }
                if let Some(rewritten) = rewrite_cookie_for_real_url(header, url, &real_url) {
                    self.app.add_cookie_str(&rewritten, &real_url);
                }
            }
        } else if url.host_str() == Some("webvpn.zju.edu.cn") {
            let gateway_jar = self.session.gateway_jar();
            for header in cookie_headers {
                let Ok(header) = header.to_str() else {
                    continue;
                };
                let first = header.split(';').next().unwrap_or("");
                let name = first
                    .split_once('=')
                    .map(|(name, _)| name.trim())
                    .unwrap_or("");
                if name.starts_with("wengine_vpn_ticket") {
                    continue;
                }
                gateway_jar.add_cookie_str(header, url);
            }
        } else {
            self.app.set_cookies(cookie_headers, url);
        }
    }

    fn cookies(&self, url: &Url) -> Option<HeaderValue> {
        if url.host_str() == Some("webvpn.zju.edu.cn") {
            if is_encoded_gateway_url(url) {
                let real_url = unwrap_url(url);
                let gateway_cookie = self
                    .session
                    .gateway_jar()
                    .cookies(url)
                    .and_then(|value| value.to_str().ok().map(str::to_owned))
                    .filter(|value| !value.is_empty());
                let real_cookie = self
                    .app
                    .cookies(&real_url)
                    .and_then(|value| value.to_str().ok().map(str::to_owned))
                    .filter(|value| !value.is_empty());
                let combined = match (gateway_cookie, real_cookie) {
                    (Some(a), Some(b)) => format!("{a}; {b}"),
                    (Some(a), None) => a,
                    (None, Some(b)) => b,
                    (None, None) => return None,
                };
                return HeaderValue::from_str(&combined).ok();
            }
            return self.session.gateway_jar().cookies(url);
        }
        self.app.cookies(url)
    }
}

fn build_client(assist: &ZjuAssist, use_proxy: bool) -> Result<Client, ZjuError> {
    let store = Arc::new(ZjuCookieStore {
        app: Arc::clone(&assist.jar),
        session: Arc::clone(&assist.webvpn),
    });
    let builder = Client::builder()
        .cookie_provider(store)
        .connect_timeout(CONNECT_TIMEOUT)
        // Redirects are followed manually so every hop can be rewritten for WebVPN and
        // virtual URLs can be restored on the response.
        .redirect(reqwest::redirect::Policy::none());
    let builder = if use_proxy {
        builder
    } else {
        builder.no_proxy()
    };
    builder
        .build()
        .map_err(|error| ZjuError::from(error.without_url()))
}

fn is_gateway_login_response(response: &Response, actual_url: &Url) -> bool {
    if actual_url.host_str() != Some("webvpn.zju.edu.cn") {
        return false;
    }
    let Some(location) = response
        .headers()
        .get(LOCATION)
        .and_then(|v| v.to_str().ok())
    else {
        return false;
    };
    let location = location.trim();
    if location.starts_with("http://") || location.starts_with("https://") {
        return Url::parse(location)
            .ok()
            .is_some_and(|url| is_webvpn_login_url(&url));
    }
    if location.starts_with('/') {
        // The gateway rejects stale tickets with a redirect to its own /login page.
        return location == "/login" || location.starts_with("/login?");
    }
    false
}

fn is_redirect(status: StatusCode) -> bool {
    matches!(status.as_u16(), 301 | 302 | 303 | 307 | 308)
}

fn resolve_redirect_location(
    location: &str,
    virtual_url: &Url,
    use_webvpn: bool,
) -> Result<Url, ZjuError> {
    let location = location.trim();
    // Gateway may emit its own absolute encoded URL for the next target.
    if let Ok(parsed) = Url::parse(location) {
        if parsed.host_str() == Some("webvpn.zju.edu.cn") && is_encoded_gateway_url(&parsed) {
            return Ok(unwrap_url(&parsed));
        }
    }
    let parsed = if location.starts_with("http://") || location.starts_with("https://") {
        Url::parse(location)
            .map_err(|error| ZjuError::message(format!("无效的跳转地址：{error}")))?
    } else if location.starts_with("//") {
        Url::parse(&format!("https:{location}"))
            .map_err(|error| ZjuError::message(format!("无效的跳转地址：{error}")))?
    } else if use_webvpn && (location.starts_with("/https/") || location.starts_with("/http/")) {
        let gateway = Url::parse(&format!("{}{}", super::webvpn::WEBVPN_BASE, location))
            .map_err(|error| ZjuError::message(format!("无效的跳转地址：{error}")))?;
        if is_encoded_gateway_url(&gateway) {
            return Ok(unwrap_url(&gateway));
        }
        virtual_url
            .join(location)
            .map_err(|error| ZjuError::message(format!("无效的跳转地址：{error}")))?
    } else {
        virtual_url
            .join(location)
            .map_err(|error| ZjuError::message(format!("无效的跳转地址：{error}")))?
    };
    if parsed.host_str() == Some("webvpn.zju.edu.cn") && is_encoded_gateway_url(&parsed) {
        Ok(unwrap_url(&parsed))
    } else {
        Ok(parsed)
    }
}

fn has_header(headers: &HeaderMap, name: &str) -> bool {
    headers
        .keys()
        .any(|key| key.as_str().eq_ignore_ascii_case(name))
}

fn strip_content_headers(headers: &mut HeaderMap) {
    headers.remove(CONTENT_TYPE);
    headers.remove("content-length");
    headers.remove("transfer-encoding");
}

pub struct ZjuRequestBuilder {
    assist: ZjuAssist,
    method: Method,
    url: Result<Url, String>,
    headers: HeaderMap,
    body: Option<Vec<u8>>,
    timeout: Option<Duration>,
    follow_redirects: bool,
    proxy_first: bool,
}

impl ZjuRequestBuilder {
    fn new<U: IntoUrl + Clone>(
        assist: ZjuAssist,
        method: Method,
        url: U,
        proxy_first: bool,
        follow_redirects: bool,
    ) -> Self {
        let parsed = Url::parse(url.as_str()).map_err(|error| error.to_string());
        Self {
            assist,
            method,
            url: parsed,
            headers: HeaderMap::new(),
            body: None,
            timeout: Some(DEFAULT_REQUEST_TIMEOUT),
            follow_redirects,
            proxy_first,
        }
    }

    fn with_url_mut(&mut self, f: impl FnOnce(&mut Url)) {
        if let Ok(url) = &mut self.url {
            f(url);
        }
    }

    pub fn headers(&mut self, headers: HeaderMap) -> &mut Self {
        self.headers.extend(headers);
        self
    }

    pub fn form<T: Serialize + ?Sized>(&mut self, form: &T) -> &mut Self {
        match serde_urlencoded::to_string(form) {
            Ok(encoded) => {
                self.body = Some(encoded.into_bytes());
                if !has_header(&self.headers, "content-type") {
                    self.headers.insert(
                        CONTENT_TYPE,
                        HeaderValue::from_static("application/x-www-form-urlencoded"),
                    );
                }
            }
            Err(error) => {
                self.url = Err(format!("无法编码表单：{error}"));
            }
        }
        self
    }

    pub fn json<T: Serialize + ?Sized>(&mut self, json: &T) -> &mut Self {
        match serde_json::to_vec(json) {
            Ok(encoded) => {
                self.body = Some(encoded);
                if !has_header(&self.headers, "content-type") {
                    self.headers
                        .insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
                }
            }
            Err(error) => {
                self.url = Err(format!("无法编码请求内容：{error}"));
            }
        }
        self
    }

    pub fn query<T: Serialize + ?Sized>(&mut self, query: &T) -> &mut Self {
        match serde_urlencoded::to_string(query) {
            Ok(encoded) => {
                if !encoded.is_empty() {
                    self.with_url_mut(|url| {
                        let existing = url.query().unwrap_or("").to_owned();
                        let combined = if existing.is_empty() {
                            encoded
                        } else {
                            format!("{existing}&{encoded}")
                        };
                        url.set_query(Some(&combined));
                    });
                }
            }
            Err(error) => {
                self.url = Err(format!("无法编码查询参数：{error}"));
            }
        }
        self
    }

    pub fn body(&mut self, body: String) -> &mut Self {
        self.body = Some(body.into_bytes());
        self
    }

    pub fn timeout(&mut self, timeout: Duration) -> &mut Self {
        self.timeout = Some(timeout);
        self
    }

    pub fn no_timeout(&mut self) -> &mut Self {
        self.timeout = None;
        self
    }

    async fn send_hop(
        &self,
        method: &Method,
        url: &Url,
        headers: &HeaderMap,
        body: Option<&Vec<u8>>,
        use_proxy: bool,
    ) -> Result<Response, ZjuError> {
        let client = build_client(&self.assist, use_proxy)?;
        let mut request = client.request(method.clone(), url.clone());
        if !has_header(headers, "user-agent") {
            request = request.header(USER_AGENT, USER_AGENT_VALUE);
        }
        if let Some(timeout) = self.timeout {
            request = request.timeout(timeout);
        }
        if !headers.is_empty() {
            request = request.headers(headers.clone());
        }
        if let Some(body) = body {
            request = request.body(body.clone());
        }
        request
            .send()
            .await
            .map_err(|error| ZjuError::from(error.without_url()))
    }

    async fn execute(&self, proxy_first: bool) -> Result<ZjuResponse, ZjuError> {
        let mut current_url = self.url.clone().map_err(ZjuError::message)?;
        let mut method = self.method.clone();
        let mut headers = self.headers.clone();
        let mut body = self.body.clone();
        let route = self.assist.active_route();
        let mut redirects = 0;
        let mut webvpn_retried = false;

        loop {
            let use_webvpn =
                route == NetworkRoute::WebVpn && super::webvpn::should_rewrite(&current_url);
            if use_webvpn {
                self.assist
                    .webvpn
                    .ensure_connected(self.assist.allow_saved_webvpn())
                    .await
                    .map_err(|error| ZjuError::message(error.to_string()))?;
            }
            let stale_ticket = if use_webvpn {
                self.assist.webvpn.ticket_value()
            } else {
                None
            };
            let actual_url = if use_webvpn {
                rewrite_url(&current_url).map_err(|error| ZjuError::message(error.to_string()))?
            } else {
                current_url.clone()
            };
            let response = self
                .send_hop(&method, &actual_url, &headers, body.as_ref(), proxy_first)
                .await?;

            if use_webvpn && is_gateway_login_response(&response, &actual_url) {
                if webvpn_retried {
                    return Err(ZjuError::message(
                        "WebVPN 会话已过期或未连接，请重新连接 WebVPN",
                    ));
                }
                webvpn_retried = true;
                self.assist
                    .webvpn
                    .relogin(stale_ticket, self.assist.allow_saved_webvpn_reconnect())
                    .await
                    .map_err(|error| ZjuError::message(error.to_string()))?;
                continue;
            }

            let status = response.status();
            let location = response
                .headers()
                .get(LOCATION)
                .and_then(|value| value.to_str().ok())
                .map(str::to_owned);

            if let (true, Some(location)) = (is_redirect(status), location.as_deref()) {
                let next_url = resolve_redirect_location(location, &current_url, use_webvpn)?;
                if self.follow_redirects {
                    redirects += 1;
                    if redirects > MAX_REDIRECTS {
                        return Err(ZjuError::message("重定向次数过多"));
                    }
                    let current_method = method.as_str();
                    if status == StatusCode::SEE_OTHER && current_method != "HEAD"
                        || matches!(status.as_u16(), 301 | 302) && current_method == "POST"
                    {
                        method = Method::GET;
                        body = None;
                        strip_content_headers(&mut headers);
                    }
                    if next_url.origin() != current_url.origin() {
                        headers.remove(AUTHORIZATION);
                        headers.remove("cookie");
                    }
                    current_url = next_url;
                    continue;
                }
                // Without automatic redirects, still expose the real (unwrapped) Location.
                let mut response_headers = response.headers().clone();
                if let Ok(value) = HeaderValue::from_str(next_url.as_str()) {
                    response_headers.insert(LOCATION, value);
                }
                return Ok(ZjuResponse::new(response, current_url, response_headers));
            }

            let headers_clone = response.headers().clone();
            return Ok(ZjuResponse::new(response, current_url, headers_clone));
        }
    }

    // For single-use credentials: retry the authentication flow, not this request.
    pub async fn send_once(&self) -> Result<ZjuResponse, ZjuError> {
        self.execute(self.proxy_first).await
    }

    pub async fn send(&self) -> Result<ZjuResponse, ZjuError> {
        // total 6 retries, alternating proxy/no-proxy routes
        let mut res = self.execute(self.proxy_first).await;
        let mut retries = 5;
        let mut delay_time = 100u64;
        let mut use_proxy = self.proxy_first;

        while let Err(error) = &res {
            if retries == 0 || !error.is_retryable_transport() {
                break;
            }
            retries -= 1;
            tokio::time::sleep(Duration::from_millis(delay_time)).await;
            use_proxy = !use_proxy;
            res = self.execute(use_proxy).await;
            delay_time *= 2;
        }

        res
    }
}

pub fn new_request_builder<U: IntoUrl + Clone>(
    assist: &ZjuAssist,
    method: Method,
    url: U,
    follow_redirects: bool,
) -> ZjuRequestBuilder {
    ZjuRequestBuilder::new(
        assist.clone(),
        method,
        url,
        assist.proxy_first.load(Ordering::Relaxed),
        follow_redirects,
    )
}

impl ZjuAssist {
    pub fn request<U: IntoUrl + Clone>(&self, method: Method, url: U) -> ZjuRequestBuilder {
        new_request_builder(self, method, url, true)
    }

    pub fn get<U: IntoUrl + Clone>(&self, url: U) -> ZjuRequestBuilder {
        info!("GET {}", url.as_str());
        self.request(Method::GET, url)
    }

    pub fn post<U: IntoUrl + Clone>(&self, url: U) -> ZjuRequestBuilder {
        info!("POST {}", url.as_str());
        self.request(Method::POST, url)
    }

    pub(super) fn request_without_redirects<U: IntoUrl + Clone>(
        &self,
        method: Method,
        url: U,
    ) -> ZjuRequestBuilder {
        new_request_builder(self, method, url, false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cookie_path_is_rewritten_to_real_site_path() {
        let gateway = Url::parse("https://webvpn.zju.edu.cn/https/abcd/api/foo").unwrap();
        let real = Url::parse("https://courses.zju.edu.cn/api/foo").unwrap();
        let header = "XSRF-TOKEN=abc%3D; Path=/https/abcd/; HttpOnly";
        let out = rewrite_cookie_for_real_url(header, &gateway, &real).unwrap();
        assert!(out.starts_with("XSRF-TOKEN=abc%3D;"));
        assert!(out.contains("Path=/;"));
        assert!(out.contains("HttpOnly"));
        assert!(!out.contains("webvpn"));
    }

    #[test]
    fn cookie_domain_gateway_is_dropped_and_zju_domain_kept() {
        let gateway = Url::parse("https://webvpn.zju.edu.cn/https/abcd/user/courses").unwrap();
        let real = Url::parse("https://courses.zju.edu.cn/user/courses").unwrap();
        let dropped = rewrite_cookie_for_real_url(
            "sess=1; Domain=webvpn.zju.edu.cn; Path=/https/abcd/",
            &gateway,
            &real,
        )
        .unwrap();
        assert!(!dropped.contains("webvpn.zju.edu.cn"));
        // no domain attribute means host-only on the real URL
        assert!(dropped.starts_with("sess=1;"));
        let kept =
            rewrite_cookie_for_real_url("TGT=2; Domain=.zju.edu.cn; Path=/", &gateway, &real)
                .unwrap();
        assert!(kept.contains("Domain=.zju.edu.cn"));
        assert!(kept.contains("Path=/"));
    }

    #[test]
    fn relative_https_path_is_not_mistaken_for_gateway_url() {
        let virtual_url = Url::parse("https://zdbk.zju.edu.cn/jwglxt/x").unwrap();
        let resolved = resolve_redirect_location("/https/docs", &virtual_url, true).unwrap();
        assert_eq!(resolved.as_str(), "https://zdbk.zju.edu.cn/https/docs");
    }

    #[test]
    fn redirect_location_is_unwrapped_and_relative_joins_virtual_host() {
        let virtual_url = Url::parse("https://courses.zju.edu.cn/user/courses").unwrap();
        let encoded =
            rewrite_url(&Url::parse("https://zdbk.zju.edu.cn/jwglxt/x").unwrap()).unwrap();
        let resolved = resolve_redirect_location(encoded.as_str(), &virtual_url, true).unwrap();
        assert_eq!(resolved.as_str(), "https://zdbk.zju.edu.cn/jwglxt/x");
        let relative = resolve_redirect_location("/login?service=abc", &virtual_url, true).unwrap();
        assert_eq!(
            relative.as_str(),
            "https://courses.zju.edu.cn/login?service=abc"
        );
    }

    #[test]
    fn encoded_redirect_with_ticket_and_marker_first_unwraps() {
        let virtual_url = Url::parse("https://courses.zju.edu.cn/user/courses").unwrap();
        let location = "https://webvpn.zju.edu.cn/https/77726476706e69737468656265737421f3f8548e34357b1e64029ce29d51367b72b0/user/courses?vpn-12-o2-identity.zju.edu.cn&ticket=ST-1";
        let resolved = resolve_redirect_location(location, &virtual_url, true).unwrap();
        assert_eq!(
            resolved.as_str(),
            "https://courses.zju.edu.cn/user/courses?ticket=ST-1"
        );
    }

    #[test]
    fn detects_gateway_login_redirect() {
        use reqwest::Response;
        // Only the URL shape can be checked without building a Response; smoke-test helper URL logic.
        assert!(is_webvpn_login_url(
            &Url::parse("https://webvpn.zju.edu.cn/login").unwrap()
        ));
        assert!(!is_webvpn_login_url(
            &Url::parse("https://webvpn.zju.edu.cn/https/abc/").unwrap()
        ));
        let _ = std::marker::PhantomData::<Response>;
    }
}
