use super::webvpn::{self, WebVpnLoginOutcome, WebVpnSession, WebVpnStatus};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};

pub const CAMPUS_PROBE_URL: &str = "https://mirrors.zju.edu.cn/api/is_campus_network";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum NetworkMode {
    #[serde(rename = "auto")]
    Auto,
    #[serde(rename = "direct")]
    Direct,
    #[serde(rename = "webvpn")]
    WebVpn,
}

impl NetworkMode {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "auto" => Some(Self::Auto),
            "direct" => Some(Self::Direct),
            "webvpn" => Some(Self::WebVpn),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NetworkRoute {
    Direct,
    WebVpn,
}

#[derive(Debug, Clone, Serialize)]
pub struct NetworkStatus {
    pub in_campus: Option<bool>,
    pub error: Option<String>,
    pub mode: NetworkMode,
    pub auto_connect: bool,
    pub auto_reconnect: bool,
    pub manual_disconnect: bool,
    pub webvpn: WebVpnStatus,
}

pub struct NetworkState {
    pub mode: NetworkMode,
    pub in_campus: Option<bool>,
    pub error: Option<String>,
    pub checked_at: Option<Instant>,
    pub auto_connect: bool,
    pub auto_reconnect: bool,
    pub route_override: Option<NetworkRoute>,
    pub manual_disconnect: bool,
}

impl Default for NetworkState {
    fn default() -> Self {
        Self {
            mode: NetworkMode::Auto,
            in_campus: None,
            error: None,
            checked_at: None,
            auto_connect: true,
            auto_reconnect: true,
            route_override: None,
            manual_disconnect: false,
        }
    }
}

impl NetworkState {
    pub fn apply_config(&mut self, mode: &str, auto_connect: bool, auto_reconnect: bool) {
        if let Some(parsed) = NetworkMode::parse(mode) {
            if parsed != self.mode {
                self.route_override = None;
            }
            self.mode = parsed;
        }
        self.auto_connect = auto_connect;
        self.auto_reconnect = auto_reconnect;
    }
}

pub type SharedNetworkState = Arc<RwLock<NetworkState>>;

const DIRECT_FALLBACK_PROBE_URL: &str = "https://zjuam.zju.edu.cn/cas/login";
/// The WebVPN gateway rejects the default reqwest User-Agent with HTTP 500, so probes
/// use a browser User-Agent to get a reliable answer from the login page.
const PROBE_USER_AGENT: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36";

/// Probes whether this machine can directly reach ZJU services (campus network or RVPN).
pub async fn probe_campus_network() -> Result<bool, String> {
    let build = |no_proxy: bool| -> Result<reqwest::Client, String> {
        let builder = reqwest::Client::builder()
            .timeout(Duration::from_secs(5))
            .connect_timeout(Duration::from_secs(3))
            .user_agent(PROBE_USER_AGENT);
        let builder = if no_proxy {
            builder.no_proxy()
        } else {
            builder
        };
        builder.build().map_err(|error| error.to_string())
    };
    let proxied = build(false)?;
    match probe_campus_network_with(&proxied).await {
        Ok(in_campus) => Ok(in_campus),
        Err(proxied_error) => match build(true) {
            Ok(direct) => probe_campus_network_with(&direct)
                .await
                .map_err(|_| proxied_error),
            Err(_) => Err(proxied_error),
        },
    }
}

async fn probe_campus_network_with(client: &reqwest::Client) -> Result<bool, String> {
    let probe_error = match client.get(CAMPUS_PROBE_URL).send().await {
        Ok(response) if response.status().is_success() => {
            let text = response
                .text()
                .await
                .map_err(|error| format!("读取网络检测结果失败：{}", error.without_url()))?;
            match text.trim() {
                "1" | "2" => return Ok(true),
                "0" => return Ok(false),
                _ => "网络环境检测返回了无法识别的结果".to_owned(),
            }
        }
        Ok(response) => format!("网络环境检测失败（HTTP {}）", response.status().as_u16()),
        Err(error) => format!("无法检测网络环境：{}", error.without_url()),
    };
    // The mirror probe is occasionally blocked while the campus CAS endpoint is still
    // directly reachable (e.g. on campus behind a strict proxy). Treat that as direct access.
    if let Ok(response) = client
        .get(DIRECT_FALLBACK_PROBE_URL)
        .timeout(Duration::from_secs(4))
        .send()
        .await
    {
        let status = response.status();
        if status.is_success() || status.is_redirection() {
            return Ok(true);
        }
    }
    // On some off-campus networks both campus probes are blocked directly while the
    // WebVPN gateway stays reachable. That is still a definite "not on campus" answer.
    if let Ok(response) = client
        .get(format!("{}/login", webvpn::WEBVPN_BASE))
        .timeout(Duration::from_secs(4))
        .send()
        .await
    {
        let status = response.status();
        if status.is_success() || status.is_redirection() {
            return Ok(false);
        }
    }
    Err(probe_error)
}

impl NetworkState {
    pub fn active_route(&self, webvpn: &WebVpnSession) -> NetworkRoute {
        if let Some(route) = self.route_override {
            return route;
        }
        match self.mode {
            NetworkMode::Direct => NetworkRoute::Direct,
            NetworkMode::WebVpn => NetworkRoute::WebVpn,
            NetworkMode::Auto => match self.in_campus {
                // On campus, prefer direct unless the user explicitly connected WebVPN.
                Some(true) if !webvpn.is_connected() => NetworkRoute::Direct,
                Some(true) => NetworkRoute::WebVpn,
                Some(false) => NetworkRoute::WebVpn,
                None => {
                    if webvpn.is_connected() {
                        NetworkRoute::WebVpn
                    } else {
                        NetworkRoute::Direct
                    }
                }
            },
        }
    }
}

impl super::ZjuAssist {
    pub fn apply_network_config(&self, mode: &str, auto_connect: bool, auto_reconnect: bool) {
        self.network
            .write()
            .unwrap_or_else(|error| error.into_inner())
            .apply_config(mode, auto_connect, auto_reconnect);
    }

