use anyhow::{anyhow, Result};
use base64::Engine;
use ironrdp_connector::connection_activation::ConnectionActivationState;
use ironrdp_connector::sspi::generator::NetworkRequest;
use ironrdp_connector::{
    BitmapConfig, ClientConnector, Config as ConnectorConfig, ConnectionResult, ConnectorResult,
    Credentials, DesktopSize, ServerName,
};
use ironrdp_core::WriteBuf;
use ironrdp_displaycontrol::client::DisplayControlClient;
use ironrdp_displaycontrol::pdu::MonitorLayoutEntry;
use ironrdp_dvc::DrdynvcClient;
use ironrdp_graphics::image_processing::PixelFormat;
use ironrdp_pdu::gcc;
use ironrdp_pdu::geometry::InclusiveRectangle;
use ironrdp_pdu::input::fast_path::{FastPathInputEvent, KeyboardFlags};
use ironrdp_pdu::input::mouse::PointerFlags;
use ironrdp_pdu::input::MousePdu;
use ironrdp_pdu::rdp::capability_sets::{client_codecs_capabilities, MajorPlatformType, RailSupportLevel};
use ironrdp_pdu::rdp::client_info::{CompressionType, PerformanceFlags, TimezoneInfo};
use ironrdp_session::image::DecodedImage;
use ironrdp_session::{
    fast_path, ActiveStageBuilder, ActiveStageOutput, GracefulDisconnectReason, SessionResult,
};
use ironrdp_tokio::{
    connect_begin, connect_finalize, mark_as_upgraded, single_sequence_step_read, LocalTokioFramed,
    NetworkClient,
};
use serde::{Deserialize, Serialize};
use std::net::SocketAddr;
use std::sync::{Arc, Once};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::mpsc;

use crate::ssh_client::ClientHandler;

static RUSTLS_INIT: Once = Once::new();

