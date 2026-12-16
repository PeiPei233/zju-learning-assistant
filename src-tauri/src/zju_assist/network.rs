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
            self.mode = parsed;
        }
        self.auto_connect = auto_connect;
        self.auto_reconnect = auto_reconnect;
        self.route_override = None;
    }
}

pub type SharedNetworkState = Arc<RwLock<NetworkState>>;

/// Probes whether this machine is on the ZJU campus network.
pub async fn probe_campus_network() -> Result<bool, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .connect_timeout(Duration::from_secs(3))
        .build()
        .map_err(|error| error.to_string())?;
    let response = client
        .get(CAMPUS_PROBE_URL)
        .send()
        .await
        .map_err(|error| format!("无法检测网络环境：{}", error.without_url()))?;
    if !response.status().is_success() {
        return Err(format!("网络环境检测失败（HTTP {}）", response.status().as_u16()));
    }
    let text = response
        .text()
        .await
        .map_err(|error| format!("读取网络检测结果失败：{}", error.without_url()))?;
    match text.trim() {
        "1" | "2" => Ok(true),
        "0" => Ok(false),
        _ => Err("网络环境检测返回了无法识别的结果".to_owned()),
    }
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
                Some(true) => NetworkRoute::Direct,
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
        let state = self.network.read().unwrap_or_else(|error| error.into_inner());
        state.active_route(&self.webvpn)
    }

    pub fn allow_saved_webvpn_reconnect(&self) -> bool {
        let state = self.network.read().unwrap_or_else(|error| error.into_inner());
        state.auto_reconnect
    }

    pub fn allow_saved_webvpn(&self) -> bool {
        let state = self.network.read().unwrap_or_else(|error| error.into_inner());
        if state.route_override == Some(NetworkRoute::Direct) || state.manual_disconnect {
            return false;
        }
        state.auto_connect
    }

    pub fn set_route_override(&self, direct: bool) {
        let mut state = self.network.write().unwrap_or_else(|error| error.into_inner());
        state.route_override = if direct {
            Some(NetworkRoute::Direct)
        } else {
            None
        };
    }

    pub async fn detect_network(&self) -> NetworkStatus {
        let result = probe_campus_network().await;
        {
            let mut state = self.network.write().unwrap_or_else(|error| error.into_inner());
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
        let mut state = self.network.write().unwrap_or_else(|error| error.into_inner());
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
            self.network
                .write()
                .unwrap_or_else(|error| error.into_inner())
                .manual_disconnect = false;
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
            let mut state = self.network.write().unwrap_or_else(|error| error.into_inner());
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
            self.network
                .write()
                .unwrap_or_else(|error| error.into_inner())
                .manual_disconnect = false;
        }
        Ok(outcome)
    }

    pub async fn webvpn_disconnect(&self, forget_credentials: bool) -> Result<(), String> {
        self.webvpn.disconnect().await;
        {
            let mut state = self.network.write().unwrap_or_else(|error| error.into_inner());
            state.manual_disconnect = true;
        }
        if forget_credentials {
            let _ = tokio::task::spawn_blocking(webvpn::clear_credentials).await;
        }
        Ok(())
    }

    pub async fn saved_webvpn_username() -> Option<String> {
        tokio::task::spawn_blocking(|| webvpn::load_credentials().ok().flatten().map(|(u, _)| u))
            .await
            .ok()
            .flatten()
    }

    pub async fn network_status(&self) -> NetworkStatus {
        let saved_username = Self::saved_webvpn_username().await;
        let state = self.network.read().unwrap_or_else(|error| error.into_inner());
        let webvpn = self.webvpn.status(saved_username);
        NetworkStatus {
            in_campus: state.in_campus,
            error: state.error.clone(),
            mode: state.mode,
            auto_connect: state.auto_connect,
            auto_reconnect: state.auto_reconnect,
            webvpn,
        }
    }
}
