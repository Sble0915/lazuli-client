use anyhow::{anyhow, Context, Result};
use futures_util::StreamExt;
use reqwest::header::ACCEPT;
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Once;
use std::time::Duration;

pub const DEFAULT_RELEASE_REPO: &str = "Sble0915/lazuli-client-releases";
pub const DEFAULT_MANIFEST_URL: &str =
    "https://github.com/Sble0915/lazuli-client-releases/releases/latest/download/latest.json";
pub const DEFAULT_GITHUB_API_LATEST_URL: &str =
    "https://api.github.com/repos/Sble0915/lazuli-client-releases/releases/latest";
pub const DEFAULT_RELEASES_PAGE_URL: &str =
    "https://github.com/Sble0915/lazuli-client-releases/releases/latest";

const ALLOWED_RELEASE_HOSTS: &[&str] = &[
    "github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
    "raw.githubusercontent.com",
];

static RUSTLS_INIT: Once = Once::new();

fn ensure_rustls_provider() {
    RUSTLS_INIT.call_once(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReleaseAssetInfo {
    pub name: String,
    pub url: String,
    #[serde(default)]
    pub sha256: Option<String>,
    #[serde(default)]
    pub size: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReleaseManifest {
    pub version: String,
    #[serde(default)]
    pub tag_name: Option<String>,
    #[serde(default)]
    pub release_name: Option<String>,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub pub_date: Option<String>,
    #[serde(default)]
    pub release_url: Option<String>,
    #[serde(default)]
    pub platforms: HashMap<String, ReleaseAssetInfo>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GithubReleaseAsset {
    pub name: String,
    pub browser_download_url: String,
    #[serde(default)]
    pub size: Option<u64>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GithubReleaseResponse {
    pub tag_name: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub html_url: Option<String>,
    #[serde(default)]
    pub published_at: Option<String>,
    #[serde(default)]
    pub assets: Vec<GithubReleaseAsset>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_name: String,
    pub notes: String,
    pub published_at: Option<String>,
    pub release_url: String,
    pub asset_name: Option<String>,
    pub download_url: Option<String>,
    pub sha256: Option<String>,
    pub asset_size: Option<u64>,
    pub platform_key: String,
    pub can_auto_install: bool,
}

#[cfg(target_os = "windows")]
pub fn is_windows_portable_install() -> bool {
    let Ok(exe_path) = std::env::current_exe() else {
        return false;
    };
    let Some(exe_dir) = exe_path.parent() else {
        return false;
    };
    if exe_dir.join("uninstall.exe").exists() {
        return false;
    }
    let exe_dir_lower = exe_dir.to_string_lossy().to_ascii_lowercase();
    for env_key in ["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"] {
        if let Ok(pf) = std::env::var(env_key) {
            let pf_lower = pf.trim_end_matches(['\\', '/']).to_ascii_lowercase();
            if !pf_lower.is_empty() && exe_dir_lower.starts_with(&pf_lower) {
                return false;
            }
        }
    }
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let default_nsis = PathBuf::from(local_app_data)
            .join("Lazuli Client")
            .to_string_lossy()
            .to_ascii_lowercase();
        if exe_dir_lower.starts_with(&default_nsis) {
            return false;
        }
    }
    true
}

#[cfg(not(target_os = "windows"))]
pub fn is_windows_portable_install() -> bool {
    false
}

pub fn current_platform_key() -> &'static str {
    if cfg!(target_os = "windows") {
        if is_windows_portable_install() {
            "windows-x86_64-portable"
        } else {
            "windows-x86_64"
        }
    } else if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        "macos-aarch64"
    } else if cfg!(all(target_os = "macos", target_arch = "x86_64")) {
        "macos-x86_64"
    } else if cfg!(target_os = "android") {
        "android-arm64"
    } else if cfg!(target_os = "macos") {
        "macos-aarch64"
    } else {
        "linux-x86_64"
    }
}

pub fn can_auto_install_for_platform(platform_key: &str) -> bool {
    platform_key.starts_with("windows-") || platform_key.starts_with("macos-")
}

pub fn normalize_version(raw: &str) -> &str {
    let trimmed = raw.trim();
    trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed)
}

pub fn is_newer_version(current: &str, latest: &str) -> Result<bool> {
    let cur_norm = normalize_version(current);
    let lat_norm = normalize_version(latest);
    let current_v = Version::parse(cur_norm)
        .with_context(|| format!("Invalid current version string: '{}'", current))?;
    let latest_v = Version::parse(lat_norm)
        .with_context(|| format!("Invalid latest version string: '{}'", latest))?;
    Ok(latest_v > current_v)
}

pub fn validate_release_url(raw: &str) -> Result<()> {
    let parsed = reqwest::Url::parse(raw)
        .with_context(|| format!("Invalid release URL: '{}'", raw))?;
    if parsed.scheme() != "https" {
        return Err(anyhow!("Only HTTPS release URLs are allowed"));
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| anyhow!("Release URL is missing host"))?
        .to_ascii_lowercase();
    if !ALLOWED_RELEASE_HOSTS.iter().any(|allowed| *allowed == host) {
        return Err(anyhow!("Untrusted release URL host: {}", host));
    }
    Ok(())
}

fn select_manifest_asset<'a>(
    platforms: &'a HashMap<String, ReleaseAssetInfo>,
    platform_key: &str,
) -> Option<&'a ReleaseAssetInfo> {
    if let Some(asset) = platforms.get(platform_key) {
        return Some(asset);
    }
    if platform_key == "windows-x86_64-portable" {
        return platforms.get("windows-x86_64");
    }
    if platform_key == "macos-x86_64" {
        return platforms.get("macos-aarch64");
    }
    None
}

