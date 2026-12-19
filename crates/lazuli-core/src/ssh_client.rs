use anyhow::{anyhow, Context, Result};
use russh::client::{self, Handle};
use russh::keys::{decode_secret_key, load_secret_key, PrivateKeyWithHashAlg, PublicKeyOrCertificate};
use russh::{ChannelMsg, Disconnect};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::{Arc, Mutex, Once, OnceLock};
use std::task::{Context as TaskContext, Poll};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::sync::mpsc;

static PANIC_HOOK_INIT: Once = Once::new();
static LAST_PANIC: OnceLock<Mutex<Option<String>>> = OnceLock::new();

fn ensure_panic_hook() {
    PANIC_HOOK_INIT.call_once(|| {
        let store = LAST_PANIC.get_or_init(|| Mutex::new(None));
        let prev = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            let loc = info
                .location()
                .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
                .unwrap_or_else(|| "unknown".to_string());
            let msg = format!("panic at {}: {}", loc, info);
            if let Ok(mut guard) = store.lock() {
                *guard = Some(msg);
            }
            prev(info);
        }));
    });
}

fn take_last_panic() -> Option<String> {
    LAST_PANIC
        .get()
        .and_then(|m| m.lock().ok())
        .and_then(|mut g| g.take())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SshAuth {
    Password {
        password: String,
    },
    PrivateKey {
        key_path: Option<String>,
        key_data: Option<String>,
        passphrase: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SshJumpHop {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth: SshAuth,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SshConfig {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth: SshAuth,
    #[serde(default)]
    pub jump_hosts: Vec<SshJumpHop>,
    pub cols: u32,
    pub rows: u32,
}

#[derive(Debug, Clone)]
pub enum SshEvent {
    Data(Vec<u8>),
    Closed(String),
}

enum PtyCommand {
    Write(Vec<u8>),
    Resize { cols: u32, rows: u32 },
    Close,
}

struct TrackedStream<S> {
    inner: S,
    io_error: Arc<Mutex<Option<String>>>,
    label: String,
}

impl<S> TrackedStream<S> {
    fn record_error(&self, msg: String) {
        if let Ok(mut guard) = self.io_error.lock() {
            if guard.is_none() {
                *guard = Some(format!("{}: {}", self.label, msg));
            }
        }
    }
}

impl<S: AsyncRead + Unpin> AsyncRead for TrackedStream<S> {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut TaskContext<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        let before = buf.filled().len();
        let res = Pin::new(&mut self.inner).poll_read(cx, buf);
        match &res {
            Poll::Ready(Ok(())) if buf.filled().len() == before => {
                self.record_error("remote EOF (connection closed by peer/network)".to_string());
            }
            Poll::Ready(Err(e)) => {
                self.record_error(format!("read error: {}", e));
            }
            _ => {}
        }
        res
    }
}

impl<S: AsyncWrite + Unpin> AsyncWrite for TrackedStream<S> {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut TaskContext<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        let res = Pin::new(&mut self.inner).poll_write(cx, buf);
        if let Poll::Ready(Err(e)) = &res {
            self.record_error(format!("write error: {}", e));
        }
        res
    }

    fn poll_flush(
        mut self: Pin<&mut Self>,
        cx: &mut TaskContext<'_>,
    ) -> Poll<std::io::Result<()>> {
        let res = Pin::new(&mut self.inner).poll_flush(cx);
        if let Poll::Ready(Err(e)) = &res {
            self.record_error(format!("flush error: {}", e));
        }
        res
    }

    fn poll_shutdown(
        mut self: Pin<&mut Self>,
        cx: &mut TaskContext<'_>,
    ) -> Poll<std::io::Result<()>> {
        let res = Pin::new(&mut self.inner).poll_shutdown(cx);
        if let Poll::Ready(Err(e)) = &res {
            self.record_error(format!("shutdown error: {}", e));
        }
        res
    }
}

pub struct ClientHandler {
    disconnect_reason: Arc<Mutex<Option<String>>>,
}

impl client::Handler for ClientHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        _server_public_key: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        Ok(true)
    }

    async fn disconnected(
        &mut self,
        reason: client::DisconnectReason<Self::Error>,
    ) -> Result<(), Self::Error> {
        let msg = match &reason {
            client::DisconnectReason::ReceivedDisconnect(info) => {
                format!("server disconnect ({:?}: {})", info.reason_code, info.message)
            }
            client::DisconnectReason::Error(err) => {
                format!("transport error: {}", err)
            }
        };
        if let Ok(mut guard) = self.disconnect_reason.lock() {
            *guard = Some(msg);
        }
        match reason {
            client::DisconnectReason::ReceivedDisconnect(_) => Ok(()),
            client::DisconnectReason::Error(e) => Err(e),
        }
    }
}

