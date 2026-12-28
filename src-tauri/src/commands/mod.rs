use base64::Engine;
use lazuli_core::sftp_client::{
    sftp_delete as core_sftp_delete, sftp_download as core_sftp_download,
    sftp_list_dir as core_sftp_list_dir, sftp_mkdir as core_sftp_mkdir,
    sftp_rename as core_sftp_rename, sftp_upload as core_sftp_upload,
    sftp_upload_bytes as core_sftp_upload_bytes,
};
#[cfg(any(target_os = "windows", target_os = "macos"))]
use lazuli_core::updater::download_update_file;
#[cfg(target_os = "windows")]
use lazuli_core::updater::is_windows_portable_install;
use lazuli_core::updater::{check_for_update, validate_release_url};
use lazuli_core::{
    EmbeddedRdpSession, LocalTunnel, RdpConnectConfig, RdpFileOptions, RdpFrameEvent,
    RdpInputCommand, SftpEntry, SshAuth, SshConfig, SshEvent, SshJumpHop, SshSession, UpdateInfo,
};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Arc;
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_opener::OpenerExt;
use tokio::sync::mpsc;
use uuid::Uuid;

use crate::platform;
use crate::state::{
    hosts_store_path, load_hosts, load_settings, save_hosts, save_settings, settings_store_path,
    ActiveRdp, ActiveSession, AppSettings, AppState, HostProfile,
};

#[derive(Debug, Clone, Serialize)]
struct SshDataPayload {
    session_id: String,
    data_b64: String,
}

