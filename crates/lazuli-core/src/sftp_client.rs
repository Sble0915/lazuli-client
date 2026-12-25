use anyhow::{Context, Result};
use russh::client::Handle;
use russh_sftp::client::SftpSession;
use russh_sftp::protocol::OpenFlags;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::ssh_client::ClientHandler;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SftpEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified: Option<u32>,
    pub permissions: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SftpTransferProgress {
    pub transfer_id: String,
    pub direction: String,
    pub filename: String,
    pub transferred: u64,
    pub total: u64,
    pub done: bool,
}

async fn open_sftp(handle: &Arc<Handle<ClientHandler>>) -> Result<SftpSession> {
    let channel = handle
        .channel_open_session()
        .await
        .context("Failed to open SSH channel for SFTP")?;
    channel
        .request_subsystem(true, "sftp")
        .await
        .context("Failed to request SFTP subsystem")?;
    SftpSession::new(channel.into_stream())
        .await
        .context("Failed to initialize SFTP session")
}

pub fn join_remote_path(base: &str, name: &str) -> String {
    if base == "/" {
        format!("/{}", name.trim_start_matches('/'))
    } else {
        format!("{}/{}", base.trim_end_matches('/'), name.trim_start_matches('/'))
    }
}

fn needs_home_expansion(input: &str) -> bool {
    let t = input.trim();
    t.is_empty() || t == "~" || t.starts_with("~/")
}

fn expand_tilde_path(input: &str, home_dir: &str) -> String {
    let t = input.trim();
    let home = if home_dir.is_empty() { "/" } else { home_dir };
    if t.is_empty() || t == "~" {
        return home.to_string();
    }
    if let Some(rest) = t.strip_prefix("~/") {
        let rest = rest.trim_start_matches('/');
        if rest.is_empty() {
            return home.to_string();
        }
        return join_remote_path(home, rest);
    }
    t.to_string()
}

pub async fn sftp_canonicalize(handle: &Arc<Handle<ClientHandler>>, path: &str) -> Result<String> {
    let sftp = open_sftp(handle).await?;
    let trimmed = path.trim();
    let target = if needs_home_expansion(trimmed) {
        let home = sftp
            .canonicalize(".")
            .await
            .context("Failed to resolve remote home directory")?;
        expand_tilde_path(trimmed, &home)
    } else {
        trimmed.to_string()
    };
    let resolved = sftp
        .canonicalize(&target)
        .await
        .unwrap_or_else(|_| target.clone());
    let _ = sftp.close().await;
    Ok(resolved)
}

pub async fn sftp_list_dir(
    handle: &Arc<Handle<ClientHandler>>,
    path: &str,
) -> Result<(String, Vec<SftpEntry>)> {
    let sftp = open_sftp(handle).await?;
    let trimmed = path.trim();
    let target = if needs_home_expansion(trimmed) {
        let home = sftp
            .canonicalize(".")
            .await
            .context("Failed to resolve remote home directory")?;
        expand_tilde_path(trimmed, &home)
    } else {
        trimmed.to_string()
    };
    let resolved = sftp
        .canonicalize(&target)
        .await
        .unwrap_or_else(|_| target.clone());

    let read_dir = sftp
        .read_dir(&resolved)
        .await
        .with_context(|| format!("Failed to list remote directory: {}", resolved))?;

    let mut entries = Vec::new();
    for entry in read_dir {
        let name = entry.file_name();
        if name == "." || name == ".." {
            continue;
        }
        let meta = entry.metadata();
        let is_dir = meta.is_dir();
        entries.push(SftpEntry {
            path: join_remote_path(&resolved, &name),
            name,
            is_dir,
            size: meta.size.unwrap_or(0),
            modified: meta.mtime,
            permissions: meta.permissions,
        });
    }

    // Directories first, then alphabetical
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    let _ = sftp.close().await;
    Ok((resolved, entries))
}

pub async fn sftp_mkdir(handle: &Arc<Handle<ClientHandler>>, path: &str) -> Result<()> {
    let sftp = open_sftp(handle).await?;
    sftp.create_dir(path)
        .await
        .with_context(|| format!("Failed to create remote directory: {}", path))?;
    let _ = sftp.close().await;
    Ok(())
}

pub async fn sftp_delete(
    handle: &Arc<Handle<ClientHandler>>,
    path: &str,
    is_dir: bool,
) -> Result<()> {
    let sftp = open_sftp(handle).await?;
    if is_dir {
        sftp.remove_dir(path)
            .await
            .with_context(|| format!("Failed to remove remote directory: {}", path))?;
    } else {
        sftp.remove_file(path)
            .await
            .with_context(|| format!("Failed to remove remote file: {}", path))?;
    }
    let _ = sftp.close().await;
    Ok(())
}

