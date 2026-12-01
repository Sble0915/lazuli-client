use anyhow::{anyhow, Result};
use lazuli_core::{generate_rdp_file, RdpFileOptions};
use std::path::PathBuf;

/// Writes a temporary `.rdp` profile targeting the active SSH tunnel and
/// launches the platform's native RDP client in a separate window (preserving the CLI view).
pub fn launch_external_rdp(opts: &RdpFileOptions) -> Result<PathBuf> {
    let rdp_content = generate_rdp_file(opts);
    let tmp_dir = std::env::temp_dir().join("lazuli-client");
    std::fs::create_dir_all(&tmp_dir)?;

    let filename = format!("lazuli-{}-{}.rdp", opts.username, opts.local_port);
    let rdp_path = tmp_dir.join(filename);
    std::fs::write(&rdp_path, rdp_content)?;

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("mstsc.exe")
            .arg(&rdp_path)
            .spawn()?;
        return Ok(rdp_path);
    }

    #[cfg(target_os = "macos")]
    {
        // Prefer Microsoft Windows App if installed; fall back to default .rdp handler
        let launched = std::process::Command::new("open")
            .args(["-a", "Windows App"])
            .arg(&rdp_path)
            .spawn();
        if launched.is_err() {
            std::process::Command::new("open").arg(&rdp_path).spawn()?;
        }
        return Ok(rdp_path);
    }

    #[cfg(target_os = "linux")]
    {
        // Try FreeRDP first (best dynamic resolution), then Remmina
        let freerdp = std::process::Command::new("xfreerdp")
            .args([
                format!("/v:127.0.0.1:{}", opts.local_port),
                format!("/u:{}", opts.username),
                "/dynamic-resolution".to_string(),
                "+clipboard".to_string(),
                "/sound:sys:pulse".to_string(),
                "/cert:ignore".to_string(),
            ])
            .spawn();
        if freerdp.is_ok() {
            return Ok(rdp_path);
        }
        let remmina = std::process::Command::new("remmina")
            .arg("-c")
            .arg(&rdp_path)
            .spawn();
        if remmina.is_ok() {
            return Ok(rdp_path);
        }
        return Err(anyhow!(
            "No RDP client found (install xfreerdp or remmina). Generated .rdp at {}",
            rdp_path.display()
        ));
    }

    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = rdp_path;
        return Err(anyhow!(
            "External RDP launch is not supported on mobile; Phase 2 embedded IronRDP tab will handle mobile sessions."
        ));
    }
}