pub fn info_from_manifest(
    current_version: &str,
    manifest: &ReleaseManifest,
    platform_key: &str,
) -> Result<UpdateInfo> {
    let cur = normalize_version(current_version).to_string();
    let latest = normalize_version(&manifest.version).to_string();
    let has_update = is_newer_version(&cur, &latest)?;
    let asset = select_manifest_asset(&manifest.platforms, platform_key);
    let release_url = manifest
        .release_url
        .clone()
        .filter(|u| !u.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_RELEASES_PAGE_URL.to_string());
    let release_name = manifest
        .release_name
        .clone()
        .filter(|n| !n.trim().is_empty())
        .unwrap_or_else(|| format!("Lazuli Client v{}", latest));

    Ok(UpdateInfo {
        current_version: cur,
        latest_version: latest,
        has_update,
        release_name,
        notes: manifest.notes.clone(),
        published_at: manifest.pub_date.clone(),
        release_url,
        asset_name: asset.map(|a| a.name.clone()),
        download_url: asset.map(|a| a.url.clone()),
        sha256: asset.and_then(|a| a.sha256.clone()),
        asset_size: asset.and_then(|a| a.size),
        platform_key: platform_key.to_string(),
        can_auto_install: can_auto_install_for_platform(platform_key),
    })
}

fn pick_github_asset<'a>(
    assets: &'a [GithubReleaseAsset],
    platform_key: &str,
) -> Option<&'a GithubReleaseAsset> {
    let find_matching = |pred: &dyn Fn(&str) -> bool| {
        assets
            .iter()
            .find(|a| pred(&a.name.to_ascii_lowercase()))
    };

    if platform_key == "windows-x86_64-portable" {
        find_matching(&|n| n == "lazuli-client.exe")
            .or_else(|| find_matching(&|n| n.ends_with(".exe") && !n.ends_with("-setup.exe")))
            .or_else(|| find_matching(&|n| n.ends_with("-setup.exe")))
            .or_else(|| find_matching(&|n| n.ends_with(".msi")))
    } else if platform_key.starts_with("windows-") {
        find_matching(&|n| n.ends_with("-setup.exe"))
            .or_else(|| find_matching(&|n| n.ends_with(".msi")))
            .or_else(|| find_matching(&|n| n.ends_with(".exe")))
    } else if platform_key.starts_with("macos-") {
        find_matching(&|n| n.contains("aarch64") && n.ends_with(".dmg"))
            .or_else(|| find_matching(&|n| n.ends_with(".dmg")))
    } else if platform_key.starts_with("android-") {
        find_matching(&|n| n.ends_with(".apk"))
    } else {
        None
    }
}

pub fn info_from_github_release(
    current_version: &str,
    rel: &GithubReleaseResponse,
    platform_key: &str,
) -> Result<UpdateInfo> {
    let cur = normalize_version(current_version).to_string();
    let latest = normalize_version(&rel.tag_name).to_string();
    let has_update = is_newer_version(&cur, &latest)?;
    let asset = pick_github_asset(&rel.assets, platform_key);
    let release_url = rel
        .html_url
        .clone()
        .filter(|u| !u.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_RELEASES_PAGE_URL.to_string());
    let release_name = rel
        .name
        .clone()
        .filter(|n| !n.trim().is_empty())
        .unwrap_or_else(|| format!("Lazuli Client v{}", latest));

    Ok(UpdateInfo {
        current_version: cur,
        latest_version: latest,
        has_update,
        release_name,
        notes: rel.body.clone().unwrap_or_default(),
        published_at: rel.published_at.clone(),
        release_url,
        asset_name: asset.map(|a| a.name.clone()),
        download_url: asset.map(|a| a.browser_download_url.clone()),
        sha256: None,
        asset_size: asset.and_then(|a| a.size),
        platform_key: platform_key.to_string(),
        can_auto_install: can_auto_install_for_platform(platform_key),
    })
}