pub async fn sftp_rename(
    handle: &Arc<Handle<ClientHandler>>,
    old_path: &str,
    new_path: &str,
) -> Result<()> {
    let sftp = open_sftp(handle).await?;
    sftp.rename(old_path, new_path)
        .await
        .with_context(|| format!("Failed to rename {} -> {}", old_path, new_path))?;
    let _ = sftp.close().await;
    Ok(())
}

const PROGRESS_MIN_BYTES: u64 = 256 * 1024;

fn should_emit_progress(transferred: u64, last_emitted: u64, total: u64) -> bool {
    if transferred >= total && total > 0 {
        return true;
    }
    if transferred.saturating_sub(last_emitted) >= PROGRESS_MIN_BYTES {
        return true;
    }
    if total > 0 {
        let prev_pct = (last_emitted.saturating_mul(100)) / total;
        let curr_pct = (transferred.saturating_mul(100)) / total;
        if curr_pct > prev_pct {
            return true;
        }
    }
    false
}

pub async fn sftp_upload<F>(
    handle: &Arc<Handle<ClientHandler>>,
    local_path: &Path,
    remote_path: &str,
    transfer_id: String,
    mut on_progress: F,
) -> Result<()>
where
    F: FnMut(SftpTransferProgress) + Send,
{
    let mut local_file = tokio::fs::File::open(local_path)
        .await
        .with_context(|| format!("Failed to open local file: {}", local_path.display()))?;
    let total = local_file.metadata().await?.len();
    let filename = local_path
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".to_string());

    let sftp = open_sftp(handle).await?;
    let mut remote_file = sftp
        .open_with_flags(
            remote_path,
            OpenFlags::CREATE | OpenFlags::TRUNCATE | OpenFlags::WRITE,
        )
        .await
        .with_context(|| format!("Failed to create remote file: {}", remote_path))?;

    let mut buf = vec![0u8; 64 * 1024];
    let mut transferred: u64 = 0;
    let mut last_emitted: u64 = 0;

    on_progress(SftpTransferProgress {
        transfer_id: transfer_id.clone(),
        direction: "upload".to_string(),
        filename: filename.clone(),
        transferred: 0,
        total,
        done: false,
    });

    loop {
        let n = local_file.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        remote_file.write_all(&buf[..n]).await?;
        transferred += n as u64;
        if should_emit_progress(transferred, last_emitted, total) {
            last_emitted = transferred;
            on_progress(SftpTransferProgress {
                transfer_id: transfer_id.clone(),
                direction: "upload".to_string(),
                filename: filename.clone(),
                transferred,
                total,
                done: false,
            });
        }
    }

    remote_file.flush().await?;
    let _ = sftp.close().await;

    on_progress(SftpTransferProgress {
        transfer_id,
        direction: "upload".to_string(),
        filename,
        transferred,
        total,
        done: true,
    });
    Ok(())
}

pub async fn sftp_upload_bytes<F>(
    handle: &Arc<Handle<ClientHandler>>,
    filename: String,
    remote_path: &str,
    data: &[u8],
    transfer_id: String,
    mut on_progress: F,
) -> Result<()>
where
    F: FnMut(SftpTransferProgress) + Send,
{
    let total = data.len() as u64;
    let sftp = open_sftp(handle).await?;
    let mut remote_file = sftp
        .open_with_flags(
            remote_path,
            OpenFlags::CREATE | OpenFlags::TRUNCATE | OpenFlags::WRITE,
        )
        .await
        .with_context(|| format!("Failed to create remote file: {}", remote_path))?;

    let mut transferred: u64 = 0;
    let mut last_emitted: u64 = 0;

    on_progress(SftpTransferProgress {
        transfer_id: transfer_id.clone(),
        direction: "upload".to_string(),
        filename: filename.clone(),
        transferred: 0,
        total,
        done: false,
    });

    for chunk in data.chunks(64 * 1024) {
        remote_file.write_all(chunk).await?;
        transferred += chunk.len() as u64;
        if should_emit_progress(transferred, last_emitted, total) {
            last_emitted = transferred;
            on_progress(SftpTransferProgress {
                transfer_id: transfer_id.clone(),
                direction: "upload".to_string(),
                filename: filename.clone(),
                transferred,
                total,
                done: false,
            });
        }
    }

    remote_file.flush().await?;
    let _ = sftp.close().await;

    on_progress(SftpTransferProgress {
        transfer_id,
        direction: "upload".to_string(),
        filename,
        transferred,
        total,
        done: true,
    });
    Ok(())
}

