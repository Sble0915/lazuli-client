import React, { useCallback, useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import {
  Keyboard,
  RefreshCw,
  Maximize2,
  MousePointerClick,
  ZoomIn,
  ZoomOut,
  ExternalLink,
  PowerOff,
  Lock,
} from "lucide-react";
import { codeToScancode } from "../utils/scancodes";
import type { RdpFrameEvent, RdpInputCommand } from "../types/protocol";

interface RdpCanvasViewProps {
  sessionId: string;
  hasCachedPassword: boolean;
  connectTrigger: number;
  visible: boolean;
  isMobile: boolean;
  onLaunchExternal?: () => void;
  onRdpClosed?: (reason: string) => void;
}

export const RdpCanvasView: React.FC<RdpCanvasViewProps> = ({
  sessionId,
  hasCachedPassword,
  connectTrigger,
  visible,
  isMobile,
  onLaunchExternal,
  onRdpClosed,
}) => {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hiddenInputRef = useRef<HTMLTextAreaElement | null>(null);

  const [rdpId, setRdpId] = useState<string | null>(null);
  const rdpIdRef = useRef<string | null>(null);
  rdpIdRef.current = rdpId;

  const [status, setStatus] = useState<"idle" | "prompt_pw" | "connecting" | "connected" | "closed">("idle");
  const [statusMessage, setStatusMessage] = useState<string>("");
  const [passwordInput, setPasswordInput] = useState<string>("");
  const [desktopSize, setDesktopSize] = useState<{ width: number; height: number }>({
    width: 1280,
    height: 720,
  });
  const desktopSizeRef = useRef<{ width: number; height: number }>({
    width: 1280,
    height: 720,
  });
  desktopSizeRef.current = desktopSize;

  // Mobile & modifier controls
  const [zoom, setZoom] = useState<number>(1);
  const [rightClickMode, setRightClickMode] = useState<boolean>(false);
  const [showKeyStrip, setShowKeyStrip] = useState<boolean>(isMobile);
  const suppressAutoResizeUntilRef = useRef<number>(0);
  const [ctrlHeld, setCtrlHeld] = useState<boolean>(false);
  const [altHeld, setAltHeld] = useState<boolean>(false);
  const composingRef = useRef<boolean>(false);
  const longPressTimerRef = useRef<number | null>(null);
  const touchStartRef = useRef<{ x: number; y: number; clientX: number; clientY: number } | null>(null);
  const pinchDistRef = useRef<number | null>(null);
  const twoFingerScrollRef = useRef<{ y: number } | null>(null);

  const sendInput = useCallback((cmd: RdpInputCommand) => {
    const id = rdpIdRef.current;
    if (!id) return;
    invoke("rdp_embedded_input", { rdpId: id, cmd }).catch(() => {});
  }, []);

  const releaseStickyModifiers = useCallback(() => {
    if (ctrlHeld) {
      sendInput({ type: "key_scancode", scancode: 0x1d, extended: false, pressed: false });
      setCtrlHeld(false);
    }
    if (altHeld) {
      sendInput({ type: "key_scancode", scancode: 0x38, extended: false, pressed: false });
      setAltHeld(false);
    }
  }, [ctrlHeld, altHeld, sendInput]);

  const measureTargetResolution = useCallback(() => {
    const el = viewportRef.current;
    if (!el || el.clientWidth < 200 || el.clientHeight < 200) {
      return { width: 1280, height: 720 };
    }
    // On mobile phones, keep a comfortable desktop density (~1024..1280 wide) so XFCE icons/text stay readable
    const dpr = window.devicePixelRatio || 1;
    let w = Math.round(el.clientWidth * (isMobile ? Math.min(dpr, 1.35) : 1));
    let h = Math.round(el.clientHeight * (isMobile ? Math.min(dpr, 1.35) : 1));
    w = Math.max(640, Math.min(2560, w - (w % 2)));
    h = Math.max(480, Math.min(1600, h - (h % 2)));
    return { width: w, height: h };
  }, [isMobile]);

  const startConnection = useCallback(
    async (explicitPassword?: string) => {
      setStatus("connecting");
      setStatusMessage("IronRDP 내장 세션 연결 중...");

      const target = measureTargetResolution();
      const canvasInit = canvasRef.current;
      if (canvasInit && (canvasInit.width !== target.width || canvasInit.height !== target.height)) {
        canvasInit.width = target.width;
        canvasInit.height = target.height;
      }

      const channel = new Channel<RdpFrameEvent>((ev) => {
        if (ev.type === "desktop_size") {
          desktopSizeRef.current = { width: ev.width, height: ev.height };
          setDesktopSize({ width: ev.width, height: ev.height });
          const canvas = canvasRef.current;
          if (canvas && (canvas.width !== ev.width || canvas.height !== ev.height)) {
            canvas.width = ev.width;
            canvas.height = ev.height;
            const ctx = canvas.getContext("2d");
            if (ctx) {
              ctx.fillStyle = "#11111b";
              ctx.fillRect(0, 0, ev.width, ev.height);
            }
          }
        } else if (ev.type === "dirty_rect") {
          const canvas = canvasRef.current;
          if (!canvas) return;
          if (canvas.width < ev.x + ev.width || canvas.height < ev.y + ev.height) {
            canvas.width = Math.max(canvas.width, desktopSizeRef.current.width);
            canvas.height = Math.max(canvas.height, desktopSizeRef.current.height);
          }
          const ctx = canvas.getContext("2d");
          if (!ctx) return;

          const bin = atob(ev.rgba_b64);
          const bytes = new Uint8ClampedArray(bin.length);
          for (let i = 0; i < bin.length; i++) {
            bytes[i] = bin.charCodeAt(i);
          }
          if (bytes.length === ev.width * ev.height * 4) {
            const imgData = new ImageData(bytes, ev.width, ev.height);
            ctx.putImageData(imgData, ev.x, ev.y);
          }
        } else if (ev.type === "closed") {
          setRdpId(null);
          setStatus("closed");
          setStatusMessage(ev.reason);
          onRdpClosed?.(ev.reason);
        }
      });

      try {
        const newRdpId = await invoke<string>("rdp_embedded_connect", {
          sessionId,
          width: target.width,
          height: target.height,
          password: explicitPassword ?? null,
          onEvent: channel,
        });
        rdpIdRef.current = newRdpId;
        setRdpId(newRdpId);
        setStatus("connected");
        setStatusMessage("");
        // Request a full framebuffer paint once the canvas is visible to guarantee background + UI integrity
        window.setTimeout(() => {
          if (rdpIdRef.current === newRdpId) {
            invoke("rdp_embedded_input", {
              rdpId: newRdpId,
              cmd: { type: "refresh_full" },
            }).catch(() => {});
          }
        }, 250);
      } catch (err) {
        setRdpId(null);
        setStatus("closed");
        setStatusMessage(String(err));
      }
    },
    [measureTargetResolution, onRdpClosed, sessionId]
  );

  // Trigger connection when requested by parent tab or OSC 777
  const lastTriggerRef = useRef<number>(0);
  useEffect(() => {
    if (connectTrigger <= 0 || connectTrigger === lastTriggerRef.current) return;
    lastTriggerRef.current = connectTrigger;

    if (!hasCachedPassword && !passwordInput) {
      setStatus("prompt_pw");
      return;
    }
    startConnection(passwordInput || undefined);
  }, [connectTrigger, hasCachedPassword, passwordInput, startConnection]);

  // Repaint complete framebuffer whenever returning to the RDP tab
  useEffect(() => {
    if (visible && status === "connected" && rdpIdRef.current) {
      sendInput({ type: "refresh_full" });
    }
  }, [visible, status, sendInput]);

  // Dynamic DisplayControl resize when viewport changes size meaningfully
  useEffect(() => {
    const el = viewportRef.current;
    if (!el || status !== "connected") return;

    let debounceTimer: number | null = null;
    const observer = new ResizeObserver(() => {
      if (!visible || el.clientWidth < 200 || el.clientHeight < 200) return;
      if (Date.now() < suppressAutoResizeUntilRef.current) {
        if (debounceTimer !== null) {
          window.clearTimeout(debounceTimer);
          debounceTimer = null;
        }
        return;
      }
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        if (Date.now() < suppressAutoResizeUntilRef.current) return;
        const next = measureTargetResolution();
        const cur = desktopSizeRef.current;
        if (Math.abs(next.width - cur.width) < 16 && Math.abs(next.height - cur.height) < 16) {
          return;
        }
        sendInput({ type: "resize", width: next.width, height: next.height });
      }, 450);
    });

    observer.observe(el);
    return () => {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      observer.disconnect();
    };
  }, [status, visible, measureTargetResolution, sendInput]);

  // Clean up on unmount
  useEffect(() => {
    return () => {
      if (rdpIdRef.current) {
        invoke("rdp_embedded_disconnect", { rdpId: rdpIdRef.current }).catch(() => {});
      }
    };
  }, []);

  const toRemoteCoords = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
    const scale = Math.min(
      rect.width / desktopSize.width,
      rect.height / desktopSize.height
    );
    const drawnWidth = desktopSize.width * scale;
    const drawnHeight = desktopSize.height * scale;
    const offsetX = rect.left + (rect.width - drawnWidth) / 2;
    const offsetY = rect.top + (rect.height - drawnHeight) / 2;
    const x = Math.max(
      0,
      Math.min(
        desktopSize.width - 1,
        Math.round(((clientX - offsetX) / drawnWidth) * desktopSize.width)
      )
    );
    const y = Math.max(
      0,
      Math.min(
        desktopSize.height - 1,
        Math.round(((clientY - offsetY) / drawnHeight) * desktopSize.height)
      )
    );
    return { x, y };
  };

  // Mouse handlers (Desktop)
  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (status !== "connected") return;
    const { x, y } = toRemoteCoords(e.clientX, e.clientY);
    sendInput({ type: "mouse_move", x, y });
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (status !== "connected") return;
    e.preventDefault();
    viewportRef.current?.focus();
    const { x, y } = toRemoteCoords(e.clientX, e.clientY);
    const button = rightClickMode ? 2 : e.button;
    sendInput({ type: "mouse_button", x, y, button, pressed: true });
  };

  const handleMouseUp = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (status !== "connected") return;
    e.preventDefault();
    const { x, y } = toRemoteCoords(e.clientX, e.clientY);
    const button = rightClickMode ? 2 : e.button;
    sendInput({ type: "mouse_button", x, y, button, pressed: false });
    if (rightClickMode) setRightClickMode(false);
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (status !== "connected") return;
    e.preventDefault();
    const { x, y } = toRemoteCoords(e.clientX, e.clientY);
    const deltaY = e.deltaY === 0 ? 0 : e.deltaY < 0 ? 120 : -120;
    const deltaX = e.deltaX === 0 ? 0 : e.deltaX > 0 ? 120 : -120;
    sendInput({ type: "mouse_wheel", x, y, delta_x: deltaX, delta_y: deltaY });
  };

  // Touch gestures (Android: tap=click, long-press=right-click, drag=move, 2-finger=scroll/pinch)
  const handleTouchStart = (e: React.TouchEvent<HTMLCanvasElement>) => {
    if (status !== "connected") return;
    if (e.touches.length === 2) {
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchDistRef.current = Math.hypot(dx, dy);
      twoFingerScrollRef.current = {
        y: (e.touches[0].clientY + e.touches[1].clientY) / 2,
      };
      return;
    }

    if (e.touches.length === 1) {
      const t = e.touches[0];
      const { x, y } = toRemoteCoords(t.clientX, t.clientY);
      touchStartRef.current = { x, y, clientX: t.clientX, clientY: t.clientY };
      sendInput({ type: "mouse_move", x, y });

      const btn = rightClickMode ? 2 : 0;
      sendInput({ type: "mouse_button", x, y, button: btn, pressed: true });

      longPressTimerRef.current = window.setTimeout(() => {
        // Convert stationary hold into right-click
        sendInput({ type: "mouse_button", x, y, button: 0, pressed: false });
        sendInput({ type: "mouse_button", x, y, button: 2, pressed: true });
        sendInput({ type: "mouse_button", x, y, button: 2, pressed: false });
        touchStartRef.current = null;
        longPressTimerRef.current = null;
      }, 500);
    }
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLCanvasElement>) => {
    if (status !== "connected") return;
    if (e.touches.length === 2) {
      e.preventDefault();
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);

      if (pinchDistRef.current !== null && Math.abs(dist - pinchDistRef.current) > 14) {
        const ratio = dist / pinchDistRef.current;
        setZoom((z) => Math.max(1, Math.min(2.5, Number((z * ratio).toFixed(2)))));
        pinchDistRef.current = dist;
      } else if (twoFingerScrollRef.current !== null) {
        const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        const diffY = midY - twoFingerScrollRef.current.y;
        if (Math.abs(diffY) > 12) {
          const { x, y } = toRemoteCoords(e.touches[0].clientX, e.touches[0].clientY);
          sendInput({
            type: "mouse_wheel",
            x,
            y,
            delta_x: 0,
            delta_y: diffY > 0 ? 120 : -120,
          });
          twoFingerScrollRef.current.y = midY;
        }
      }
      return;
    }

    if (e.touches.length === 1 && touchStartRef.current) {
      const t = e.touches[0];
      if (
        Math.hypot(
          t.clientX - touchStartRef.current.clientX,
          t.clientY - touchStartRef.current.clientY
        ) > 8 &&
        longPressTimerRef.current !== null
      ) {
        window.clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
      const { x, y } = toRemoteCoords(t.clientX, t.clientY);
      sendInput({ type: "mouse_move", x, y });
    }
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLCanvasElement>) => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    pinchDistRef.current = null;
    twoFingerScrollRef.current = null;

    if (touchStartRef.current && e.touches.length === 0) {
      const changed = e.changedTouches[0];
      const { x, y } = changed
        ? toRemoteCoords(changed.clientX, changed.clientY)
        : touchStartRef.current;
      const btn = rightClickMode ? 2 : 0;
      sendInput({ type: "mouse_button", x, y, button: btn, pressed: false });
      if (rightClickMode) setRightClickMode(false);
      touchStartRef.current = null;
    }
  };

  // Keyboard handlers (Physical keyboard + IME composition)
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (status !== "connected" || composingRef.current) return;
    if (e.key === "Process" || e.keyCode === 229) return;

    const spec = codeToScancode(e.code);
    if (spec) {
      e.preventDefault();
      sendInput({
        type: "key_scancode",
        scancode: spec.scancode,
        extended: spec.extended,
        pressed: true,
      });
      return;
    }

    if (e.key.length === 1) {
      e.preventDefault();
      sendInput({ type: "unicode_text", text: e.key });
      releaseStickyModifiers();
    }
  };

  const handleKeyUp = (e: React.KeyboardEvent) => {
    if (status !== "connected" || composingRef.current) return;
    const spec = codeToScancode(e.code);
    if (spec) {
      e.preventDefault();
      sendInput({
        type: "key_scancode",
        scancode: spec.scancode,
        extended: spec.extended,
        pressed: false,
      });
      releaseStickyModifiers();
    }
  };

  const tapScancode = (scancode: number, extended = false) => {
    sendInput({ type: "key_scancode", scancode, extended, pressed: true });
    sendInput({ type: "key_scancode", scancode, extended, pressed: false });
    releaseStickyModifiers();
  };

  const sendCombo = (modScancode: number, keyScancode: number) => {
    sendInput({ type: "key_scancode", scancode: modScancode, extended: false, pressed: true });
    sendInput({ type: "key_scancode", scancode: keyScancode, extended: false, pressed: true });
    sendInput({ type: "key_scancode", scancode: keyScancode, extended: false, pressed: false });
    sendInput({ type: "key_scancode", scancode: modScancode, extended: false, pressed: false });
  };

  const toggleModifier = (mod: "ctrl" | "alt") => {
    if (mod === "ctrl") {
      const next = !ctrlHeld;
      setCtrlHeld(next);
      sendInput({ type: "key_scancode", scancode: 0x1d, extended: false, pressed: next });
    } else {
      const next = !altHeld;
      setAltHeld(next);
      sendInput({ type: "key_scancode", scancode: 0x38, extended: false, pressed: next });
    }
  };

  const focusMobileKeyboard = () => {
    hiddenInputRef.current?.focus();
  };

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden bg-[#11111b] select-none">
      {/* Compact RDP Control Bar */}
      <div className="flex shrink-0 items-center justify-between gap-1.5 border-b border-white/10 bg-[#181825] px-2.5 py-1.5 text-xs">
        <div className="flex items-center gap-1.5 overflow-x-auto">
          <button
            type="button"
            onClick={focusMobileKeyboard}
            className="flex shrink-0 items-center gap-1 rounded-lg bg-[#cba6f7]/20 px-2.5 py-1 font-medium text-[#cba6f7] hover:bg-[#cba6f7]/30"
          >
            <Keyboard className="h-3.5 w-3.5" /> 키보드
          </button>
          <button
            type="button"
            onClick={() => {
              suppressAutoResizeUntilRef.current = Date.now() + 1000;
              setShowKeyStrip((v) => !v);
            }}
            className={`shrink-0 rounded-lg border px-2 py-1 text-[11px] ${
              showKeyStrip
                ? "border-[#89b4fa]/50 bg-[#89b4fa]/15 text-[#89b4fa]"
                : "border-white/10 text-[#a6adc8]"
            }`}
          >
            특수키
          </button>
          <button
            type="button"
            onClick={() => setRightClickMode((v) => !v)}
            title="다음 터치/클릭을 우클릭으로 전송"
            className={`flex shrink-0 items-center gap-1 rounded-lg border px-2 py-1 text-[11px] ${
              rightClickMode
                ? "border-[#f9e2af] bg-[#f9e2af]/20 text-[#f9e2af]"
                : "border-white/10 text-[#a6adc8]"
            }`}
          >
            <MousePointerClick className="h-3.5 w-3.5" /> 우클릭
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(2.5, Number((z + 0.25).toFixed(2))))}
            title="확대"
            className="rounded-lg border border-white/10 p-1 text-[#a6adc8] hover:text-white"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          {zoom > 1 && (
            <button
              type="button"
              onClick={() => setZoom(1)}
              title="배율 초기화"
              className="flex items-center gap-1 rounded-lg border border-white/10 px-1.5 py-1 font-mono text-[10px] text-[#a6e3a1]"
            >
              <ZoomOut className="h-3 w-3" /> {Math.round(zoom * 100)}%
            </button>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <span className="hidden font-mono text-[10px] text-[#7f849c] sm:inline">
            {desktopSize.width}×{desktopSize.height}
          </span>
          <button
            type="button"
            onClick={() => {
              const next = measureTargetResolution();
              sendInput({ type: "resize", width: next.width, height: next.height });
            }}
            title="현재 창 크기에 원격 해상도 맞춤"
            className="rounded-lg border border-white/10 p-1 text-[#a6adc8] hover:text-white"
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => startConnection(passwordInput || undefined)}
            title="RDP 재연결"
            className="rounded-lg border border-white/10 p-1 text-[#a6adc8] hover:text-white"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
          {!isMobile && onLaunchExternal && (
            <button
              type="button"
              onClick={onLaunchExternal}
              title="OS 외부 RDP 창으로 열기 (mstsc / Windows App)"
              className="flex items-center gap-1 rounded-lg border border-white/10 px-2 py-1 text-[11px] text-[#a6adc8] hover:text-white"
            >
              <ExternalLink className="h-3 w-3" /> 외부 창
            </button>
          )}
          {status === "connected" && (
            <button
              type="button"
              onClick={() => {
                if (rdpIdRef.current) {
                  invoke("rdp_embedded_disconnect", { rdpId: rdpIdRef.current }).catch(() => {});
                }
                setRdpId(null);
                setStatus("closed");
                setStatusMessage("사용자가 RDP 연결을 종료했습니다.");
              }}
              title="RDP 연결 끊기"
              className="rounded-lg border border-[#f38ba8]/30 bg-[#f38ba8]/15 p-1 text-[#f38ba8]"
            >
              <PowerOff className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Hidden textarea for Android / Mobile soft keyboard & Hangul IME input */}
      <textarea
        ref={hiddenInputRef}
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        onCompositionStart={() => {
          composingRef.current = true;
        }}
        onCompositionEnd={(e) => {
          composingRef.current = false;
          if (e.data) {
            sendInput({ type: "unicode_text", text: e.data });
          }
          if (hiddenInputRef.current) hiddenInputRef.current.value = "";
        }}
        onInput={(e) => {
          if (composingRef.current) return;
          const target = e.currentTarget;
          const val = target.value;
          if (val) {
            sendInput({ type: "unicode_text", text: val });
            target.value = "";
          }
        }}
        onKeyDown={(e) => {
          if (composingRef.current) return;
          if (e.key === "Backspace") {
            e.preventDefault();
            tapScancode(0x0e);
          } else if (e.key === "Enter") {
            e.preventDefault();
            tapScancode(0x1c);
          } else if (e.key === "Tab") {
            e.preventDefault();
            tapScancode(0x0f);
          } else if (e.key === "Escape") {
            e.preventDefault();
            tapScancode(0x01);
          } else if (e.key.startsWith("Arrow")) {
            const spec = codeToScancode(e.key);
            if (spec) {
              e.preventDefault();
              tapScancode(spec.scancode, spec.extended);
            }
          }
        }}
        className="pointer-events-none fixed -top-20 left-0 h-1 w-1 opacity-0"
      />

      {/* Interactive RDP Canvas Viewport */}
      <div
        ref={viewportRef}
        tabIndex={0}
        onKeyDown={handleKeyDown}
        onKeyUp={handleKeyUp}
        onContextMenu={(e) => e.preventDefault()}
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto bg-[#0d0d14] outline-none"
      >
        <canvas
          ref={canvasRef}
          onMouseMove={handleMouseMove}
          onMouseDown={handleMouseDown}
          onMouseUp={handleMouseUp}
          onWheel={handleWheel}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          style={{
            width: `${zoom * 100}%`,
            height: `${zoom * 100}%`,
            objectFit: "contain",
          }}
          className={`max-h-none max-w-none ${status === "connected" ? "block" : "hidden"}`}
        />

        {/* Password Prompt when SSH used Private Key without cached Linux password */}
        {status === "prompt_pw" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              startConnection(passwordInput);
            }}
            className="w-full max-w-xs rounded-2xl border border-white/10 bg-[#181825] p-5 shadow-2xl"
          >
            <div className="mb-3 flex items-center gap-2 text-[#cba6f7]">
              <Lock className="h-4 w-4" />
              <h4 className="text-sm font-semibold text-[#cdd6f4]">RDP 로그인 비밀번호</h4>
            </div>
            <p className="mb-3 text-xs text-[#a6adc8]">
              Ubuntu `xrdp` 세션 인증을 위해 Linux 계정 비밀번호를 입력하세요.
            </p>
            <input
              autoFocus
              type="password"
              value={passwordInput}
              onChange={(e) => setPasswordInput(e.target.value)}
              placeholder="Linux 비밀번호"
              className="mb-3 w-full rounded-xl border border-white/10 bg-[#11111b] px-3 py-2 text-xs text-[#cdd6f4] outline-none focus:border-[#cba6f7]"
            />
            <button
              type="submit"
              className="w-full rounded-xl bg-[#cba6f7] py-2 text-xs font-semibold text-[#11111b] hover:bg-[#b4befe]"
            >
              내장 RDP 연결 시작
            </button>
          </form>
        )}

        {/* Connecting / Idle / Closed States */}
        {(status === "idle" || status === "connecting" || status === "closed") && (
          <div className="flex flex-col items-center gap-3 p-6 text-center">
            {status === "connecting" && (
              <RefreshCw className="h-6 w-6 animate-spin text-[#cba6f7]" />
            )}
            <p className="max-w-md text-xs text-[#a6adc8]">
              {status === "idle"
                ? "내장 IronRDP 뷰어가 준비되었습니다."
                : statusMessage || "RDP 세션이 종료되었습니다."}
            </p>
            {status !== "connecting" && (
              <button
                type="button"
                onClick={() => {
                  if (!hasCachedPassword && !passwordInput) {
                    setStatus("prompt_pw");
                  } else {
                    startConnection(passwordInput || undefined);
                  }
                }}
                className="rounded-xl bg-[#cba6f7] px-4 py-2 text-xs font-semibold text-[#11111b] hover:bg-[#b4befe]"
              >
                RDP 세션 연결
              </button>
            )}
          </div>
        )}

      </div>

      {/* RDP Virtual Special Key Strip (Docked below viewport so it never covers the RDP taskbar/dock; toggling suppresses auto-resize) */}
      {showKeyStrip && (
        <div className="z-20 flex shrink-0 items-center gap-1 overflow-x-auto border-t border-white/10 bg-[#11111b]/95 px-2 py-1.5 backdrop-blur-md">
          {[
            { label: "한/영", onClick: () => tapScancode(0x72) },
            { label: "Esc", onClick: () => tapScancode(0x01) },
            { label: "Tab", onClick: () => tapScancode(0x0f) },
            { label: "Ctrl", onClick: () => toggleModifier("ctrl"), active: ctrlHeld },
            { label: "Alt", onClick: () => toggleModifier("alt"), active: altHeld },
            { label: "Super", onClick: () => tapScancode(0x5b, true) },
            { label: "↑", onClick: () => tapScancode(0x48, true) },
            { label: "↓", onClick: () => tapScancode(0x50, true) },
            { label: "←", onClick: () => tapScancode(0x4b, true) },
            { label: "→", onClick: () => tapScancode(0x4d, true) },
            { label: "Ctrl+C", onClick: () => sendCombo(0x1d, 0x2e) },
            { label: "Ctrl+V", onClick: () => sendCombo(0x1d, 0x2f) },
            { label: "Alt+F4", onClick: () => sendCombo(0x38, 0x3e) },
          ].map((btn) => (
            <button
              key={btn.label}
              type="button"
              onPointerDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                btn.onClick();
              }}
              className={`shrink-0 rounded-lg border px-2.5 py-1 font-mono text-[11px] font-medium active:scale-95 ${
                btn.active
                  ? "border-[#cba6f7] bg-[#cba6f7]/25 text-[#cba6f7]"
                  : "border-white/10 bg-[#1e1e2e] text-[#cdd6f4]"
              }`}
            >
              {btn.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