pub async fn check_for_update(current_version: &str) -> Result<UpdateInfo> {
    ensure_rustls_provider();
    let platform_key = current_platform_key();

    let client = reqwest::Client::builder()
        .user_agent(format!("lazuli-client/{}", normalize_version(current_version)))
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(15))
        .build()
        .context("Failed to initialize HTTP client for update check")?;

    // 1. Prefer structured latest.json manifest (includes SHA-256 checksums)
    if let Ok(resp) = client.get(DEFAULT_MANIFEST_URL).send().await {
        if resp.status().is_success() {
            if let Ok(manifest) = resp.json::<ReleaseManifest>().await {
                return info_from_manifest(current_version, &manifest, platform_key);
            }
        }
    }

    // 2. Fallback to GitHub Releases API latest endpoint
    let api_resp = client
        .get(DEFAULT_GITHUB_API_LATEST_URL)
        .header(ACCEPT, "application/vnd.github+json")
        .send()
        .await
        .with_context(|| {
            format!(
                "Failed to reach release server ({})",
                DEFAULT_RELEASE_REPO
            )
        })?;

    if api_resp.status() == reqwest::StatusCode::NOT_FOUND {
        let cur = normalize_version(current_version).to_string();
        return Ok(UpdateInfo {
            current_version: cur.clone(),
            latest_version: cur,
            has_update: false,
            release_name: "릴리즈 준비 중".to_string(),
            notes: String::new(),
            published_at: None,
            release_url: DEFAULT_RELEASES_PAGE_URL.to_string(),
            asset_name: None,
            download_url: None,
            sha256: None,
            asset_size: None,
            platform_key: platform_key.to_string(),
            can_auto_install: can_auto_install_for_platform(platform_key),
        });
    }

    if !api_resp.status().is_success() {
        return Err(anyhow!(
            "Update check failed with HTTP {}",
            api_resp.status()
        ));
    }

    let release: GithubReleaseResponse = api_resp
        .json()
        .await
        .context("Failed to parse GitHub release metadata")?;
    info_from_github_release(current_version, &release, platform_key)
}