pub async fn sftp_download<F>(
    handle: &Arc<Handle<ClientHandler>>,
    remote_path: &str,
    local_path: &Path,
    transfer_id: String,
    mut on_progress: F,
) -> Result<()>
where
    F: FnMut(SftpTransferProgress) + Send,
{
    let sftp = open_sftp(handle).await?;
    let meta = sftp
        .metadata(remote_path)
        .await
        .with_context(|| format!("Failed to stat remote file: {}", remote_path))?;
    let total = meta.size.unwrap_or(0);
    let filename = remote_path
        .rsplit('/')
        .next()
        .unwrap_or("file")
        .to_string();

    let mut remote_file = sftp
        .open_with_flags(remote_path, OpenFlags::READ)
        .await
        .with_context(|| format!("Failed to open remote file: {}", remote_path))?;
    let mut local_file = tokio::fs::File::create(local_path)
        .await
        .with_context(|| format!("Failed to create local file: {}", local_path.display()))?;

    let mut buf = vec![0u8; 64 * 1024];
    let mut transferred: u64 = 0;
    let mut last_emitted: u64 = 0;

    on_progress(SftpTransferProgress {
        transfer_id: transfer_id.clone(),
        direction: "download".to_string(),
        filename: filename.clone(),
        transferred: 0,
        total,
        done: false,
    });

    loop {
        let n = remote_file.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        local_file.write_all(&buf[..n]).await?;
        transferred += n as u64;
        if should_emit_progress(transferred, last_emitted, total) {
            last_emitted = transferred;
            on_progress(SftpTransferProgress {
                transfer_id: transfer_id.clone(),
                direction: "download".to_string(),
                filename: filename.clone(),
                transferred,
                total,
                done: false,
            });
        }
    }

    local_file.flush().await?;
    let _ = sftp.close().await;

    on_progress(SftpTransferProgress {
        transfer_id,
        direction: "download".to_string(),
        filename,
        transferred,
        total,
        done: true,
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn joins_remote_paths_cleanly() {
        assert_eq!(join_remote_path("/", "home"), "/home");
        assert_eq!(join_remote_path("/home/ubuntu/", "test.txt"), "/home/ubuntu/test.txt");
        assert_eq!(join_remote_path("/home/ubuntu", "/sub"), "/home/ubuntu/sub");
    }

    #[test]
    fn detects_paths_needing_home_expansion() {
        assert!(needs_home_expansion(""));
        assert!(needs_home_expansion("   "));
        assert!(needs_home_expansion("~"));
        assert!(needs_home_expansion("~/"));
        assert!(needs_home_expansion("~/docs"));
        assert!(!needs_home_expansion("."));
        assert!(!needs_home_expansion("/"));
        assert!(!needs_home_expansion("/var/log"));
        assert!(!needs_home_expansion("sub"));
        assert!(!needs_home_expansion("~other/dir"));
    }

    #[test]
    fn expands_tilde_paths_against_home() {
        assert_eq!(expand_tilde_path("", "/home/ubuntu"), "/home/ubuntu");
        assert_eq!(expand_tilde_path("~", "/home/ubuntu"), "/home/ubuntu");
        assert_eq!(expand_tilde_path("~/", "/home/ubuntu"), "/home/ubuntu");
        assert_eq!(expand_tilde_path("~///", "/home/ubuntu"), "/home/ubuntu");
        assert_eq!(
            expand_tilde_path("~/projects/lazuli", "/home/ubuntu"),
            "/home/ubuntu/projects/lazuli"
        );
        assert_eq!(expand_tilde_path("~/sub", "/"), "/sub");
        assert_eq!(expand_tilde_path("/var/log", "/home/ubuntu"), "/var/log");
        assert_eq!(expand_tilde_path("~other/dir", "/home/ubuntu"), "~other/dir");
    }

    #[test]
    fn throttles_progress_events_by_bytes_and_percent() {
        let hundred_mb = 100 * 1024 * 1024;
        // Small 64 KiB chunk on a 100 MiB file (< 1% and < 256 KiB) should be throttled
        assert!(!should_emit_progress(64 * 1024, 0, hundred_mb));
        // 256 KiB delta should emit
        assert!(should_emit_progress(256 * 1024, 0, hundred_mb));
        // >= 1% on a smaller file should emit even under 256 KiB
        assert!(should_emit_progress(1024, 0, 50 * 1024));
        // Reaching total should always emit
        assert!(should_emit_progress(1000, 999, 1000));
        // Unknown total (0) still throttles by 256 KiB
        assert!(!should_emit_progress(64 * 1024, 0, 0));
        assert!(should_emit_progress(256 * 1024, 0, 0));
    }
}
