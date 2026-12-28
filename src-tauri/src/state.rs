use lazuli_core::{EmbeddedRdpSession, LocalTunnel, SshSession};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InlineJumpConfig {
    pub host: String,
    pub ssh_port: u16,
    pub username: String,
    pub auth_mode: String, // "password" | "private_key"
    #[serde(default)]
    pub key_path: Option<String>,
    #[serde(default)]
    pub key_data: Option<String>,
    #[serde(default)]
    pub save_password: bool,
    #[serde(default)]
    pub saved_password: Option<String>,
    #[serde(default)]
    pub saved_passphrase: Option<String>,
}

fn default_proxy_jump_mode() -> String {
    "none".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HostProfile {
    pub id: String,
    pub name: String,
    pub host: String,
    pub ssh_port: u16,
    pub rdp_port: u16,
    pub username: String,
    pub auth_mode: String, // "password" | "private_key"
    #[serde(default)]
    pub key_path: Option<String>,
    #[serde(default)]
    pub key_data: Option<String>,
    #[serde(default)]
    pub save_password: bool,
    #[serde(default)]
    pub saved_password: Option<String>,
    #[serde(default)]
    pub saved_passphrase: Option<String>,
    #[serde(default)]
    pub saved_rdp_password: Option<String>,
    #[serde(default = "default_proxy_jump_mode")]
    pub proxy_jump_mode: String, // "none" | "saved_host" | "inline"
    #[serde(default)]
    pub jump_host_id: Option<String>,
    #[serde(default)]
    pub inline_jump: Option<InlineJumpConfig>,
}

pub struct ActiveSession {
    pub host_id: String,
    pub username: String,
    pub cached_password: Option<String>,
    pub ssh: Arc<SshSession>,
    pub tunnel: LocalTunnel,
}

pub struct ActiveRdp {
    pub parent_session_id: String,
    pub rdp: EmbeddedRdpSession,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct AppSettings {
    #[serde(default)]
    pub cli_ctrl_v_paste: bool,
    #[serde(default)]
    pub cli_smart_ctrl_c: bool,
    #[serde(default)]
    pub sftp_show_hidden: bool,
}

pub struct AppState {
    pub sessions: Mutex<HashMap<String, ActiveSession>>,
    pub rdp_sessions: Mutex<HashMap<String, ActiveRdp>>,
    pub pending_connects: Mutex<HashMap<String, tokio::sync::oneshot::Sender<()>>>,
    pub hosts_lock: std::sync::Mutex<()>,
    pub settings_lock: std::sync::Mutex<()>,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
            rdp_sessions: Mutex::new(HashMap::new()),
            pending_connects: Mutex::new(HashMap::new()),
            hosts_lock: std::sync::Mutex::new(()),
            settings_lock: std::sync::Mutex::new(()),
        }
    }
}

pub fn hosts_store_path(app_config_dir: PathBuf) -> PathBuf {
    app_config_dir.join("hosts.json")
}

pub fn load_hosts(path: &PathBuf) -> Vec<HostProfile> {
    if let Ok(raw) = std::fs::read_to_string(path) {
        if let Ok(list) = serde_json::from_str::<Vec<HostProfile>>(&raw) {
            return list;
        }
    }
    Vec::new()
}

pub fn save_hosts(path: &PathBuf, hosts: &[HostProfile]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(hosts).map_err(|e| e.to_string())?;
    std::fs::write(path, json).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

pub fn settings_store_path(app_config_dir: PathBuf) -> PathBuf {
    app_config_dir.join("settings.json")
}

pub fn load_settings(path: &PathBuf) -> AppSettings {
    if let Ok(raw) = std::fs::read_to_string(path) {
        if let Ok(parsed) = serde_json::from_str::<AppSettings>(&raw) {
            return parsed;
        }
    }
    AppSettings::default()
}

pub fn save_settings(path: &PathBuf, settings: &AppSettings) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    std::fs::write(path, json).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}
