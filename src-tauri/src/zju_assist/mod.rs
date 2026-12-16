use reqwest::cookie::Jar;
use std::sync::{atomic::AtomicBool, Arc};

pub mod network;
pub mod webvpn;

pub use network::{NetworkRoute, NetworkState, NetworkStatus, SharedNetworkState};
pub use webvpn::{WebVpnLoginOutcome, WebVpnSession};

#[derive(Default)]
struct Session {
    auth: zjuam::AuthState,
    courses: courses::Cache,
}

#[derive(Clone)]
pub struct ZjuAssist {
    jar: Arc<Jar>,
    username: String,
    password: String,
    proxy_first: Arc<AtomicBool>,
    // Clones share metadata and service state only for the lifetime of this login.
    session: Arc<Session>,
    credential_store: Arc<std::sync::Mutex<()>>,
    // Network/WebVPN state survives CAS logout and is shared by all clones.
    network: SharedNetworkState,
    webvpn: Arc<WebVpnSession>,
}

mod request;
pub(crate) use request::{ZjuError, ZjuResponse};
mod zjuam;
use zjuam::Service;
mod classroom;
mod courses;
mod yjsy;
mod zdbk;
pub use classroom::SubtitleContent;

impl ZjuAssist {
    pub fn new() -> Self {
        Self {
            jar: Arc::new(Jar::default()),
            username: "".to_string(),
            password: "".to_string(),
            proxy_first: Arc::new(AtomicBool::new(true)),
            session: Arc::default(),
            credential_store: Arc::new(std::sync::Mutex::new(())),
            network: Arc::new(std::sync::RwLock::new(NetworkState::default())),
            webvpn: Arc::new(WebVpnSession::new()),
        }
    }

    pub fn get_username(&self) -> String {
        self.username.clone()
    }
}

impl ZjuAssist {
    /// Cookie header for a real (virtual) URL from the CAS/site cookie jar.
    pub(super) fn cookie_header(&self, url: &url::Url) -> Option<String> {
        use reqwest::cookie::CookieStore;
        self.jar
            .cookies(url)
            .and_then(|value| value.to_str().ok().map(str::to_owned))
    }
}