    pub fn active_route(&self) -> NetworkRoute {
        let state = self
            .network
            .read()
            .unwrap_or_else(|error| error.into_inner());
        state.active_route(&self.webvpn)
    }

    pub fn allow_saved_webvpn_reconnect(&self) -> bool {
        let state = self
            .network
            .read()
            .unwrap_or_else(|error| error.into_inner());
        state.auto_reconnect && !state.manual_disconnect
    }

    pub fn allow_saved_webvpn(&self) -> bool {
        let state = self
            .network
            .read()
            .unwrap_or_else(|error| error.into_inner());
        if state.route_override == Some(NetworkRoute::Direct) || state.manual_disconnect {
            return false;
        }
        state.auto_connect
    }

    pub fn set_route_override(&self, direct: bool) {
        let mut state = self
            .network
            .write()
            .unwrap_or_else(|error| error.into_inner());
        state.route_override = if direct {
            Some(NetworkRoute::Direct)
        } else {
            None
        };
    }

    pub async fn detect_network(&self) -> NetworkStatus {
        let result = probe_campus_network().await;
        {
            let mut state = self
                .network
                .write()
                .unwrap_or_else(|error| error.into_inner());
            state.checked_at = Some(Instant::now());
            match &result {
                Ok(in_campus) => {
                    state.in_campus = Some(*in_campus);
                    state.error = None;
                }
                Err(error) => {
                    state.in_campus = None;
                    state.error = Some(error.clone());
                }
            }
        }
        self.network_status().await
    }

    pub fn set_network_error(&self, error: Option<String>) {
        let mut state = self
            .network
            .write()
            .unwrap_or_else(|error| error.into_inner());
        state.error = error;
    }