pub async fn download_update_file<F>(
    url: &str,
    dest_path: &Path,
    expected_sha256: Option<&str>,
    mut on_progress: F,
) -> Result<PathBuf>
where
    F: FnMut(u64, Option<u64>),
{
    validate_release_url(url)?;
    ensure_rustls_provider();

    if let Some(parent) = dest_path.parent() {
        std::fs::create_dir_all(parent).with_context(|| {
            format!(
                "Failed to create update directory: {}",
                parent.display()
            )
        })?;
    }

    let client = reqwest::Client::builder()
        .user_agent("lazuli-client-updater")
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(300))
        .build()
        .context("Failed to initialize HTTP client for update download")?;

    let resp = client
        .get(url)
        .send()
        .await
        .with_context(|| format!("Failed to start update download from {}", url))?
        .error_for_status()
        .context("Release server returned an error while downloading update")?;

    let total = resp.content_length();
    let mut part_name = dest_path.as_os_str().to_os_string();
    part_name.push(".part");
    let part_path = PathBuf::from(part_name);

    let mut file = std::fs::File::create(&part_path)
        .with_context(|| format!("Failed to create temp file: {}", part_path.display()))?;
    let mut hasher = Sha256::new();
    let mut downloaded: u64 = 0;

    let mut stream = resp.bytes_stream();
    while let Some(chunk_res) = stream.next().await {
        let chunk = match chunk_res {
            Ok(c) => c,
            Err(e) => {
                drop(file);
                let _ = std::fs::remove_file(&part_path);
                return Err(e).context("Network error while downloading update");
            }
        };
        if let Err(e) = file.write_all(&chunk) {
            drop(file);
            let _ = std::fs::remove_file(&part_path);
            return Err(e).context("Disk error while saving update file");
        }
        hasher.update(&chunk);
        downloaded = downloaded.saturating_add(chunk.len() as u64);
        on_progress(downloaded, total);
    }

    if let Err(e) = file.flush() {
        drop(file);
        let _ = std::fs::remove_file(&part_path);
        return Err(e).context("Failed to flush update file to disk");
    }
    drop(file);

    if let Some(expected) = expected_sha256
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let digest = hasher.finalize();
        let actual_hex = digest
            .iter()
            .map(|b| format!("{:02x}", b))
            .collect::<String>();
        let expected_hex = expected.to_ascii_lowercase();
        if actual_hex != expected_hex {
            let _ = std::fs::remove_file(&part_path);
            return Err(anyhow!(
                "SHA-256 verification failed (expected {}, got {})",
                expected_hex,
                actual_hex
            ));
        }
    }

    if dest_path.exists() {
        let _ = std::fs::remove_file(dest_path);
    }
    std::fs::rename(&part_path, dest_path).with_context(|| {
        format!(
            "Failed to finalize downloaded update file at {}",
            dest_path.display()
        )
    })?;

    Ok(dest_path.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_comparison_handles_v_prefix_and_ordering() {
        assert!(is_newer_version("0.2.0", "v0.3.0").unwrap());
        assert!(is_newer_version("v0.3.0", "0.3.1").unwrap());
        assert!(!is_newer_version("0.3.0", "v0.3.0").unwrap());
        assert!(!is_newer_version("0.4.0", "0.3.9").unwrap());
        assert!(!is_newer_version("0.3.0", "0.3.0-beta.1").unwrap());
        assert!(is_newer_version("0.3.0-beta.1", "0.3.0").unwrap());
    }

    #[test]
    fn manifest_parsing_selects_platform_asset() {
        let json = r#"{
            "version": "0.4.0",
            "tag_name": "v0.4.0",
            "release_name": "Lazuli Client v0.4.0",
            "notes": "Bug fixes and improvements",
            "pub_date": "2026-12-20T00:00:00Z",
            "release_url": "https://github.com/Sble0915/lazuli-client-releases/releases/tag/v0.4.0",
            "platforms": {
                "windows-x86_64": {
                    "name": "Lazuli.Client_0.4.0_x64-setup.exe",
                    "url": "https://github.com/Sble0915/lazuli-client-releases/releases/download/v0.4.0/Lazuli.Client_0.4.0_x64-setup.exe",
                    "sha256": "abc123",
                    "size": 5200000
                },
                "macos-aarch64": {
                    "name": "Lazuli.Client_0.4.0_aarch64.dmg",
                    "url": "https://github.com/Sble0915/lazuli-client-releases/releases/download/v0.4.0/Lazuli.Client_0.4.0_aarch64.dmg",
                    "size": 7900000
                }
            }
        }"#;

        let manifest: ReleaseManifest = serde_json::from_str(json).expect("parse manifest");
        let win = info_from_manifest("0.3.0", &manifest, "windows-x86_64").unwrap();
        assert!(win.has_update);
        assert!(win.can_auto_install);
        assert_eq!(win.asset_name.as_deref(), Some("Lazuli.Client_0.4.0_x64-setup.exe"));
        assert_eq!(win.sha256.as_deref(), Some("abc123"));

        let mac_intel = info_from_manifest("0.3.0", &manifest, "macos-x86_64").unwrap();
        assert_eq!(mac_intel.asset_name.as_deref(), Some("Lazuli.Client_0.4.0_aarch64.dmg"));
    }

    #[test]
    fn github_api_fallback_picks_windows_setup_and_android_apk() {
        let rel = GithubReleaseResponse {
            tag_name: "v0.5.0".to_string(),
            name: Some("Lazuli Client v0.5.0".to_string()),
            body: Some("Release body".to_string()),
            html_url: Some("https://github.com/Sble0915/lazuli-client-releases/releases/tag/v0.5.0".to_string()),
            published_at: Some("2026-12-21T00:00:00Z".to_string()),
            assets: vec![
                GithubReleaseAsset {
                    name: "lazuli-client.exe".to_string(),
                    browser_download_url: "https://github.com/Sble0915/lazuli-client-releases/releases/download/v0.5.0/lazuli-client.exe".to_string(),
                    size: Some(22000000),
                },
                GithubReleaseAsset {
                    name: "Lazuli.Client_0.5.0_x64-setup.exe".to_string(),
                    browser_download_url: "https://github.com/Sble0915/lazuli-client-releases/releases/download/v0.5.0/Lazuli.Client_0.5.0_x64-setup.exe".to_string(),
                    size: Some(5300000),
                },
                GithubReleaseAsset {
                    name: "lazuli-client-android-arm64.apk".to_string(),
                    browser_download_url: "https://github.com/Sble0915/lazuli-client-releases/releases/download/v0.5.0/lazuli-client-android-arm64.apk".to_string(),
                    size: Some(28000000),
                },
            ],
        };

        let win = info_from_github_release("0.3.0", &rel, "windows-x86_64").unwrap();
        assert_eq!(win.asset_name.as_deref(), Some("Lazuli.Client_0.5.0_x64-setup.exe"));
        assert!(win.has_update);

        let android = info_from_github_release("0.3.0", &rel, "android-arm64").unwrap();
        assert_eq!(android.asset_name.as_deref(), Some("lazuli-client-android-arm64.apk"));
        assert!(!android.can_auto_install);
    }

    #[test]
    fn rejects_untrusted_download_urls() {
        assert!(validate_release_url("https://github.com/Sble0915/lazuli-client-releases/releases/latest").is_ok());
        assert!(validate_release_url("https://objects.githubusercontent.com/some/file.exe").is_ok());
        assert!(validate_release_url("https://release-assets.githubusercontent.com/some/file.dmg").is_ok());
        assert!(validate_release_url("http://github.com/Sble0915/lazuli-client-releases/releases/latest").is_err());
        assert!(validate_release_url("https://evil.example.com/payload.exe").is_err());
    }

    #[test]
    fn portable_windows_selects_portable_asset_with_fallback() {
        let with_portable = r#"{
            "version": "0.4.0",
            "platforms": {
                "windows-x86_64": {
                    "name": "Lazuli.Client_0.4.0_x64-setup.exe",
                    "url": "https://github.com/Sble0915/lazuli-client-releases/releases/download/v0.4.0/Lazuli.Client_0.4.0_x64-setup.exe",
                    "sha256": "setup-hash"
                },
                "windows-x86_64-portable": {
                    "name": "lazuli-client.exe",
                    "url": "https://github.com/Sble0915/lazuli-client-releases/releases/download/v0.4.0/lazuli-client.exe",
                    "sha256": "portable-hash"
                }
            }
        }"#;
        let m1: ReleaseManifest = serde_json::from_str(with_portable).unwrap();
        let p1 = info_from_manifest("0.3.1", &m1, "windows-x86_64-portable").unwrap();
        assert_eq!(p1.asset_name.as_deref(), Some("lazuli-client.exe"));
        assert_eq!(p1.sha256.as_deref(), Some("portable-hash"));
        assert!(can_auto_install_for_platform("windows-x86_64-portable"));

        let without_portable = r#"{
            "version": "0.4.0",
            "platforms": {
                "windows-x86_64": {
                    "name": "Lazuli.Client_0.4.0_x64-setup.exe",
                    "url": "https://github.com/Sble0915/lazuli-client-releases/releases/download/v0.4.0/Lazuli.Client_0.4.0_x64-setup.exe"
                }
            }
        }"#;
        let m2: ReleaseManifest = serde_json::from_str(without_portable).unwrap();
        let p2 = info_from_manifest("0.3.1", &m2, "windows-x86_64-portable").unwrap();
        assert_eq!(p2.asset_name.as_deref(), Some("Lazuli.Client_0.4.0_x64-setup.exe"));

        let rel = GithubReleaseResponse {
            tag_name: "v0.5.0".to_string(),
            name: None,
            body: None,
            html_url: None,
            published_at: None,
            assets: vec![
                GithubReleaseAsset {
                    name: "Lazuli.Client_0.5.0_x64-setup.exe".to_string(),
                    browser_download_url: "https://github.com/Sble0915/lazuli-client-releases/releases/download/v0.5.0/Lazuli.Client_0.5.0_x64-setup.exe".to_string(),
                    size: None,
                },
                GithubReleaseAsset {
                    name: "lazuli-client.exe".to_string(),
                    browser_download_url: "https://github.com/Sble0915/lazuli-client-releases/releases/download/v0.5.0/lazuli-client.exe".to_string(),
                    size: None,
                },
            ],
        };
        let win_inst = info_from_github_release("0.3.1", &rel, "windows-x86_64").unwrap();
        assert_eq!(win_inst.asset_name.as_deref(), Some("Lazuli.Client_0.5.0_x64-setup.exe"));
        let win_port = info_from_github_release("0.3.1", &rel, "windows-x86_64-portable").unwrap();
        assert_eq!(win_port.asset_name.as_deref(), Some("lazuli-client.exe"));
    }
}