fn make_russh_config() -> Arc<client::Config> {
    Arc::new(client::Config {
        inactivity_timeout: None,
        keepalive_interval: Some(Duration::from_secs(30)),
        keepalive_max: 10,
        ..Default::default()
    })
}

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);

async fn with_timeout<T, F>(
    dur: Duration,
    fut: F,
    timeout_msg: impl FnOnce() -> String,
) -> Result<T>
where
    F: std::future::Future<Output = Result<T>>,
{
    tokio::time::timeout(dur, fut)
        .await
        .map_err(|_| anyhow!("{}", timeout_msg()))?
}

async fn authenticate_handle(
    handle: &mut Handle<ClientHandler>,
    username: &str,
    auth: &SshAuth,
    label: &str,
) -> Result<()> {
    let auth_res = match auth {
        SshAuth::Password { password } => handle
            .authenticate_password(username, password)
            .await
            .with_context(|| format!("{}: SSH password authentication failed", label))?,
        SshAuth::PrivateKey {
            key_path,
            key_data,
            passphrase,
        } => {
            let key_pair = if let Some(pem) = key_data.as_deref().filter(|s| !s.trim().is_empty()) {
                decode_secret_key(pem.trim(), passphrase.as_deref())
                    .with_context(|| format!("{}: Failed to decode pasted SSH private key", label))?
            } else if let Some(path) = key_path.as_deref().filter(|s| !s.trim().is_empty()) {
                let expanded = expand_tilde(path);
                load_secret_key(&expanded, passphrase.as_deref()).with_context(|| {
                    format!(
                        "{}: Failed to load SSH private key: {}",
                        label,
                        expanded.display()
                    )
                })?
            } else {
                return Err(anyhow!(
                    "{}: No SSH private key path or PEM content provided",
                    label
                ));
            };
            let hash_alg = handle
                .best_supported_rsa_hash()
                .await
                .ok()
                .flatten()
                .flatten();
            let key_with_alg = PrivateKeyWithHashAlg::new(Arc::new(key_pair), hash_alg);
            handle
                .authenticate_publickey(username, key_with_alg)
                .await
                .with_context(|| format!("{}: SSH public key authentication failed", label))?
        }
    };

    if !auth_res.success() {
        return Err(anyhow!("{}: SSH authentication rejected by server", label));
    }

    Ok(())
}

async fn disconnect_handles(handles: &[Arc<Handle<ClientHandler>>]) {
    for h in handles.iter().rev() {
        let _ = h
            .disconnect(Disconnect::ByApplication, "User disconnected", "en")
            .await;
    }
}

pub struct SshSession {
    pub handle: Arc<Handle<ClientHandler>>,
    jump_handles: Vec<Arc<Handle<ClientHandler>>>,
    pty_tx: mpsc::UnboundedSender<PtyCommand>,
}

