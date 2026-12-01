use anyhow::{Context, Result};
use russh::client::Handle;
use std::sync::Arc;
use tokio::io::copy_bidirectional;
use tokio::net::TcpListener;
use tokio::sync::oneshot;

use crate::ssh_client::ClientHandler;

/// Local loopback TCP forwarder (`127.0.0.1:<local_port>` -> remote `127.0.0.1:<remote_port>`).
pub struct LocalTunnel {
    pub local_port: u16,
    pub remote_port: u16,
    shutdown_tx: Option<oneshot::Sender<()>>,
}

impl LocalTunnel {
    pub async fn start(
        handle: Arc<Handle<ClientHandler>>,
        remote_port: u16,
    ) -> Result<Self> {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .context("Failed to bind local ephemeral port for RDP tunnel")?;
        let local_port = listener.local_addr()?.port();
        let (shutdown_tx, mut shutdown_rx) = oneshot::channel::<()>();

        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = &mut shutdown_rx => {
                        break;
                    }
                    accepted = listener.accept() => {
                        let Ok((mut tcp_stream, peer_addr)) = accepted else {
                            break;
                        };
                        let _ = tcp_stream.set_nodelay(true);
                        let handle_clone = Arc::clone(&handle);
                        tokio::spawn(async move {
                            let channel = match handle_clone
                                .channel_open_direct_tcpip(
                                    "127.0.0.1",
                                    u32::from(remote_port),
                                    peer_addr.ip().to_string(),
                                    u32::from(peer_addr.port()),
                                )
                                .await
                            {
                                Ok(ch) => ch,
                                Err(err) => {
                                    eprintln!("[lazuli-tunnel] direct-tcpip open failed: {}", err);
                                    return;
                                }
                            };

                            let mut ssh_stream = channel.into_stream();
                            if let Err(err) = copy_bidirectional(&mut tcp_stream, &mut ssh_stream).await {
                                eprintln!("[lazuli-tunnel] stream closed: {}", err);
                            }
                        });
                    }
                }
            }
        });

        Ok(Self {
            local_port,
            remote_port,
            shutdown_tx: Some(shutdown_tx),
        })
    }

    pub fn stop(&mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
    }
}

impl Drop for LocalTunnel {
    fn drop(&mut self) {
        self.stop();
    }
}