    pub async fn webvpn_login(
        &self,
        username: &str,
        password: &str,
        remember: bool,
    ) -> Result<WebVpnLoginOutcome, String> {
        let outcome = self
            .webvpn
            .connect(username, password, remember)
            .await
            .map_err(|error| error.to_string())?;
        if matches!(outcome, WebVpnLoginOutcome::Connected) {
            self.set_network_error(None);
            let mut state = self
                .network
                .write()
                .unwrap_or_else(|error| error.into_inner());
            state.manual_disconnect = false;
            // Connecting explicitly supersedes a previous "direct only" override.
            state.route_override = None;
        }
        Ok(outcome)
    }

    pub async fn webvpn_login_saved(&self) -> Result<WebVpnLoginOutcome, String> {
        let outcome = self
            .webvpn
            .connect_saved()
            .await
            .map_err(|error| error.to_string())?;
        if matches!(outcome, WebVpnLoginOutcome::Connected) {
            self.set_network_error(None);
            let mut state = self
                .network
                .write()
                .unwrap_or_else(|error| error.into_inner());
            state.manual_disconnect = false;
            state.route_override = None;
        }
        Ok(outcome)
    }

    pub async fn webvpn_submit_second_step(
        &self,
        code: &str,
        remember: bool,
    ) -> Result<WebVpnLoginOutcome, String> {
        let outcome = self
            .webvpn
            .submit_second_step(code, remember)
            .await
            .map_err(|error| error.to_string())?;
        if matches!(outcome, WebVpnLoginOutcome::Connected) {
            self.set_network_error(None);
            let mut state = self
                .network
                .write()
                .unwrap_or_else(|error| error.into_inner());
            state.manual_disconnect = false;
            state.route_override = None;
        }
        Ok(outcome)
    }

    pub async fn webvpn_disconnect(&self, forget_credentials: bool) -> Result<(), String> {
        self.webvpn.disconnect().await;
        {
            let mut state = self
                .network
                .write()
                .unwrap_or_else(|error| error.into_inner());
            state.manual_disconnect = true;
        }
        if forget_credentials {
            match tokio::task::spawn_blocking(webvpn::clear_credentials).await {
                Ok(Ok(())) => {}
                Ok(Err(error)) => {
                    return Err(format!("清除已保存的 WebVPN 凭据失败：{error}"));
                }
                Err(error) => {
                    return Err(format!("清除已保存的 WebVPN 凭据失败：{error}"));
                }
            }
        }
        Ok(())
    }

    pub async fn webvpn_cancel_second_step(&self) {
        self.webvpn.cancel_pending();
    }

    pub async fn saved_webvpn_username() -> Option<String> {
        tokio::task::spawn_blocking(|| webvpn::load_credentials().ok().flatten().map(|(u, _)| u))
            .await
            .ok()
            .flatten()
    }

    pub async fn network_status(&self) -> NetworkStatus {
        let saved_username = Self::saved_webvpn_username().await;
        let state = self
            .network
            .read()
            .unwrap_or_else(|error| error.into_inner());
        let webvpn = self.webvpn.status(saved_username);
        NetworkStatus {
            in_campus: state.in_campus,
            error: state.error.clone(),
            mode: state.mode,
            auto_connect: state.auto_connect,
            auto_reconnect: state.auto_reconnect,
            manual_disconnect: state.manual_disconnect,
            webvpn,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unrelated_config_update_preserves_route_override() {
        let mut state = NetworkState::default();
        state.route_override = Some(NetworkRoute::Direct);
        state.apply_config("auto", false, false);
        assert_eq!(state.route_override, Some(NetworkRoute::Direct));
        assert!(!state.auto_connect);

        state.apply_config("webvpn", false, false);
        assert_eq!(state.route_override, None);
        assert_eq!(state.mode, NetworkMode::WebVpn);
    }
}