impl SshSession {
    pub async fn connect(
        cfg: &SshConfig,
        event_tx: mpsc::UnboundedSender<SshEvent>,
    ) -> Result<Self> {
        ensure_panic_hook();

        let disconnect_reason = Arc::new(Mutex::new(None::<String>));
        let io_error = Arc::new(Mutex::new(None::<String>));
        let target_port = if cfg.port == 0 { 22 } else { cfg.port };
        let target_label = format!("Target ({}@{}:{})", cfg.username, cfg.host, target_port);

        let mut jump_handles: Vec<Arc<Handle<ClientHandler>>> = Vec::new();
        let mut jump_disconnect_reasons: Vec<(String, Arc<Mutex<Option<String>>>)> = Vec::new();

        let handle = if cfg.jump_hosts.is_empty() {
            let tcp = with_timeout(
                CONNECT_TIMEOUT,
                async {
                    tokio::net::TcpStream::connect((cfg.host.as_str(), target_port))
                        .await
                        .with_context(|| format!("Failed to connect to {}:{}", cfg.host, target_port))
                },
                || {
                    format!(
                        "Connection timed out after {}s ({}:{})",
                        CONNECT_TIMEOUT.as_secs(),
                        cfg.host,
                        target_port
                    )
                },
            )
            .await?;
            let _ = tcp.set_nodelay(true);

            let tracked = TrackedStream {
                inner: tcp,
                io_error: Arc::clone(&io_error),
                label: target_label.clone(),
            };

            let handler = ClientHandler {
                disconnect_reason: Arc::clone(&disconnect_reason),
            };
            let mut h = with_timeout(
                CONNECT_TIMEOUT,
                async {
                    client::connect_stream(make_russh_config(), tracked, handler)
                        .await
                        .with_context(|| {
                            format!("SSH handshake failed with {}:{}", cfg.host, target_port)
                        })
                },
                || {
                    format!(
                        "SSH handshake timed out after {}s ({}:{})",
                        CONNECT_TIMEOUT.as_secs(),
                        cfg.host,
                        target_port
                    )
                },
            )
            .await?;

            with_timeout(
                CONNECT_TIMEOUT,
                authenticate_handle(&mut h, &cfg.username, &cfg.auth, &target_label),
                || {
                    format!(
                        "{}: SSH authentication timed out after {}s",
                        target_label,
                        CONNECT_TIMEOUT.as_secs()
                    )
                },
            )
            .await?;
            h
        } else {
            for (idx, hop) in cfg.jump_hosts.iter().enumerate() {
                let hop_port = if hop.port == 0 { 22 } else { hop.port };
                let hop_label = format!("Jump #{} ({}@{}:{})", idx + 1, hop.username, hop.host, hop_port);
                let hop_disconnect_reason = Arc::new(Mutex::new(None::<String>));
                let hop_io_error = Arc::new(Mutex::new(None::<String>));
                let hop_handler = ClientHandler {
                    disconnect_reason: Arc::clone(&hop_disconnect_reason),
                };

                let connect_hop_res: Result<Handle<ClientHandler>> = async {
                    let mut h = if idx == 0 {
                        let tcp = with_timeout(
                            CONNECT_TIMEOUT,
                            async {
                                tokio::net::TcpStream::connect((hop.host.as_str(), hop_port))
                                    .await
                                    .with_context(|| {
                                        format!("{}: Failed to connect to {}:{}", hop_label, hop.host, hop_port)
                                    })
                            },
                            || {
                                format!(
                                    "{}: Connection timed out after {}s ({}:{})",
                                    hop_label,
                                    CONNECT_TIMEOUT.as_secs(),
                                    hop.host,
                                    hop_port
                                )
                            },
                        )
                        .await?;
                        let _ = tcp.set_nodelay(true);
                        let tracked = TrackedStream {
                            inner: tcp,
                            io_error: Arc::clone(&hop_io_error),
                            label: hop_label.clone(),
                        };
                        with_timeout(
                            CONNECT_TIMEOUT,
                            async {
                                client::connect_stream(make_russh_config(), tracked, hop_handler)
                                    .await
                                    .with_context(|| format!("{}: SSH handshake failed", hop_label))
                            },
                            || {
                                format!(
                                    "{}: SSH handshake timed out after {}s",
                                    hop_label,
                                    CONNECT_TIMEOUT.as_secs()
                                )
                            },
                        )
                        .await?
                    } else {
                        let prev = jump_handles
                            .last()
                            .ok_or_else(|| anyhow!("{}: missing previous jump session", hop_label))?;
                        let channel = with_timeout(
                            CONNECT_TIMEOUT,
                            async {
                                prev.channel_open_direct_tcpip(
                                    &hop.host,
                                    u32::from(hop_port),
                                    "127.0.0.1",
                                    0,
                                )
                                .await
                                .with_context(|| {
                                    format!(
                                        "{}: Failed to open direct-tcpip forward to {}:{}",
                                        hop_label, hop.host, hop_port
                                    )
                                })
                            },
                            || {
                                format!(
                                    "{}: ProxyJump forwarding timed out after {}s ({}:{})",
                                    hop_label,
                                    CONNECT_TIMEOUT.as_secs(),
                                    hop.host,
                                    hop_port
                                )
                            },
                        )
                        .await?;
                        let tracked = TrackedStream {
                            inner: channel.into_stream(),
                            io_error: Arc::clone(&hop_io_error),
                            label: hop_label.clone(),
                        };
                        with_timeout(
                            CONNECT_TIMEOUT,
                            async {
                                client::connect_stream(make_russh_config(), tracked, hop_handler)
                                    .await
                                    .with_context(|| format!("{}: SSH handshake failed", hop_label))
                            },
                            || {
                                format!(
                                    "{}: SSH handshake timed out after {}s",
                                    hop_label,
                                    CONNECT_TIMEOUT.as_secs()
                                )
                            },
                        )
                        .await?
                    };

                    with_timeout(
                        CONNECT_TIMEOUT,
                        authenticate_handle(&mut h, &hop.username, &hop.auth, &hop_label),
                        || {
                            format!(
                                "{}: SSH authentication timed out after {}s",
                                hop_label,
                                CONNECT_TIMEOUT.as_secs()
                            )
                        },
                    )
                    .await?;
                    Ok(h)
                }
                .await;

                match connect_hop_res {
                    Ok(h) => {
                        jump_handles.push(Arc::new(h));
                        jump_disconnect_reasons.push((hop_label, hop_disconnect_reason));
                    }
                    Err(err) => {
                        disconnect_handles(&jump_handles).await;
                        return Err(err);
                    }
                }
            }

            let target_res: Result<Handle<ClientHandler>> = async {
                let last_jump = jump_handles
                    .last()
                    .ok_or_else(|| anyhow!("Missing jump handle for ProxyJump"))?;
                let channel = with_timeout(
                    CONNECT_TIMEOUT,
                    async {
                        last_jump
                            .channel_open_direct_tcpip(
                                &cfg.host,
                                u32::from(target_port),
                                "127.0.0.1",
                                0,
                            )
                            .await
                            .with_context(|| {
                                format!(
                                    "{}: Failed to forward via ProxyJump to {}:{}",
                                    target_label, cfg.host, target_port
                                )
                            })
                    },
                    || {
                        format!(
                            "{}: ProxyJump forwarding timed out after {}s ({}:{})",
                            target_label,
                            CONNECT_TIMEOUT.as_secs(),
                            cfg.host,
                            target_port
                        )
                    },
                )
                .await?;

                let tracked = TrackedStream {
                    inner: channel.into_stream(),
                    io_error: Arc::clone(&io_error),
                    label: target_label.clone(),
                };
                let handler = ClientHandler {
                    disconnect_reason: Arc::clone(&disconnect_reason),
                };

                let mut h = with_timeout(
                    CONNECT_TIMEOUT,
                    async {
                        client::connect_stream(make_russh_config(), tracked, handler)
                            .await
                            .with_context(|| {
                                format!(
                                    "{}: SSH handshake failed over ProxyJump",
                                    target_label
                                )
                            })
                    },
                    || {
                        format!(
                            "{}: SSH handshake over ProxyJump timed out after {}s",
                            target_label,
                            CONNECT_TIMEOUT.as_secs()
                        )
                    },
                )
                .await?;

                with_timeout(
                    CONNECT_TIMEOUT,
                    authenticate_handle(&mut h, &cfg.username, &cfg.auth, &target_label),
                    || {
                        format!(
                            "{}: SSH authentication timed out after {}s",
                            target_label,
                            CONNECT_TIMEOUT.as_secs()
                        )
                    },
                )
                .await?;
                Ok(h)
            }
            .await;

            match target_res {
                Ok(h) => h,
                Err(err) => {
                    disconnect_handles(&jump_handles).await;
                    return Err(err);
                }
            }
        };

        let mut channel = match with_timeout(
            CONNECT_TIMEOUT,
            async {
                handle
                    .channel_open_session()
                    .await
                    .context("Failed to open SSH session channel")
            },
            || {
                format!(
                    "{}: Opening SSH session channel timed out after {}s",
                    target_label,
                    CONNECT_TIMEOUT.as_secs()
                )
            },
        )
        .await
        {
            Ok(ch) => ch,
            Err(err) => {
                let _ = handle
                    .disconnect(Disconnect::ByApplication, "Channel open failed", "en")
                    .await;
                disconnect_handles(&jump_handles).await;
                return Err(err);
            }
        };

        if let Err(err) = with_timeout(
            CONNECT_TIMEOUT,
            async {
                channel
                    .request_pty(
                        false,
                        "xterm-256color",
                        cfg.cols.clamp(20, 500),
                        cfg.rows.clamp(5, 200),
                        0,
                        0,
                        &[],
                    )
                    .await
                    .context("Failed to request PTY")
            },
            || {
                format!(
                    "{}: PTY request timed out after {}s",
                    target_label,
                    CONNECT_TIMEOUT.as_secs()
                )
            },
        )
        .await
        {
            let _ = handle
                .disconnect(Disconnect::ByApplication, "PTY request failed", "en")
                .await;
            disconnect_handles(&jump_handles).await;
            return Err(err);
        }

        if let Err(err) = with_timeout(
            CONNECT_TIMEOUT,
            async {
                channel
                    .request_shell(false)
                    .await
                    .context("Failed to start interactive shell")
            },
            || {
                format!(
                    "{}: Shell start timed out after {}s",
                    target_label,
                    CONNECT_TIMEOUT.as_secs()
                )
            },
        )
        .await
        {
            let _ = handle
                .disconnect(Disconnect::ByApplication, "Shell start failed", "en")
                .await;
            disconnect_handles(&jump_handles).await;
            return Err(err);
        }

        let (pty_tx, mut pty_rx) = mpsc::unbounded_channel::<PtyCommand>();

        tokio::spawn(async move {
            let mut exit_status: Option<u32> = None;
            let mut exit_signal: Option<String> = None;
            loop {
                tokio::select! {
                    cmd = pty_rx.recv() => {
                        match cmd {
                            Some(PtyCommand::Write(bytes)) => {
                                if let Err(e) = channel.data(bytes.as_slice()).await {
                                    let _ = event_tx.send(SshEvent::Closed(format!(
                                        "SSH write error: {}",
                                        e
                                    )));
                                    break;
                                }
                            }
                            Some(PtyCommand::Resize { cols, rows }) => {
                                let safe_cols = cols.clamp(20, 500);
                                let safe_rows = rows.clamp(5, 200);
                                let _ = channel.window_change(safe_cols, safe_rows, 0, 0).await;
                            }
                            Some(PtyCommand::Close) | None => {
                                let _ = channel.eof().await;
                                let _ = channel.close().await;
                                break;
                            }
                        }
                    }
                    msg = channel.wait() => {
                        match msg {
                            Some(ChannelMsg::Data { data }) => {
                                let _ = event_tx.send(SshEvent::Data(data.to_vec()));
                            }
                            Some(ChannelMsg::ExtendedData { data, .. }) => {
                                let _ = event_tx.send(SshEvent::Data(data.to_vec()));
                            }
                            Some(ChannelMsg::ExitStatus { exit_status: code }) => {
                                exit_status = Some(code);
                            }
                            Some(ChannelMsg::ExitSignal { signal_name, .. }) => {
                                exit_signal = Some(format!("{:?}", signal_name));
                            }
                            Some(ChannelMsg::Eof) => {
                                // Continue draining remaining messages until Close/None
                            }
                            Some(ChannelMsg::Close) => {
                                tokio::time::sleep(Duration::from_millis(50)).await;
                                let detail = disconnect_reason
                                    .lock()
                                    .ok()
                                    .and_then(|g| g.clone())
                                    .or_else(|| io_error.lock().ok().and_then(|g| g.clone()))
                                    .or_else(|| {
                                        jump_disconnect_reasons.iter().find_map(|(lbl, lock)| {
                                            lock.lock()
                                                .ok()
                                                .and_then(|g| g.clone())
                                                .map(|msg| format!("{}: {}", lbl, msg))
                                        })
                                    })
                                    .or_else(take_last_panic);
                                let reason = match (detail, exit_status, exit_signal) {
                                    (Some(d), _, _) => format!("SSH channel closed ({})", d),
                                    (None, Some(code), _) => format!("SSH shell exited (code {})", code),
                                    (None, None, Some(sig)) => format!("SSH shell killed (signal {})", sig),
                                    (None, None, None) => "SSH channel closed by server (no exit status)".to_string(),
                                };
                                let _ = event_tx.send(SshEvent::Closed(reason));
                                break;
                            }
                            None => {
                                tokio::time::sleep(Duration::from_millis(50)).await;
                                let detail = disconnect_reason
                                    .lock()
                                    .ok()
                                    .and_then(|g| g.clone())
                                    .or_else(|| io_error.lock().ok().and_then(|g| g.clone()))
                                    .or_else(|| {
                                        jump_disconnect_reasons.iter().find_map(|(lbl, lock)| {
                                            lock.lock()
                                                .ok()
                                                .and_then(|g| g.clone())
                                                .map(|msg| format!("{}: {}", lbl, msg))
                                        })
                                    })
                                    .or_else(take_last_panic);
                                let reason = match detail {
                                    Some(d) => format!("SSH transport disconnected ({})", d),
                                    None => "SSH transport dropped (channel stream ended)".to_string(),
                                };
                                let _ = event_tx.send(SshEvent::Closed(reason));
                                break;
                            }
                            _ => {}
                        }
                    }
                }
            }
        });

        Ok(Self {
            handle: Arc::new(handle),
            jump_handles,
            pty_tx,
        })
    }

