use super::ZjuAssist;
use crate::utils::rsa_no_padding;
use anyhow::{anyhow, Result};
use regex::Regex;
use reqwest::cookie::Jar;
use serde_json::Value;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Instant,
};
use tokio::sync::Mutex;

#[derive(Clone, Copy, Debug)]
pub(super) enum Service {
    Courses,
    Classroom,
    Zdbk,
    Yjsy,
}

#[derive(Default)]
pub(super) struct ServiceLogin {
    result: Option<std::result::Result<String, String>>,
    completed: Option<Instant>,
}

#[derive(Default)]
pub(super) struct AuthState {
    active: AtomicBool,
    service_login: Mutex<()>,
    courses: Mutex<ServiceLogin>,
    classroom: Mutex<ServiceLogin>,
    zdbk: Mutex<ServiceLogin>,
    yjsy: Mutex<ServiceLogin>,
}

fn parse_cas_execution(text: &str) -> Option<String> {
    if !text.contains("统一身份认证平台") {
        return None;
    }
    let re = Regex::new(r#"<input type="hidden" name="execution" value="(.*?)" />"#).ok()?;
    re.captures(text)
        .and_then(|cap| cap.get(1).map(|m| m.as_str().to_owned()))
        .filter(|value| !value.is_empty())
}

impl ZjuAssist {
    pub async fn login(&mut self, username: &str, password: &str) -> Result<()> {
        if self.is_login() && self.username == username {
            return Ok(());
        }
        if self.active_route() == crate::zju_assist::NetworkRoute::WebVpn {
            self.webvpn
                .ensure_connected(self.allow_saved_webvpn())
                .await
                .map_err(|error| anyhow!("{error}"))?;
        }
        self.logout();
        // Race only the login page, with independent CAS cookies for each route.
        // Through WebVPN every request shares the gateway's single upstream session, so
        // concurrent logins clobber the CAS session and make the POST fail; try in turn.
        if self.active_route() == crate::zju_assist::NetworkRoute::WebVpn {
            let mut last_error = None;
            let mut winner = None;
            for proxy_first in [true, false] {
                let mut candidate = self.clone();
                candidate.jar = Arc::new(Jar::default());
                candidate.proxy_first = Arc::new(AtomicBool::new(proxy_first));
                match candidate.get_cas_execution(true).await {
                    Ok(Some(execution)) => {
                        winner = Some((candidate, execution));
                        break;
                    }
                    Ok(None) => {}
                    Err(error) => last_error = Some(error),
                }
            }
            let (candidate, execution) = winner.ok_or_else(|| {
                last_error.unwrap_or_else(|| anyhow!("Execution value not found"))
            })?;
            self.jar = candidate.jar;
            self.proxy_first.store(
                candidate.proxy_first.load(Ordering::Relaxed),
                Ordering::Relaxed,
            );
            self.authenticate_cas(username, password, Some(execution))
                .await?;
        } else {
            let attempts = [true, false].map(|proxy_first| {
                let mut candidate = self.clone();
                candidate.jar = Arc::new(Jar::default());
                candidate.proxy_first = Arc::new(AtomicBool::new(proxy_first));
                Box::pin(async move {
                    let execution = candidate
                        .get_cas_execution(true)
                        .await?
                        .ok_or_else(|| anyhow!("Execution value not found"))?;
                    Ok::<_, anyhow::Error>((candidate, execution))
                })
            });
            let ((candidate, execution), _) = futures::future::select_ok(attempts).await?;
            self.jar = candidate.jar;
            self.proxy_first.store(
                candidate.proxy_first.load(Ordering::Relaxed),
                Ordering::Relaxed,
            );
            self.authenticate_cas(username, password, Some(execution))
                .await?;
        }
        self.username = username.to_owned();
        self.password = password.to_owned();
        self.session.auth.active.store(true, Ordering::Release);
        Ok(())
    }

    async fn get_cas_execution(&self, single_attempt: bool) -> Result<Option<String>> {
        let mut text = self.fetch_cas_login_page(single_attempt).await?;
        if let Some(execution) = parse_cas_execution(&text) {
            return Ok(Some(execution));
        }
        if text.contains("统一身份认证平台") {
            return Err(anyhow!("Execution value not found"));
        }
        let webvpn_route = self.active_route() == crate::zju_assist::NetworkRoute::WebVpn;
        // Under WebVPN the upstream CAS cookies live on the gateway, so the local jar has
        // no iPlanetDirectoryPro cookie. An active app session is still a valid SSO session.
        if self.is_login() && (webvpn_route || self.has_sso_cookie()) {
            return Ok(None);
        }
        if webvpn_route {
            // A previous login (possibly for another account) left the gateway-side CAS
            // session signed in, so GET /cas/login redirects to the service portal instead
            // of showing the login form. Sign out through the gateway first to get a fresh
            // CAS login page and verify the submitted credentials.
            if let Err(error) = self.send_cas_logout(single_attempt).await {
                log::warn!("CAS logout before login failed: {error}");
            }
            text = self.fetch_cas_login_page(single_attempt).await?;
            if let Some(execution) = parse_cas_execution(&text) {
                return Ok(Some(execution));
            }
            if !text.contains("统一身份认证平台") {
                log::warn!("CAS login page unavailable after logout; still not showing login form");
            }
        }
        Err(anyhow!("统一身份认证返回了异常页面，请重试"))
    }

    async fn fetch_cas_login_page(&self, single_attempt: bool) -> Result<String> {
        let request = self.get("https://zjuam.zju.edu.cn/cas/login");
        let res = if single_attempt {
            request.send_once().await
        } else {
            request.send().await
        }
        .and_then(|response| response.error_for_status())
        .map_err(|error| error.without_url())?;
        res.text().await.map_err(Into::into)
    }

    async fn send_cas_logout(&self, single_attempt: bool) -> Result<()> {
        let request = self.get("https://zjuam.zju.edu.cn/cas/logout");
        let response = if single_attempt {
            request.send_once().await
        } else {
            request.send().await
        }
        .map_err(|error| error.without_url())?;
        // Drain the body so the connection can be reused; the final page is irrelevant.
        let _ = response.text().await;
        Ok(())
    }

    fn has_sso_cookie(&self) -> bool {
        self.cookie_header(&"https://zjuam.zju.edu.cn/cas/login".parse().unwrap())
            .is_some_and(|value| {
                value
                    .split(';')
                    .any(|cookie| cookie.trim().starts_with("iPlanetDirectoryPro="))
            })
    }

    async fn authenticate_cas(
        &self,
        username: &str,
        password: &str,
        execution: Option<String>,
    ) -> Result<()> {
        let execution = match execution {
            Some(execution) => execution,
            None => match self.get_cas_execution(false).await? {
                Some(execution) => execution,
                None => return Ok(()),
            },
        };
        let res = self
            .get("https://zjuam.zju.edu.cn/cas/v2/getPubKey")
            .send()
            .await
            .map_err(|error| error.without_url())?
            .error_for_status()
            .map_err(|error| error.without_url())?;

        let json: Value = res.json().await?;
        let modulus = json["modulus"]
            .as_str()
            .ok_or(anyhow!("Modulus not found"))?;
        let exponent = json["exponent"]
            .as_str()
            .ok_or(anyhow!("Exponent not found"))?;

        let rsapwd = rsa_no_padding(password, modulus, exponent);

        let data = [
            ("username", username),
            ("password", &rsapwd),
            ("execution", execution.as_str()),
            ("_eventId", "submit"),
            ("authcode", ""),
        ];

        let res = self
            .post("https://zjuam.zju.edu.cn/cas/login")
            .form(&data)
            .send()
            .await
            .map_err(|error| error.without_url())?
            .error_for_status()
            .map_err(|error| error.without_url())?;

        if res.text().await?.contains("统一身份认证平台") {
            Err(anyhow!("Login failed: Wrong username or password"))
        } else {
            Ok(())
        }
    }

    pub fn save_auto_login(&self, enabled: bool) -> std::result::Result<(), String> {
        let _storage = self
            .credential_store
            .lock()
            .map_err(|error| error.to_string())?;
        if !self.is_login() {
            return Ok(());
        }
        let entry =
            keyring::Entry::new("zju-assist", "auto-login").map_err(|error| error.to_string())?;
        if enabled {
            if self.password.is_empty() {
                return Err("当前会话缺少登录密码，请退出后重新登录并开启自动登录".to_string());
            }
            entry
                .set_password(&format!("{}\n{}", self.username, self.password))
                .map_err(|error| error.to_string())
        } else {
            match entry.delete_password() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                Err(error) => Err(error.to_string()),
            }
        }
    }

    pub fn has_saved_auto_login(&self) -> std::result::Result<bool, String> {
        let _storage = self
            .credential_store
            .lock()
            .map_err(|error| error.to_string())?;
        if !self.is_login() || self.username.is_empty() {
            return Ok(false);
        }
        let entry =
            keyring::Entry::new("zju-assist", "auto-login").map_err(|error| error.to_string())?;
        match entry.get_password() {
            Ok(content) => {
                let mut lines = content.splitn(2, '\n');
                let saved_username = lines.next().unwrap_or("");
                let saved_password = lines.next().unwrap_or("");
                Ok(saved_username == self.username && !saved_password.is_empty())
            }
            Err(keyring::Error::NoEntry) => Ok(false),
            Err(error) => Err(error.to_string()),
        }
    }

    pub fn logout(&mut self) {
        self.session.auth.active.store(false, Ordering::Release);
        self.session = Arc::default();
        self.jar = Arc::new(Jar::default());
        self.username.clear();
        self.password.clear();
    }

    pub fn is_login(&self) -> bool {
        self.session.auth.active.load(Ordering::Acquire)
    }

    pub async fn connect_services(&self) {
        for service in [
            Service::Courses,
            Service::Classroom,
            Service::Zdbk,
            Service::Yjsy,
        ] {
            if !self.is_login() {
                break;
            }
            if let Err(error) = self.ensure_service(service, false).await {
                log::warn!("Background login {:?}: {}", service, error);
            }
        }
    }

    pub(super) async fn ensure_service(&self, service: Service, refresh: bool) -> Result<String> {
        if !self.is_login() {
            return Err(anyhow!("Not login"));
        }
        let requested = Instant::now();
        let state = match service {
            Service::Courses => &self.session.auth.courses,
            Service::Classroom => &self.session.auth.classroom,
            Service::Zdbk => &self.session.auth.zdbk,
            Service::Yjsy => &self.session.auth.yjsy,
        };
        // Hold the per-service lock through login so concurrent callers share its result.
        let mut state = state.lock().await;
        if !self.is_login() {
            return Err(anyhow!("Not login"));
        }
        if let Some(result) = &state.result {
            if (!refresh && result.is_ok()) || state.completed.is_some_and(|time| time >= requested)
            {
                return result.clone().map_err(anyhow::Error::msg);
            }
        }
        // CAS ticket requests share cookies. Serialize authentication, not API requests.
        let _service_login = self.session.auth.service_login.lock().await;
        if !self.is_login() {
            return Err(anyhow!("Not login"));
        }
        let result = async {
            if refresh || state.result.as_ref().is_some_and(|result| result.is_err()) {
                self.authenticate_cas(&self.username, &self.password, None)
                    .await?;
            }
            match service {
                Service::Courses => self.login_courses().await,
                Service::Classroom => self.login_classroom().await,
                Service::Zdbk => self.login_zdbk().await,
                Service::Yjsy => self.login_yjsy().await,
            }
        }
        .await
        .map_err(|error| error.to_string());
        if !self.is_login() {
            return Err(anyhow!("Not login"));
        }
        state.completed = Some(Instant::now());
        state.result = Some(result.clone());
        result.map_err(anyhow::Error::msg)
    }
}
