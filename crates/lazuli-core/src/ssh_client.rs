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

pub struct ClientHandler;

#[async_trait]
impl client::Handler for ClientHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        _server_public_key: &PublicKey,
    ) -> Result<bool, Self::Error> {
        Ok(true)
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
            keepalive_interval: Some(Duration::from_secs(20)),
            keepalive_max: 3,
            ..Default::default()
        });

        let mut handle = client::connect(russh_cfg, (cfg.host.as_str(), cfg.port), ClientHandler)
            .await
            .with_context(|| format!("Failed to connect to {}:{}", cfg.host, cfg.port))?;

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
            .request_pty(false, "xterm-256color", cfg.cols, cfg.rows, 0, 0, &[])
            .await
            .context("Failed to request PTY")?;
        channel
            .request_shell(false)
            .await
            .context("Failed to start interactive shell")?;

        let (pty_tx, mut pty_rx) = mpsc::unbounded_channel::<PtyCommand>();

        tokio::spawn(async move {
            loop {
                tokio::select! {
                    cmd = pty_rx.recv() => {
                        match cmd {
                            Some(PtyCommand::Write(bytes)) => {
                                if channel.data(bytes.as_slice()).await.is_err() {
                                    break;
                                }
                            }
                            Some(PtyCommand::Resize { cols, rows }) => {
                                let _ = channel.window_change(cols, rows, 0, 0).await;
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
                            Some(ChannelMsg::Eof) | Some(ChannelMsg::Close) | None => {
                                let _ = event_tx.send(SshEvent::Closed("SSH session closed".to_string()));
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
