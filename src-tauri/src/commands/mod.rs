use base64::Engine;
use lazuli_core::sftp_client::{
    sftp_delete as core_sftp_delete, sftp_download as core_sftp_download,
    sftp_list_dir as core_sftp_list_dir, sftp_mkdir as core_sftp_mkdir,
    sftp_rename as core_sftp_rename, sftp_upload as core_sftp_upload,
    sftp_upload_bytes as core_sftp_upload_bytes,
};
use lazuli_core::{
    EmbeddedRdpSession, LocalTunnel, RdpConnectConfig, RdpFileOptions, RdpFrameEvent,
    RdpInputCommand, SftpEntry, SshAuth, SshConfig, SshEvent, SshJumpHop, SshSession,
};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Arc;
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::mpsc;
use uuid::Uuid;

use crate::platform;
use crate::state::{
    hosts_store_path, load_hosts, save_hosts, ActiveRdp, ActiveSession, AppState, HostProfile,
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

#[tauri::command]
pub async fn sftp_upload(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    local_path: String,
    remote_path: String,
) -> Result<(), String> {
    let handle = {
        let sessions = state.sessions.lock().await;
        let sess = sessions
            .get(&session_id)
            .ok_or_else(|| "Session not found".to_string())?;
        Arc::clone(&sess.ssh.handle)
    };
    let transfer_id = Uuid::new_v4().to_string();
    core_sftp_upload(
        &handle,
        Path::new(&local_path),
        &remote_path,
        transfer_id,
        |progress| {
            let _ = app.emit("sftp-progress", progress);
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
    let transfer_id = Uuid::new_v4().to_string();
    core_sftp_upload_bytes(
        &handle,
        filename,
        &remote_path,
        &bytes,
        transfer_id,
        |progress| {
            let _ = app.emit("sftp-progress", progress);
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
) -> Result<(), String> {
    let handle = {
        let sessions = state.sessions.lock().await;
        let sess = sessions
            .get(&session_id)
            .ok_or_else(|| "Session not found".to_string())?;
        Arc::clone(&sess.ssh.handle)
    };
    let transfer_id = Uuid::new_v4().to_string();
    core_sftp_download(
        &handle,
        &remote_path,
        Path::new(&local_path),
        transfer_id,
        |progress| {
            let _ = app.emit("sftp-progress", progress);
        },
    )
    .await
    .map_err(|e| format!("{:#}", e))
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
