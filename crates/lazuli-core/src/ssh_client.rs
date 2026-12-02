use anyhow::{anyhow, Context, Result};
use async_trait::async_trait;
use russh::client::{self, Handle};
use russh::{ChannelMsg, Disconnect};
use russh_keys::ssh_key::PublicKey;
use russh_keys::key::PrivateKeyWithHashAlg;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::mpsc;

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
pub struct SshConfig {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth: SshAuth,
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

use std::pin::Pin;
use std::task::{Context as TaskContext, Poll};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};

struct TrackedTcpStream {
    inner: tokio::net::TcpStream,
    io_error: Arc<std::sync::Mutex<Option<String>>>,
}

impl TrackedTcpStream {
    fn record_error(&self, msg: String) {
        if let Ok(mut guard) = self.io_error.lock() {
            if guard.is_none() {
                *guard = Some(msg);
            }
        }
    }
}

impl AsyncRead for TrackedTcpStream {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut TaskContext<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        let before = buf.filled().len();
        let res = Pin::new(&mut self.inner).poll_read(cx, buf);
        match &res {
            Poll::Ready(Ok(())) if buf.filled().len() == before => {
                self.record_error("TCP remote EOF (connection closed by peer/network)".to_string());
            }
            Poll::Ready(Err(e)) => {
                self.record_error(format!("TCP read error: {}", e));
            }
            _ => {}
        }
        res
    }
}

impl AsyncWrite for TrackedTcpStream {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut TaskContext<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        let res = Pin::new(&mut self.inner).poll_write(cx, buf);
        if let Poll::Ready(Err(e)) = &res {
            self.record_error(format!("TCP write error: {}", e));
        }
        res
    }

    fn poll_flush(
        mut self: Pin<&mut Self>,
        cx: &mut TaskContext<'_>,
    ) -> Poll<std::io::Result<()>> {
        let res = Pin::new(&mut self.inner).poll_flush(cx);
        if let Poll::Ready(Err(e)) = &res {
            self.record_error(format!("TCP flush error: {}", e));
        }
        res
    }

    fn poll_shutdown(
        mut self: Pin<&mut Self>,
        cx: &mut TaskContext<'_>,
    ) -> Poll<std::io::Result<()>> {
        let res = Pin::new(&mut self.inner).poll_shutdown(cx);
        if let Poll::Ready(Err(e)) = &res {
            self.record_error(format!("TCP shutdown error: {}", e));
        }
        res
    }
}

pub struct ClientHandler {
    disconnect_reason: Arc<std::sync::Mutex<Option<String>>>,
}

#[async_trait]
impl client::Handler for ClientHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        _server_public_key: &PublicKey,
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

pub struct SshSession {
    pub handle: Arc<Handle<ClientHandler>>,
    pty_tx: mpsc::UnboundedSender<PtyCommand>,
}

impl SshSession {
    pub async fn connect(
        cfg: &SshConfig,
        event_tx: mpsc::UnboundedSender<SshEvent>,
    ) -> Result<Self> {
        let russh_cfg = Arc::new(client::Config {
            inactivity_timeout: None,
            keepalive_interval: Some(Duration::from_secs(30)),
            keepalive_max: 10,
            ..Default::default()
        });

        let disconnect_reason = Arc::new(std::sync::Mutex::new(None::<String>));
        let io_error = Arc::new(std::sync::Mutex::new(None::<String>));
        let handler = ClientHandler {
            disconnect_reason: Arc::clone(&disconnect_reason),
        };

        let tcp = tokio::net::TcpStream::connect((cfg.host.as_str(), cfg.port))
            .await
            .with_context(|| format!("Failed to connect to {}:{}", cfg.host, cfg.port))?;
        let _ = tcp.set_nodelay(true);

        let tracked = TrackedTcpStream {
            inner: tcp,
            io_error: Arc::clone(&io_error),
        };

        let mut handle = client::connect_stream(russh_cfg, tracked, handler)
            .await
            .with_context(|| format!("SSH handshake failed with {}:{}", cfg.host, cfg.port))?;

        let authenticated = match &cfg.auth {
            SshAuth::Password { password } => handle
                .authenticate_password(&cfg.username, password)
                .await
                .context("SSH password authentication failed")?,
            SshAuth::PrivateKey {
                key_path,
                key_data,
                passphrase,
            } => {
                let key_pair = if let Some(pem) = key_data.as_deref().filter(|s| !s.trim().is_empty()) {
                    russh_keys::decode_secret_key(pem.trim(), passphrase.as_deref())
                        .context("Failed to decode pasted SSH private key")?
                } else if let Some(path) = key_path.as_deref().filter(|s| !s.trim().is_empty()) {
                    let expanded = expand_tilde(path);
                    russh_keys::load_secret_key(&expanded, passphrase.as_deref())
                        .with_context(|| format!("Failed to load SSH private key: {}", expanded.display()))?
                } else {
                    return Err(anyhow!("No SSH private key path or PEM content provided"));
                };
                let key_with_alg = PrivateKeyWithHashAlg::new(Arc::new(key_pair), None)
                    .map_err(|e| anyhow!("Invalid SSH key hash algorithm: {:?}", e))?;
                handle
                    .authenticate_publickey(&cfg.username, key_with_alg)
                    .await
                    .context("SSH public key authentication failed")?
            }
        };

        if !authenticated {
            return Err(anyhow!("SSH authentication rejected by server"));
        }

        let mut channel = handle
            .channel_open_session()
            .await
            .context("Failed to open SSH session channel")?;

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
            .context("Failed to request PTY")?;
        channel
            .request_shell(false)
            .await
            .context("Failed to start interactive shell")?;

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
                                    .or_else(|| io_error.lock().ok().and_then(|g| g.clone()));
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
                                    .or_else(|| io_error.lock().ok().and_then(|g| g.clone()));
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