    pub fn write(&self, data: Vec<u8>) -> Result<()> {
        self.pty_tx
            .send(PtyCommand::Write(data))
            .map_err(|_| anyhow!("SSH PTY channel is closed"))
    }

    pub fn resize(&self, cols: u32, rows: u32) -> Result<()> {
        self.pty_tx
            .send(PtyCommand::Resize { cols, rows })
            .map_err(|_| anyhow!("SSH PTY channel is closed"))
    }

    pub async fn close(&self) {
        let _ = self.pty_tx.send(PtyCommand::Close);
        let _ = self
            .handle
            .disconnect(Disconnect::ByApplication, "User disconnected", "en")
            .await;
        disconnect_handles(&self.jump_handles).await;
    }
}

fn expand_tilde(path: &str) -> PathBuf {
    if let Some(rest) = path.strip_prefix("~/") {
        if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
            return PathBuf::from(home).join(rest);
        }
    }
    PathBuf::from(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_ssh_config_without_jump_hosts_defaults_empty() {
        let legacy_json = r#"{
            "host": "10.0.0.5",
            "port": 22,
            "username": "ubuntu",
            "auth": { "kind": "password", "password": "secret" },
            "cols": 80,
            "rows": 24
        }"#;
        let parsed: SshConfig = serde_json::from_str(legacy_json).expect("deserialize legacy SshConfig");
        assert!(parsed.jump_hosts.is_empty());
        assert_eq!(parsed.host, "10.0.0.5");
    }

    #[test]
    fn multihop_ssh_config_serializes_in_order() {
        let cfg = SshConfig {
            host: "10.10.0.20".to_string(),
            port: 22,
            username: "dev".to_string(),
            auth: SshAuth::Password {
                password: "target-pw".to_string(),
            },
            jump_hosts: vec![
                SshJumpHop {
                    host: "bastion.example.com".to_string(),
                    port: 2222,
                    username: "jump1".to_string(),
                    auth: SshAuth::PrivateKey {
                        key_path: Some("~/.ssh/id_ed25519".to_string()),
                        key_data: None,
                        passphrase: None,
                    },
                },
                SshJumpHop {
                    host: "10.10.0.1".to_string(),
                    port: 22,
                    username: "jump2".to_string(),
                    auth: SshAuth::Password {
                        password: "jump2-pw".to_string(),
                    },
                },
            ],
            cols: 120,
            rows: 34,
        };

        let encoded = serde_json::to_string(&cfg).expect("serialize SshConfig");
        let decoded: SshConfig = serde_json::from_str(&encoded).expect("round-trip SshConfig");
        assert_eq!(decoded.jump_hosts.len(), 2);
        assert_eq!(decoded.jump_hosts[0].host, "bastion.example.com");
        assert_eq!(decoded.jump_hosts[0].port, 2222);
        assert_eq!(decoded.jump_hosts[1].host, "10.10.0.1");
        assert_eq!(decoded.host, "10.10.0.20");
    }

    #[tokio::test]
    async fn with_timeout_errors_when_future_stalls() {
        let err = with_timeout(
            Duration::from_millis(20),
            std::future::pending::<Result<()>>(),
            || "connection stalled".to_string(),
        )
        .await
        .expect_err("expected timeout error");
        assert_eq!(err.to_string(), "connection stalled");
    }

    #[tokio::test]
    async fn with_timeout_returns_ok_when_future_completes() {
        let val = with_timeout(
            Duration::from_millis(200),
            async { Ok(42u32) },
            || "should not time out".to_string(),
        )
        .await
        .expect("expected immediate ok");
        assert_eq!(val, 42);
    }
}