fn ensure_rustls_provider() {
    RUSTLS_INIT.call_once(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RdpConnectConfig {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: String,
    pub width: u16,
    pub height: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum RdpFrameEvent {
    DesktopSize {
        width: u16,
        height: u16,
    },
    DirtyRect {
        x: u16,
        y: u16,
        width: u16,
        height: u16,
        rgba_b64: String,
    },
    Closed {
        reason: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum RdpInputCommand {
    MouseMove {
        x: u16,
        y: u16,
    },
    MouseButton {
        x: u16,
        y: u16,
        /// 0 = left, 1 = middle, 2 = right
        button: u8,
        pressed: bool,
    },
    MouseWheel {
        x: u16,
        y: u16,
        delta_x: i16,
        delta_y: i16,
    },
    KeyScancode {
        scancode: u8,
        extended: bool,
        pressed: bool,
    },
    UnicodeText {
        text: String,
    },
    Resize {
        width: u16,
        height: u16,
    },
    RefreshFull,
    Close,
}

struct NoopNetworkClient;

impl NetworkClient for NoopNetworkClient {
    async fn send(&mut self, _network_request: &NetworkRequest) -> ConnectorResult<Vec<u8>> {
        Err(ironrdp_connector::general_err!(
            "CredSSP external network requests are disabled for xrdp TLS sessions"
        ))
    }
}

trait AsyncReadWrite: AsyncRead + AsyncWrite {}
impl<T> AsyncReadWrite for T where T: AsyncRead + AsyncWrite {}
type UpgradedFramed = LocalTokioFramed<Box<dyn AsyncReadWrite + Unpin + Send>>;

enum LoopControl {
    ReconnectWithSize { width: u16, height: u16 },
    Terminated(String),
}

pub struct EmbeddedRdpSession {
    input_tx: mpsc::UnboundedSender<RdpInputCommand>,
}

impl EmbeddedRdpSession {
    pub async fn connect<F>(
        ssh_handle: Arc<russh::client::Handle<ClientHandler>>,
        mut cfg: RdpConnectConfig,
        mut on_event: F,
    ) -> Result<Self>
    where
        F: FnMut(RdpFrameEvent) + Send + 'static,
    {
        ensure_rustls_provider();

        let (adj_w, adj_h) = clamp_and_align_size(cfg.width, cfg.height);
        cfg.width = adj_w;
        cfg.height = adj_h;

        let (input_tx, mut input_rx) = mpsc::unbounded_channel::<RdpInputCommand>();
        let (init_tx, init_rx) = tokio::sync::oneshot::channel::<Result<()>>();

        std::thread::Builder::new()
            .name(format!("lazuli-rdp-{}", cfg.port))
            .spawn(move || {
                let rt = match tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                {
                    Ok(rt) => rt,
                    Err(e) => {
                        let _ = init_tx.send(Err(anyhow!("Failed to create RDP runtime: {}", e)));
                        return;
                    }
                };

                rt.block_on(async move {
                    let first_pair = match establish_rdp_tls(&ssh_handle, &cfg).await {
                        Ok(pair) => {
                            let _ = init_tx.send(Ok(()));
                            pair
                        }
                        Err(e) => {
                            let _ = init_tx.send(Err(anyhow!("RDP connection failed: {}", e)));
                            return;
                        }
                    };

                    let mut current_conn = Some(first_pair);

                    loop {
                        let (conn_res, framed) = match current_conn.take() {
                            Some(pair) => pair,
                            None => match establish_rdp_tls(&ssh_handle, &cfg).await {
                                Ok(pair) => pair,
                                Err(e) => {
                                    on_event(RdpFrameEvent::Closed {
                                        reason: format!("RDP reconnect failed: {}", e),
                                    });
                                    break;
                                }
                            },
                        };

                        on_event(RdpFrameEvent::DesktopSize {
                            width: conn_res.desktop_size.width,
                            height: conn_res.desktop_size.height,
                        });

                        match drive_active_session(framed, conn_res, &mut input_rx, &mut on_event).await {
                            Ok(LoopControl::ReconnectWithSize { width, height }) => {
                                cfg.width = width;
                                cfg.height = height;
                                continue;
                            }
                            Ok(LoopControl::Terminated(reason)) => {
                                on_event(RdpFrameEvent::Closed { reason });
                                break;
                            }
                            Err(e) => {
                                on_event(RdpFrameEvent::Closed {
                                    reason: format!("RDP session ended: {}", e),
                                });
                                break;
                            }
                        }
                    }
                });
            })
            .map_err(|e| anyhow!("Failed to spawn RDP worker thread: {}", e))?;

        init_rx
            .await
            .map_err(|_| anyhow!("RDP worker thread terminated during handshake"))??;

        Ok(Self { input_tx })
    }

    pub fn send_input(&self, cmd: RdpInputCommand) -> Result<()> {
        self.input_tx
            .send(cmd)
            .map_err(|_| anyhow!("Embedded RDP session is closed"))
    }

    pub fn close(&self) {
        let _ = self.input_tx.send(RdpInputCommand::Close);
    }
}

pub fn clamp_and_align_size(width: u16, height: u16) -> (u16, u16) {
    let w = u32::from(width.clamp(320, 4096));
    let h = u32::from(height.clamp(240, 4096));
    let (adj_w, adj_h) = MonitorLayoutEntry::adjust_display_size(w, h);
    let final_w = u16::try_from(adj_w).unwrap_or(1280) & !1;
    let final_h = u16::try_from(adj_h).unwrap_or(720) & !1;
    (final_w.max(320), final_h.max(240))
}

fn build_connector_config(cfg: &RdpConnectConfig) -> Result<ConnectorConfig> {
    let codecs = client_codecs_capabilities(&[]).map_err(|e| anyhow!(e))?;
    let bitmap = BitmapConfig {
        color_depth: 32,
        lossy_compression: true,
        codecs,
    };

    Ok(ConnectorConfig {
        desktop_size: DesktopSize {
            width: cfg.width,
            height: cfg.height,
        },
        monitor_layout: None,
        desktop_scale_factor: 0,
        desktop_physical_size: None,
        desktop_orientation: None,
        device_scale_factor: None,
        monitor_extended_layout: None,
        relative_mouse_input: false,
        enable_tls: true,
        enable_credssp: false,
        enable_standard_rdp_security: false,
        credentials: Credentials::UsernamePassword {
            username: cfg.username.clone(),
            password: cfg.password.clone(),
        },
        domain: None,
        client_build: 0,
        client_name: "LazuliClient".to_string(),
        keyboard_type: gcc::KeyboardType::IBM_ENHANCED,
        keyboard_subtype: 0,
        keyboard_functional_keys_count: 12,
        keyboard_layout: 0x0412, // Korean / US-compatible enhanced layout
        connection_type: gcc::ConnectionType::Lan,
        ime_file_name: String::new(),
        bitmap: Some(bitmap),
        dig_product_id: String::new(),
        client_dir: String::new(),
        alternate_shell: String::new(),
        work_dir: String::new(),
        remote_application_mode: false,
        rail_support_level: RailSupportLevel::empty(),
        platform: MajorPlatformType::UNSPECIFIED,
        hardware_id: None,
        request_data: None,
        autologon: !cfg.password.is_empty(),
        enable_audio_playback: false,
        enable_audio_capture: false,
        performance_flags: PerformanceFlags::default(),
        license_cache: None,
        timezone_info: TimezoneInfo::default(),
        compression_type: Some(CompressionType::K64),
        enable_server_pointer: true,
        pointer_software_rendering: true,
        multitransport_flags: None,
        support_dyn_vc_gfx_protocol: false,
    })
}

async fn establish_rdp_tls(
    ssh_handle: &Arc<russh::client::Handle<ClientHandler>>,
    cfg: &RdpConnectConfig,
) -> Result<(ConnectionResult, UpgradedFramed)> {
    let channel = ssh_handle
        .channel_open_direct_tcpip(&cfg.host, u32::from(cfg.port), "127.0.0.1", 0)
        .await
        .map_err(|e| anyhow!("SSH RDP 터널({}:{}) 열기 실패: {}", cfg.host, cfg.port, e))?;
    let ssh_stream = channel.into_stream();
    let client_addr: SocketAddr = SocketAddr::from(([127, 0, 0, 1], 0));

    let connector_cfg = build_connector_config(cfg)?;
    let drdynvc = DrdynvcClient::new()
        .with_dynamic_channel(DisplayControlClient::new(|_| Ok(Vec::new())));

    let mut connector = ClientConnector::new(connector_cfg, client_addr).with_static_channel(drdynvc);
    let mut framed = LocalTokioFramed::new(ssh_stream);

    let should_upgrade = connect_begin(&mut framed, &mut connector)
        .await
        .map_err(|e| anyhow!("RDP negotiation failed: {}", e))?;

    let (raw_stream, leftover) = framed.into_inner();
    let (tls_stream, tls_cert) = ironrdp_tls::upgrade(raw_stream, &cfg.host)
        .await
        .map_err(|e| anyhow!("RDP TLS handshake failed: {}", e))?;

    let upgraded = mark_as_upgraded(should_upgrade, &mut connector);
    let erased: Box<dyn AsyncReadWrite + Unpin + Send> = Box::new(tls_stream);
    let mut upgraded_framed = LocalTokioFramed::new_with_leftover(erased, leftover);

    let server_public_key = ironrdp_tls::extract_tls_server_public_key(&tls_cert)
        .ok_or_else(|| anyhow!("Unable to extract xrdp TLS server public key"))?
        .to_vec();

    let outcome = connect_finalize(
        upgraded,
        connector,
        &mut upgraded_framed,
        &mut NoopNetworkClient,
        ServerName::new(&cfg.host),
        server_public_key,
        None,
    )
    .await
    .map_err(|e| anyhow!("RDP finalization failed: {}", e))?;

    let connection_result = outcome
        .into_connected()
        .map_err(|e| anyhow!("RDP redirection unsupported: {}", e))?;

    Ok((connection_result, upgraded_framed))
}

fn union_rect(a: InclusiveRectangle, b: InclusiveRectangle) -> InclusiveRectangle {
    InclusiveRectangle {
        left: a.left.min(b.left),
        top: a.top.min(b.top),
        right: a.right.max(b.right),
        bottom: a.bottom.max(b.bottom),
    }
}

pub fn extract_dirty_rect_b64(image: &DecodedImage, rect: InclusiveRectangle) -> Option<RdpFrameEvent> {
    let img_w = image.width();
    let img_h = image.height();
    if img_w == 0 || img_h == 0 {
        return None;
    }

    let left = rect.left.min(img_w.saturating_sub(1));
    let top = rect.top.min(img_h.saturating_sub(1));
    let right = rect.right.min(img_w.saturating_sub(1));
    let bottom = rect.bottom.min(img_h.saturating_sub(1));

    if right < left || bottom < top {
        return None;
    }

    let w = (right - left + 1) as usize;
    let h = (bottom - top + 1) as usize;
    let stride = (img_w as usize) * 4;
    let src = image.data();

    let mut rgba = Vec::with_capacity(w * h * 4);
    for row in 0..h {
        let start = (top as usize + row) * stride + (left as usize) * 4;
        let end = start + w * 4;
        if end > src.len() {
            return None;
        }
        let slice = &src[start..end];
        let offset = rgba.len();
        rgba.extend_from_slice(slice);
        // Ensure alpha channel is 255 for opaque HTML5 Canvas ImageData rendering
        for px in rgba[offset..].chunks_exact_mut(4) {
            px[3] = 255;
        }
    }

    let b64 = base64::engine::general_purpose::STANDARD.encode(&rgba);
    Some(RdpFrameEvent::DirtyRect {
        x: left,
        y: top,
        width: w as u16,
        height: h as u16,
        rgba_b64: b64,
    })
}

fn translate_input_command(cmd: RdpInputCommand, max_w: u16, max_h: u16) -> Vec<FastPathInputEvent> {
    let clamp_x = |x: u16| x.min(max_w.saturating_sub(1));
    let clamp_y = |y: u16| y.min(max_h.saturating_sub(1));

    match cmd {
        RdpInputCommand::MouseMove { x, y } => vec![FastPathInputEvent::MouseEvent(MousePdu {
            flags: PointerFlags::MOVE,
            number_of_wheel_rotation_units: 0,
            x_position: clamp_x(x),
            y_position: clamp_y(y),
        })],
        RdpInputCommand::MouseButton {
            x,
            y,
            button,
            pressed,
        } => {
            let mut flags = match button {
                1 => PointerFlags::MIDDLE_BUTTON_OR_WHEEL,
                2 => PointerFlags::RIGHT_BUTTON,
                _ => PointerFlags::LEFT_BUTTON,
            };
            if pressed {
                flags |= PointerFlags::DOWN;
            }
            vec![FastPathInputEvent::MouseEvent(MousePdu {
                flags,
                number_of_wheel_rotation_units: 0,
                x_position: clamp_x(x),
                y_position: clamp_y(y),
            })]
        }
        RdpInputCommand::MouseWheel {
            x,
            y,
            delta_x,
            delta_y,
        } => {
            let mut events = Vec::new();
            if delta_y != 0 {
                let mut flags = PointerFlags::VERTICAL_WHEEL;
                if delta_y < 0 {
                    flags |= PointerFlags::WHEEL_NEGATIVE;
                }
                events.push(FastPathInputEvent::MouseEvent(MousePdu {
                    flags,
                    number_of_wheel_rotation_units: delta_y,
                    x_position: clamp_x(x),
                    y_position: clamp_y(y),
                }));
            }
            if delta_x != 0 {
                let mut flags = PointerFlags::HORIZONTAL_WHEEL;
                if delta_x < 0 {
                    flags |= PointerFlags::WHEEL_NEGATIVE;
                }
                events.push(FastPathInputEvent::MouseEvent(MousePdu {
                    flags,
                    number_of_wheel_rotation_units: delta_x,
                    x_position: clamp_x(x),
                    y_position: clamp_y(y),
                }));
            }
            events
        }
        RdpInputCommand::KeyScancode {
            scancode,
            extended,
            pressed,
        } => {
            let mut flags = KeyboardFlags::empty();
            if !pressed {
                flags |= KeyboardFlags::RELEASE;
            }
            if extended {
                flags |= KeyboardFlags::EXTENDED;
            }
            vec![FastPathInputEvent::KeyboardEvent(flags, scancode)]
        }
        RdpInputCommand::UnicodeText { text } => {
            let mut events = Vec::new();
            for unit in text.encode_utf16() {
                events.push(FastPathInputEvent::UnicodeKeyboardEvent(
                    KeyboardFlags::empty(),
                    unit,
                ));
                events.push(FastPathInputEvent::UnicodeKeyboardEvent(
                    KeyboardFlags::RELEASE,
                    unit,
                ));
            }
            events
        }
        RdpInputCommand::Resize { .. }
        | RdpInputCommand::RefreshFull
        | RdpInputCommand::Close => Vec::new(),
    }
}

async fn drive_active_session<F>(
    framed: UpgradedFramed,
    connection_result: ConnectionResult,
    input_rx: &mut mpsc::UnboundedReceiver<RdpInputCommand>,
    on_event: &mut F,
) -> SessionResult<LoopControl>
where
    F: FnMut(RdpFrameEvent) + Send,
{
    let (stream, leftover) = framed.into_inner();
    let (read_half, write_half) = tokio::io::split(stream);
    let mut reader = LocalTokioFramed::new_with_leftover(read_half, leftover);
    let mut writer = LocalTokioFramed::new(write_half);
    let mut desktop_size = connection_result.desktop_size;
    let mut image = DecodedImage::new(PixelFormat::RgbA32, desktop_size.width, desktop_size.height);
    let activation_factory = connection_result.activation_factory;

    let mut active_stage = ActiveStageBuilder {
        static_channels: connection_result.static_channels,
        user_channel_id: connection_result.user_channel_id,
        io_channel_id: connection_result.io_channel_id,
        message_channel_id: connection_result.message_channel_id,
        share_id: connection_result.share_id,
        compression_type: connection_result.compression_type,
        enable_server_pointer: connection_result.enable_server_pointer,
        pointer_software_rendering: connection_result.pointer_software_rendering,
    }
    .build();

    let reason: GracefulDisconnectReason = 'session: loop {
        let outputs = tokio::select! {
            frame = reader.read_pdu() => {
                let (action, payload) = frame.map_err(|e| ironrdp_session::custom_err!("read PDU", e))?;
                active_stage.process(&mut image, action, &payload, None)?
            }
            maybe_cmd = input_rx.recv() => {
                let Some(cmd) = maybe_cmd else {
                    return Ok(LoopControl::Terminated("Client closed RDP tab".to_string()));
                };
                match cmd {
                    RdpInputCommand::Close => {
                        active_stage.graceful_shutdown()?
                    }
                    RdpInputCommand::RefreshFull => {
                        if image.width() > 0 && image.height() > 0 {
                            let full = InclusiveRectangle {
                                left: 0,
                                top: 0,
                                right: image.width().saturating_sub(1),
                                bottom: image.height().saturating_sub(1),
                            };
                            if let Some(ev) = extract_dirty_rect_b64(&image, full) {
                                on_event(ev);
                            }
                        }
                        Vec::new()
                    }
                    RdpInputCommand::Resize { width, height } => {
                        let (adj_w, adj_h) = clamp_and_align_size(width, height);
                        if adj_w == desktop_size.width && adj_h == desktop_size.height {
                            Vec::new()
                        } else if let Some(res_frame) = active_stage.encode_resize(
                            u32::from(adj_w),
                            u32::from(adj_h),
                            None,
                            None,
                        ) {
                            vec![ActiveStageOutput::ResponseFrame(res_frame?)]
                        } else {
                            return Ok(LoopControl::ReconnectWithSize {
                                width: adj_w,
                                height: adj_h,
                            });
                        }
                    }
                    other => {
                        let events = translate_input_command(other, image.width(), image.height());
                        if events.is_empty() {
                            Vec::new()
                        } else {
                            active_stage.process_fastpath_input(&mut image, &events)?
                        }
                    }
                }
            }
        };

        let mut coalesced_rect: Option<InclusiveRectangle> = None;

        for out in outputs {
            match out {
                ActiveStageOutput::ResponseFrame(frame) => {
                    use ironrdp_tokio::FramedWrite as _;
                    writer
                        .write_all(&frame)
                        .await
                        .map_err(|e| ironrdp_session::custom_err!("write response frame", e))?;
                }
                ActiveStageOutput::GraphicsUpdate(rect) => {
                    coalesced_rect = Some(match coalesced_rect {
                        Some(prev) => union_rect(prev, rect),
                        None => rect,
                    });
                }
                ActiveStageOutput::DeactivateAll => {
                    // Server-initiated Deactivation-Reactivation Sequence (e.g., after dynamic resize!)
                    let mut connection_activation = activation_factory.create();
                    let mut buf = WriteBuf::new();
                    loop {
                        let written =
                            single_sequence_step_read(&mut reader, &mut connection_activation, &mut buf)
                                .await
                                .map_err(|e| {
                                    ironrdp_session::custom_err!("deactivation-reactivation read", e)
                                })?;
                        if written.size().is_some() {
                            use ironrdp_tokio::FramedWrite as _;
                            writer.write_all(buf.filled()).await.map_err(|e| {
                                ironrdp_session::custom_err!("deactivation-reactivation write", e)
                            })?;
                        }
                        if let ConnectionActivationState::Finalized {
                            desktop_size: new_size,
                            share_id,
                            enable_server_pointer,
                            pointer_software_rendering,
                            ..
                        } = connection_activation.connection_activation_state()
                        {
                            desktop_size = new_size;
                            image = DecodedImage::new(
                                PixelFormat::RgbA32,
                                desktop_size.width,
                                desktop_size.height,
                            );
                            active_stage.set_fastpath_processor(
                                fast_path::ProcessorBuilder {
                                    io_channel_id: connection_activation.io_channel_id(),
                                    user_channel_id: connection_activation.user_channel_id(),
                                    share_id,
                                    enable_server_pointer,
                                    pointer_software_rendering,
                                }
                                .build(),
                            );
                            active_stage.set_share_id(share_id);
                            active_stage.set_enable_server_pointer(enable_server_pointer);
                            on_event(RdpFrameEvent::DesktopSize {
                                width: desktop_size.width,
                                height: desktop_size.height,
                            });
                            coalesced_rect = None;
                            break;
                        }
                    }
                }
                ActiveStageOutput::Terminate(r) => {
                    break 'session r;
                }
                _ => {}
            }
        }

        if let Some(rect) = coalesced_rect {
            if let Some(ev) = extract_dirty_rect_b64(&image, rect) {
                on_event(ev);
            }
        }
    };

    Ok(LoopControl::Terminated(reason.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aligns_display_dimensions_into_valid_bounds() {
        let (w, h) = clamp_and_align_size(100, 100);
        assert!(w >= 320 && w % 2 == 0);
        assert!(h >= 240 && h % 2 == 0);

        let (w2, h2) = clamp_and_align_size(1365, 767);
        assert_eq!(w2 % 2, 0);
        assert_eq!(h2 % 2, 0);
    }

    #[test]
    fn translates_unicode_hangul_into_down_and_release_events() {
        let events = translate_input_command(
            RdpInputCommand::UnicodeText {
                text: "한A".to_string(),
            },
            1280,
            720,
        );
        assert_eq!(events.len(), 4);
        assert_eq!(
            events[0],
            FastPathInputEvent::UnicodeKeyboardEvent(KeyboardFlags::empty(), '한' as u16)
        );
        assert_eq!(
            events[1],
            FastPathInputEvent::UnicodeKeyboardEvent(KeyboardFlags::RELEASE, '한' as u16)
        );
    }

    #[test]
    fn extracts_dirty_rect_rgba_with_opaque_alpha() {
        let img = DecodedImage::new(PixelFormat::RgbA32, 16, 16);
        let ev = extract_dirty_rect_b64(
            &img,
            InclusiveRectangle {
                left: 2,
                top: 3,
                right: 5,
                bottom: 4,
            },
        )
        .expect("should extract rect");
        match ev {
            RdpFrameEvent::DirtyRect {
                x,
                y,
                width,
                height,
                rgba_b64,
            } => {
                assert_eq!((x, y, width, height), (2, 3, 4, 2));
                let raw = base64::engine::general_purpose::STANDARD
                    .decode(rgba_b64)
                    .unwrap();
                assert_eq!(raw.len(), 4 * 2 * 4);
                assert!(raw.chunks_exact(4).all(|px| px[3] == 255));
            }
            _ => panic!("unexpected event variant"),
        }
    }
}
