use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RdpFileOptions {
    pub local_port: u16,
    pub username: String,
    pub width: u32,
    pub height: u32,
    pub fullscreen: bool,
    pub title: Option<String>,
}

impl Default for RdpFileOptions {
    fn default() -> Self {
        Self {
            local_port: 3389,
            username: String::new(),
            width: 1440,
            height: 900,
            fullscreen: false,
            title: None,
        }
    }
}

/// Generates a cross-platform `.rdp` profile targeting the local SSH tunnel
/// with dynamic resolution, smart sizing, clipboard, and audio redirection enabled.
pub fn generate_rdp_file(opts: &RdpFileOptions) -> String {
    let screen_mode = if opts.fullscreen { 2 } else { 1 };
    let mut lines = vec![
        format!("full address:s:127.0.0.1:{}", opts.local_port),
        format!("username:s:{}", opts.username),
        format!("screen mode id:i:{}", screen_mode),
        format!("desktopwidth:i:{}", opts.width),
        format!("desktopheight:i:{}", opts.height),
        "session bpp:i:32".to_string(),
        "dynamic resolution:i:1".to_string(),
        "smart sizing:i:1".to_string(),
        "redirectclipboard:i:1".to_string(),
        "audiomode:i:0".to_string(),
        "audiocapturemode:i:0".to_string(),
        "compression:i:1".to_string(),
        "negotiate security layer:i:1".to_string(),
        "authentication level:i:0".to_string(),
        "prompt for credentials:i:0".to_string(),
        "use multimon:i:0".to_string(),
    ];

    if let Some(title) = &opts.title {
        lines.push(format!("winposstr:s:0,1,80,60,{},{}", 80 + opts.width, 60 + opts.height));
        lines.push(format!("remoteapplicationname:s:{}", title));
    }

    lines.join("\r\n") + "\r\n"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_loopback_dynamic_rdp_file() {
        let content = generate_rdp_file(&RdpFileOptions {
            local_port: 41234,
            username: "ubuntu".to_string(),
            width: 1600,
            height: 900,
            fullscreen: false,
            title: None,
        });
        assert!(content.contains("full address:s:127.0.0.1:41234\r\n"));
        assert!(content.contains("username:s:ubuntu\r\n"));
        assert!(content.contains("dynamic resolution:i:1\r\n"));
        assert!(content.contains("smart sizing:i:1\r\n"));
        assert!(content.contains("redirectclipboard:i:1\r\n"));
        assert!(content.contains("audiomode:i:0\r\n"));
    }
}