#[derive(Debug, Clone, Serialize)]
struct SshClosedPayload {
    session_id: String,
    reason: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ConnectResponse {
    pub session_id: String,
    pub local_rdp_port: u16,
    pub remote_rdp_port: u16,
    pub has_rdp_password: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct SftpListResponse {
    pub path: String,
    pub entries: Vec<SftpEntry>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ConnectJumpHopRequest {
    pub host: String,
    pub ssh_port: u16,
    pub username: String,
    pub auth_mode: String,
    pub password: Option<String>,
    pub key_path: Option<String>,
    pub key_data: Option<String>,
    pub passphrase: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ConnectRequest {
    pub host_id: String,
    pub host: String,
    pub ssh_port: u16,
    pub rdp_port: u16,
    pub username: String,
    pub auth_mode: String,
    pub password: Option<String>,
    pub rdp_password: Option<String>,
    pub key_path: Option<String>,
    pub key_data: Option<String>,
    pub passphrase: Option<String>,
    #[serde(default)]
    pub jump_hosts: Vec<ConnectJumpHopRequest>,
    #[serde(default)]
    pub attempt_id: Option<String>,
    pub cols: u32,
    pub rows: u32,
}

#[tauri::command]
pub fn hosts_list(app: AppHandle, state: State<'_, AppState>) -> Result<Vec<HostProfile>, String> {
    let _guard = state.hosts_lock.lock().unwrap_or_else(|e| e.into_inner());
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(load_hosts(&hosts_store_path(dir)))
}

#[tauri::command]
pub fn hosts_save(
    app: AppHandle,
    state: State<'_, AppState>,
    mut profile: HostProfile,
) -> Result<Vec<HostProfile>, String> {
    let _guard = state.hosts_lock.lock().unwrap_or_else(|e| e.into_inner());
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    let path = hosts_store_path(dir);
    let mut hosts = load_hosts(&path);

    if profile.id.is_empty() {
        profile.id = Uuid::new_v4().to_string();
    }

    if let Some(existing) = hosts.iter_mut().find(|h| h.id == profile.id) {
        *existing = profile;
    } else {
        hosts.push(profile);
    }

    save_hosts(&path, &hosts)?;
    Ok(hosts)
}

#[tauri::command]
pub fn hosts_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    host_id: String,
) -> Result<Vec<HostProfile>, String> {
    let _guard = state.hosts_lock.lock().unwrap_or_else(|e| e.into_inner());
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    let path = hosts_store_path(dir);
    let mut hosts = load_hosts(&path);
    hosts.retain(|h| h.id != host_id);
    for h in &mut hosts {
        if h.proxy_jump_mode == "saved_host" && h.jump_host_id.as_deref() == Some(host_id.as_str())
        {
            h.proxy_jump_mode = "none".to_string();
            h.jump_host_id = None;
        }
    }
    save_hosts(&path, &hosts)?;
    Ok(hosts)
}

#[tauri::command]
pub async fn ssh_connect(
    app: AppHandle,
    state: State<'_, AppState>,
    req: ConnectRequest,
) -> Result<ConnectResponse, String> {
    let cached_password = if req.auth_mode == "private_key" {
        req.rdp_password.clone().filter(|p| !p.is_empty())
    } else {
        req.password.clone().filter(|p| !p.is_empty())
    };

    let auth = if req.auth_mode == "private_key" {
        SshAuth::PrivateKey {
            key_path: req.key_path,
            key_data: req.key_data,
            passphrase: req.passphrase,
        }
    } else {
        SshAuth::Password {
            password: req.password.unwrap_or_default(),
        }
    };

    let jump_hosts: Vec<SshJumpHop> = req
        .jump_hosts
        .into_iter()
        .map(|hop| {
            let hop_auth = if hop.auth_mode == "private_key" {
                SshAuth::PrivateKey {
                    key_path: hop.key_path,
                    key_data: hop.key_data,
                    passphrase: hop.passphrase,
                }
            } else {
                SshAuth::Password {
                    password: hop.password.unwrap_or_default(),
                }
            };
            SshJumpHop {
                host: hop.host,
                port: if hop.ssh_port == 0 { 22 } else { hop.ssh_port },
                username: hop.username,
                auth: hop_auth,
            }
        })
        .collect();

    let cfg = SshConfig {
        host: req.host,
        port: req.ssh_port,
        username: req.username.clone(),
        auth,
        jump_hosts,
        cols: req.cols.max(30),
        rows: req.rows.max(10),
    };

    let session_id = Uuid::new_v4().to_string();
    let remote_rdp_port = if req.rdp_port == 0 { 3389 } else { req.rdp_port };
    let attempt_key = req
        .attempt_id
        .clone()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let (cancel_tx, cancel_rx) = tokio::sync::oneshot::channel::<()>();
    state
        .pending_connects
        .lock()
        .await
        .insert(attempt_key.clone(), cancel_tx);

    let (ev_tx, mut ev_rx) = mpsc::unbounded_channel::<SshEvent>();

    let connect_and_tunnel = async {
        let ssh = Arc::new(
            SshSession::connect(&cfg, ev_tx)
                .await
                .map_err(|e| format!("{:#}", e))?,
        );
        let tunnel = match LocalTunnel::start(Arc::clone(&ssh.handle), remote_rdp_port).await {
            Ok(t) => t,
            Err(e) => {
                ssh.close().await;
                return Err(format!("{:#}", e));
            }
        };
        Ok::<_, String>((ssh, tunnel))
    };

    let connect_result = tokio::select! {
        res = connect_and_tunnel => res,
        _ = cancel_rx => Err("CANCELLED".to_string()),
    };
    state.pending_connects.lock().await.remove(&attempt_key);
    let (ssh, tunnel) = connect_result?;

    let local_rdp_port = tunnel.local_port;
    let has_rdp_password = cached_password.is_some();

    let app_clone = app.clone();
    let sid_clone = session_id.clone();
    tokio::spawn(async move {
        let b64 = base64::engine::general_purpose::STANDARD;
        while let Some(ev) = ev_rx.recv().await {
            match ev {
                SshEvent::Data(bytes) => {
                    let _ = app_clone.emit(
                        "ssh-data",
                        SshDataPayload {
                            session_id: sid_clone.clone(),
                            data_b64: b64.encode(bytes),
                        },
                    );
                }
                SshEvent::Closed(reason) => {
                    let _ = app_clone.emit(
                        "ssh-closed",
                        SshClosedPayload {
                            session_id: sid_clone.clone(),
                            reason,
                        },
                    );
                    break;
                }
            }
        }
    });

    state.sessions.lock().await.insert(
        session_id.clone(),
        ActiveSession {
            host_id: req.host_id,
            username: req.username,
            cached_password,
            ssh,
            tunnel,
        },
    );

    Ok(ConnectResponse {
        session_id,
        local_rdp_port,
        remote_rdp_port,
        has_rdp_password,
    })
}

#[tauri::command]
pub async fn ssh_cancel_connect(
    state: State<'_, AppState>,
    attempt_id: String,
) -> Result<(), String> {
    if let Some(cancel_tx) = state.pending_connects.lock().await.remove(&attempt_id) {
        let _ = cancel_tx.send(());
    }
    Ok(())
}

#[tauri::command]
pub async fn ssh_write(
    state: State<'_, AppState>,
    session_id: String,
    data: String,
) -> Result<(), String> {
    let sessions = state.sessions.lock().await;
    let sess = sessions
        .get(&session_id)
        .ok_or_else(|| "SSH session not found".to_string())?;
    sess.ssh.write(data.into_bytes()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ssh_resize(
    state: State<'_, AppState>,
    session_id: String,
    cols: u32,
    rows: u32,
) -> Result<(), String> {
    let sessions = state.sessions.lock().await;
    if let Some(sess) = sessions.get(&session_id) {
        let _ = sess.ssh.resize(cols, rows);
    }
    Ok(())
}

#[tauri::command]
pub async fn ssh_disconnect(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<(), String> {
    // Close any embedded RDP sessions attached to this SSH session first
    {
        let mut rdp_map = state.rdp_sessions.lock().await;
        let to_close: Vec<String> = rdp_map
            .iter()
            .filter(|(_, v)| v.parent_session_id == session_id)
            .map(|(k, _)| k.clone())
            .collect();
        for rdp_id in to_close {
            if let Some(active_rdp) = rdp_map.remove(&rdp_id) {
                active_rdp.rdp.close();
            }
        }
    }

    let removed = state.sessions.lock().await.remove(&session_id);
    if let Some(mut sess) = removed {
        sess.tunnel.stop();
        sess.ssh.close().await;
    }
    Ok(())
}

#[tauri::command]
pub async fn tunnel_info(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<ConnectResponse, String> {
    let sessions = state.sessions.lock().await;
    let sess = sessions
        .get(&session_id)
        .ok_or_else(|| "Session not found".to_string())?;
    Ok(ConnectResponse {
        session_id,
        local_rdp_port: sess.tunnel.local_port,
        remote_rdp_port: sess.tunnel.remote_port,
        has_rdp_password: sess.cached_password.is_some(),
    })
}

#[tauri::command]
pub async fn sftp_list(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
) -> Result<SftpListResponse, String> {
    let handle = {
        let sessions = state.sessions.lock().await;
        let sess = sessions
            .get(&session_id)
            .ok_or_else(|| "Session not found".to_string())?;
        Arc::clone(&sess.ssh.handle)
    };
    let (resolved, entries) = core_sftp_list_dir(&handle, &path)
        .await
        .map_err(|e| format!("{:#}", e))?;
    Ok(SftpListResponse {
        path: resolved,
        entries,
    })
}

#[tauri::command]
pub async fn sftp_mkdir(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
) -> Result<(), String> {
    let handle = {
        let sessions = state.sessions.lock().await;
        let sess = sessions
            .get(&session_id)
            .ok_or_else(|| "Session not found".to_string())?;
        Arc::clone(&sess.ssh.handle)
    };
    core_sftp_mkdir(&handle, &path)
        .await
        .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub async fn sftp_delete(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
    is_dir: bool,
) -> Result<(), String> {
    let handle = {
        let sessions = state.sessions.lock().await;
        let sess = sessions
            .get(&session_id)
            .ok_or_else(|| "Session not found".to_string())?;
        Arc::clone(&sess.ssh.handle)
    };
    core_sftp_delete(&handle, &path, is_dir)
        .await
        .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub async fn sftp_rename(
    state: State<'_, AppState>,
    session_id: String,
    old_path: String,
    new_path: String,
) -> Result<(), String> {
    let handle = {
        let sessions = state.sessions.lock().await;
        let sess = sessions
            .get(&session_id)
            .ok_or_else(|| "Session not found".to_string())?;
        Arc::clone(&sess.ssh.handle)
    };
    core_sftp_rename(&handle, &old_path, &new_path)
        .await
        .map_err(|e| format!("{:#}", e))
}

#[derive(Debug, Clone, Serialize)]
struct SftpProgressEvent {
    session_id: String,
    #[serde(flatten)]
    progress: lazuli_core::SftpTransferProgress,
}

#[tauri::command]
pub async fn sftp_upload(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    local_path: String,
    remote_path: String,
    transfer_id: Option<String>,
) -> Result<(), String> {
    let handle = {
        let sessions = state.sessions.lock().await;
        let sess = sessions
            .get(&session_id)
            .ok_or_else(|| "Session not found".to_string())?;
        Arc::clone(&sess.ssh.handle)
    };
    let transfer_id = transfer_id
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let sid = session_id.clone();
    core_sftp_upload(
        &handle,
        Path::new(&local_path),
        &remote_path,
        transfer_id,
        |progress| {
            let _ = app.emit(
                "sftp-progress",
                SftpProgressEvent {
                    session_id: sid.clone(),
                    progress,
                },
            );
        },
    )
    .await
    .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub async fn sftp_upload_bytes(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    filename: String,
    remote_path: String,
    data_b64: String,
    transfer_id: Option<String>,
) -> Result<(), String> {
    let handle = {
        let sessions = state.sessions.lock().await;
        let sess = sessions
            .get(&session_id)
            .ok_or_else(|| "Session not found".to_string())?;
        Arc::clone(&sess.ssh.handle)
    };
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data_b64.as_bytes())
        .map_err(|e| format!("Invalid upload payload: {}", e))?;
    let transfer_id = transfer_id
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let sid = session_id.clone();
    core_sftp_upload_bytes(
        &handle,
        filename,
        &remote_path,
        &bytes,
        transfer_id,
        |progress| {
            let _ = app.emit(
                "sftp-progress",
                SftpProgressEvent {
                    session_id: sid.clone(),
                    progress,
                },
            );
        },
    )
    .await
    .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub async fn sftp_download(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    remote_path: String,
    local_path: String,
    transfer_id: Option<String>,
) -> Result<(), String> {
    let handle = {
        let sessions = state.sessions.lock().await;
        let sess = sessions
            .get(&session_id)
            .ok_or_else(|| "Session not found".to_string())?;
        Arc::clone(&sess.ssh.handle)
    };
    let transfer_id = transfer_id
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let sid = session_id.clone();
    core_sftp_download(
        &handle,
        &remote_path,
        Path::new(&local_path),
        transfer_id,
        |progress| {
            let _ = app.emit(
                "sftp-progress",
                SftpProgressEvent {
                    session_id: sid.clone(),
                    progress,
                },
            );
        },
    )
    .await
    .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub async fn sftp_download_to_temp(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    remote_path: String,
    transfer_id: Option<String>,
) -> Result<String, String> {
    let handle = {
        let sessions = state.sessions.lock().await;
        let sess = sessions
            .get(&session_id)
            .ok_or_else(|| "Session not found".to_string())?;
        Arc::clone(&sess.ssh.handle)
    };
    let transfer_id = transfer_id
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let temp_dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("sftp-downloads");
    std::fs::create_dir_all(&temp_dir)
        .map_err(|e| format!("Failed to create temp download dir: {}", e))?;

    let safe_id: String = transfer_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(64)
        .collect();
    let safe_prefix = if safe_id.is_empty() {
        "xfer"
    } else {
        safe_id.as_str()
    };
    let temp_path = temp_dir.join(format!("{}-{}.tmp", safe_prefix, Uuid::new_v4()));

    let sid = session_id.clone();
    let res = core_sftp_download(
        &handle,
        &remote_path,
        &temp_path,
        transfer_id,
        |mut progress| {
            progress.done = false;
            let _ = app.emit(
                "sftp-progress",
                SftpProgressEvent {
                    session_id: sid.clone(),
                    progress,
                },
            );
        },
    )
    .await;

    if let Err(e) = res {
        let _ = tokio::fs::remove_file(&temp_path).await;
        return Err(format!("{:#}", e));
    }

    Ok(temp_path.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn rdp_launch(
    state: State<'_, AppState>,
    session_id: String,
    title: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
) -> Result<String, String> {
    let (local_port, username) = {
        let sessions = state.sessions.lock().await;
        let sess = sessions
            .get(&session_id)
            .ok_or_else(|| "SSH session not found".to_string())?;
        let _ = &sess.host_id;
        (sess.tunnel.local_port, sess.username.clone())
    };

    let opts = RdpFileOptions {
        local_port,
        username,
        width: width.unwrap_or(1440),
        height: height.unwrap_or(900),
        fullscreen: false,
        title,
    };

    let path = platform::launch_external_rdp(&opts).map_err(|e| format!("{:#}", e))?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn rdp_embedded_connect(
    state: State<'_, AppState>,
    session_id: String,
    width: u16,
    height: u16,
    password: Option<String>,
    on_event: Channel<RdpFrameEvent>,
) -> Result<String, String> {
    let (ssh_handle, remote_rdp_port, username, resolved_password) = {
        let mut sessions = state.sessions.lock().await;
        let sess = sessions
            .get_mut(&session_id)
            .ok_or_else(|| "SSH session not found".to_string())?;
        if let Some(ref pw) = password {
            if !pw.is_empty() {
                sess.cached_password = Some(pw.clone());
            }
        }
        let pw = password
            .filter(|s| !s.is_empty())
            .or_else(|| sess.cached_password.clone())
            .unwrap_or_default();
        (
            Arc::clone(&sess.ssh.handle),
            sess.tunnel.remote_port,
            sess.username.clone(),
            pw,
        )
    };

    // Close any prior embedded RDP session for this parent SSH session to avoid conflict
    {
        let mut rdp_map = state.rdp_sessions.lock().await;
        let existing_ids: Vec<String> = rdp_map
            .iter()
            .filter(|(_, v)| v.parent_session_id == session_id)
            .map(|(k, _)| k.clone())
            .collect();
        for old_id in existing_ids {
            if let Some(old) = rdp_map.remove(&old_id) {
                old.rdp.close();
            }
        }
    }

    let rdp_id = Uuid::new_v4().to_string();
    let cfg = RdpConnectConfig {
        host: "127.0.0.1".to_string(),
        port: remote_rdp_port,
        username,
        password: resolved_password,
        width,
        height,
    };

    let rdp = EmbeddedRdpSession::connect(ssh_handle, cfg, move |ev| {
        let _ = on_event.send(ev);
    })
    .await
    .map_err(|e| format!("{:#}", e))?;

    state.rdp_sessions.lock().await.insert(
        rdp_id.clone(),
        ActiveRdp {
            parent_session_id: session_id,
            rdp,
        },
    );

    Ok(rdp_id)
}

#[tauri::command]
pub async fn rdp_embedded_input(
    state: State<'_, AppState>,
    rdp_id: String,
    cmd: RdpInputCommand,
) -> Result<(), String> {
    let rdp_map = state.rdp_sessions.lock().await;
    if let Some(active) = rdp_map.get(&rdp_id) {
        active.rdp.send_input(cmd).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn rdp_embedded_disconnect(
    state: State<'_, AppState>,
    rdp_id: String,
) -> Result<(), String> {
    if let Some(active) = state.rdp_sessions.lock().await.remove(&rdp_id) {
        active.rdp.close();
    }
    Ok(())
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
#[derive(Debug, Clone, Serialize)]
struct UpdateDownloadProgressPayload {
    downloaded: u64,
    total: Option<u64>,
    percent: Option<u8>,
}

#[tauri::command]
pub fn app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[tauri::command]
pub async fn app_check_update() -> Result<UpdateInfo, String> {
    check_for_update(env!("CARGO_PKG_VERSION"))
        .await
        .map_err(|e| format!("{:#}", e))
}

#[tauri::command]
pub fn app_open_url(app: AppHandle, url: String) -> Result<(), String> {
    validate_release_url(&url).map_err(|e| format!("{:#}", e))?;
    app.opener()
        .open_url(&url, None::<&str>)
        .map_err(|e| e.to_string())
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
fn is_dir_writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".lazuli-write-probe-{}", std::process::id()));
    match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
    {
        Ok(file) => {
            drop(file);
            let _ = std::fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

#[cfg(target_os = "macos")]
fn find_macos_app_bundle() -> Option<std::path::PathBuf> {
    let exe = std::env::current_exe().ok()?;
    for ancestor in exe.ancestors() {
        if ancestor
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("app"))
            .unwrap_or(false)
            && ancestor.is_dir()
        {
            return Some(ancestor.to_path_buf());
        }
    }
    None
}

#[tauri::command]
pub async fn app_download_and_install_update(
    app: AppHandle,
    download_url: String,
    asset_name: String,
    expected_sha256: Option<String>,
) -> Result<String, String> {
    validate_release_url(&download_url).map_err(|e| format!("{:#}", e))?;

    let safe_name = Path::new(&asset_name)
        .file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("lazuli-client-update")
        .to_string();

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        let update_dir = std::env::temp_dir().join("lazuli-client-updates");
        let dest = update_dir.join(&safe_name);
        let app_for_progress = app.clone();
        let mut last_percent: Option<u8> = None;
        let mut last_bytes: u64 = 0;

        let saved_path = download_update_file(
            &download_url,
            &dest,
            expected_sha256.as_deref(),
            move |downloaded, total| {
                let percent = total
                    .filter(|t| *t > 0)
                    .map(|t| ((downloaded.saturating_mul(100)) / t).min(100) as u8);
                let finished = total.map(|t| downloaded >= t).unwrap_or(false);
                if percent != last_percent
                    || downloaded.saturating_sub(last_bytes) >= 131_072
                    || finished
                {
                    last_percent = percent;
                    last_bytes = downloaded;
                    let _ = app_for_progress.emit(
                        "update-download-progress",
                        UpdateDownloadProgressPayload {
                            downloaded,
                            total,
                            percent,
                        },
                    );
                }
            },
        )
        .await
        .map_err(|e| format!("{:#}", e))?;

        let lower_name = saved_path
            .file_name()
            .and_then(|s| s.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();
        let is_msi = saved_path
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| s.eq_ignore_ascii_case("msi"))
            .unwrap_or(false);
        let is_setup = lower_name.ends_with("-setup.exe");

        if is_windows_portable_install() && !is_msi && !is_setup {
            let current_exe = std::env::current_exe()
                .map_err(|e| format!("Failed to resolve current executable: {}", e))?;
            if !current_exe.parent().map(is_dir_writable).unwrap_or(false) {
                return Err(
                    "현재 폴더에 쓰기 권한이 없어 자동 교체할 수 없습니다. 릴리즈 페이지에서 수동으로 교체해 주세요."
                        .to_string(),
                );
            }

            let script_path = update_dir.join("apply-portable-update.ps1");
            let script = r#"param(
  [int]$TargetPid,
  [string]$SourcePath,
  [string]$DestPath
)
$ErrorActionPreference = "Stop"
for ($i = 0; $i -lt 80; $i++) {
  if (-not (Get-Process -Id $TargetPid -ErrorAction SilentlyContinue)) { break }
  Start-Sleep -Milliseconds 250
}
$backupPath = "$DestPath.bak"
$copied = $false
for ($i = 0; $i -lt 20; $i++) {
  try {
    if (Test-Path -LiteralPath $backupPath) { Remove-Item -LiteralPath $backupPath -Force -ErrorAction SilentlyContinue }
    if (Test-Path -LiteralPath $DestPath) { Move-Item -LiteralPath $DestPath -Destination $backupPath -Force }
    Move-Item -LiteralPath $SourcePath -Destination $DestPath -Force
    $copied = $true
    break
  } catch {
    Start-Sleep -Milliseconds 300
  }
}
if ($copied) {
  Remove-Item -LiteralPath $backupPath -Force -ErrorAction SilentlyContinue
  Start-Process -FilePath $DestPath
} elseif (Test-Path -LiteralPath $backupPath) {
  Move-Item -LiteralPath $backupPath -Destination $DestPath -Force -ErrorAction SilentlyContinue
}
Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue
"#;
            std::fs::write(&script_path, script)
                .map_err(|e| format!("Failed to write portable updater script: {}", e))?;

            std::process::Command::new("powershell.exe")
                .args([
                    "-NoProfile",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-WindowStyle",
                    "Hidden",
                    "-File",
                ])
                .arg(&script_path)
                .arg("-TargetPid")
                .arg(std::process::id().to_string())
                .arg("-SourcePath")
                .arg(&saved_path)
                .arg("-DestPath")
                .arg(&current_exe)
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|e| format!("Failed to start portable updater script: {}", e))?;

            let app_clone = app.clone();
            tokio::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(600)).await;
                app_clone.exit(0);
            });

            return Ok("PORTABLE_UPDATING".to_string());
        }

        if is_msi {
            std::process::Command::new("msiexec")
                .arg("/i")
                .arg(&saved_path)
                .spawn()
                .map_err(|e| format!("Failed to launch MSI installer: {}", e))?;
        } else {
            std::process::Command::new(&saved_path)
                .spawn()
                .map_err(|e| format!("Failed to launch update installer: {}", e))?;
        }

        let app_clone = app.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(600)).await;
            app_clone.exit(0);
        });

        return Ok("INSTALLER_LAUNCHED".to_string());
    }

    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::PermissionsExt;

        let auto_app_dest = find_macos_app_bundle()
            .filter(|app_path| app_path.parent().map(is_dir_writable).unwrap_or(false));
        let base_dir = if auto_app_dest.is_some() {
            std::env::temp_dir().join("lazuli-client-updates")
        } else {
            app.path()
                .download_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("lazuli-client-updates"))
        };
        let dest = base_dir.join(&safe_name);
        let app_for_progress = app.clone();
        let mut last_percent: Option<u8> = None;
        let mut last_bytes: u64 = 0;

        let saved_path = download_update_file(
            &download_url,
            &dest,
            expected_sha256.as_deref(),
            move |downloaded, total| {
                let percent = total
                    .filter(|t| *t > 0)
                    .map(|t| ((downloaded.saturating_mul(100)) / t).min(100) as u8);
                let finished = total.map(|t| downloaded >= t).unwrap_or(false);
                if percent != last_percent
                    || downloaded.saturating_sub(last_bytes) >= 131_072
                    || finished
                {
                    last_percent = percent;
                    last_bytes = downloaded;
                    let _ = app_for_progress.emit(
                        "update-download-progress",
                        UpdateDownloadProgressPayload {
                            downloaded,
                            total,
                            percent,
                        },
                    );
                }
            },
        )
        .await
        .map_err(|e| format!("{:#}", e))?;

        let _ = std::process::Command::new("xattr")
            .args(["-cr"])
            .arg(&saved_path)
            .status();

        if let Some(app_dest) = auto_app_dest {
            let script_path = base_dir.join("apply-macos-update.sh");
            let script = r#"#!/bin/sh
set -u
TARGET_PID="$1"
DMG_PATH="$2"
APP_DEST="$3"
SCRIPT_PATH="$0"
MOUNT_DIR="$(mktemp -d /tmp/lazuli-update.XXXXXX)"
BACKUP_PATH="${APP_DEST}.backup.$$"
REPLACED=0

cleanup() {
  if [ -n "${MOUNT_DIR:-}" ] && [ -d "$MOUNT_DIR" ]; then
    hdiutil detach "$MOUNT_DIR" -quiet >/dev/null 2>&1 || hdiutil detach "$MOUNT_DIR" -force -quiet >/dev/null 2>&1 || true
    rmdir "$MOUNT_DIR" >/dev/null 2>&1 || true
  fi
  rm -f "$SCRIPT_PATH" >/dev/null 2>&1 || true
}
trap cleanup EXIT

i=0
while [ "$i" -lt 80 ]; do
  if ! kill -0 "$TARGET_PID" 2>/dev/null; then
    break
  fi
  sleep 0.25
  i=$((i + 1))
done

if ! hdiutil attach -nobrowse -readonly -mountpoint "$MOUNT_DIR" -quiet "$DMG_PATH"; then
  open "$DMG_PATH" >/dev/null 2>&1 || true
  exit 1
fi

SRC_APP=""
for candidate in "$MOUNT_DIR"/*.app; do
  if [ -d "$candidate" ]; then
    SRC_APP="$candidate"
    break
  fi
done

if [ -z "$SRC_APP" ]; then
  open "$DMG_PATH" >/dev/null 2>&1 || true
  exit 1
fi

if [ -e "$APP_DEST" ]; then
  if ! mv "$APP_DEST" "$BACKUP_PATH"; then
    open "$DMG_PATH" >/dev/null 2>&1 || true
    exit 1
  fi
fi

if ditto "$SRC_APP" "$APP_DEST"; then
  REPLACED=1
  xattr -cr "$APP_DEST" >/dev/null 2>&1 || true
  codesign --force --deep --sign - "$APP_DEST" >/dev/null 2>&1 || true
  rm -rf "$BACKUP_PATH" >/dev/null 2>&1 || true
  rm -f "$DMG_PATH" >/dev/null 2>&1 || true
  open "$APP_DEST" >/dev/null 2>&1 || true
else
  if [ "$REPLACED" -eq 0 ] && [ -e "$BACKUP_PATH" ]; then
    rm -rf "$APP_DEST" >/dev/null 2>&1 || true
    mv "$BACKUP_PATH" "$APP_DEST" >/dev/null 2>&1 || true
  fi
  open "$DMG_PATH" >/dev/null 2>&1 || true
  exit 1
fi
"#;
            std::fs::write(&script_path, script)
                .map_err(|e| format!("Failed to write macOS updater script: {}", e))?;
            let _ = std::fs::set_permissions(&script_path, std::fs::Permissions::from_mode(0o700));

            std::process::Command::new("/bin/sh")
                .arg(&script_path)
                .arg(std::process::id().to_string())
                .arg(&saved_path)
                .arg(&app_dest)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .map_err(|e| format!("Failed to start macOS updater script: {}", e))?;

            let app_clone = app.clone();
            tokio::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(600)).await;
                app_clone.exit(0);
            });

            return Ok("MACOS_AUTO_UPDATING".to_string());
        }

        std::process::Command::new("open")
            .arg(&saved_path)
            .spawn()
            .map_err(|e| format!("Failed to open downloaded DMG: {}", e))?;

        return Ok(format!("DMG_OPENED:{}", saved_path.display()));
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = (safe_name, expected_sha256);
        app.opener()
            .open_url(&download_url, None::<&str>)
            .map_err(|e| e.to_string())?;
        Ok("BROWSER_OPENED".to_string())
    }
}

#[tauri::command]
pub fn settings_get(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<AppSettings, String> {
    let _guard = state.settings_lock.lock().unwrap_or_else(|e| e.into_inner());
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(load_settings(&settings_store_path(dir)))
}

#[tauri::command]
pub fn settings_save(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    let _guard = state.settings_lock.lock().unwrap_or_else(|e| e.into_inner());
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    save_settings(&settings_store_path(dir), &settings)?;
    Ok(settings)
}

#[tauri::command]
pub fn clipboard_read_text(app: AppHandle) -> Result<String, String> {
    app.clipboard().read_text().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn clipboard_write_text(app: AppHandle, text: String) -> Result<(), String> {
    app.clipboard().write_text(text).map_err(|e| e.to_string())
}
