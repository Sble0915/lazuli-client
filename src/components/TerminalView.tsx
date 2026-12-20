import React, { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { parseOsc777 } from "../utils/osc";
import { MobileKeyBar } from "./MobileKeyBar";
import type { AppSettings, OscLazuliEvent } from "../types/protocol";

interface TerminalViewProps {
  sessionId: string;
  visible: boolean;
  showKeyBar: boolean;
  settings: AppSettings;
  onOscEvent: (event: OscLazuliEvent) => void;
  onSessionClosed: (reason: string) => void;
}

async function readClipboardText(): Promise<string> {
  try {
    return await invoke<string>("clipboard_read_text");
  } catch {
    if (navigator.clipboard && typeof navigator.clipboard.readText === "function") {
      return await navigator.clipboard.readText().catch(() => "");
    }
    return "";
  }
}

async function writeClipboardText(text: string): Promise<void> {
  try {
    await invoke("clipboard_write_text", { text });
  } catch {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text).catch(() => {});
    }
  }
}

export const TerminalView: React.FC<TerminalViewProps> = ({
  sessionId,
  visible,
  showKeyBar,
  settings,
  onOscEvent,
  onSessionClosed,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const onOscRef = useRef(onOscEvent);
  const onClosedRef = useRef(onSessionClosed);
  const settingsRef = useRef<AppSettings>(settings);
  const [ctrlSticky, setCtrlSticky] = useState(false);
  const [altSticky, setAltSticky] = useState(false);
  const ctrlRef = useRef(false);
  const altRef = useRef(false);

  ctrlRef.current = ctrlSticky;
  altRef.current = altSticky;
  onOscRef.current = onOscEvent;
  onClosedRef.current = onSessionClosed;
  settingsRef.current = settings;

  const sendToSsh = (raw: string) => {
    invoke("ssh_write", { sessionId, data: raw }).catch(() => {});
  };

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: '"JetBrains Mono", "Cascadia Code", "D2Coding", monospace',
      theme: {
        background: "#181825",
        foreground: "#cdd6f4",
        cursor: "#f5e0dc",
        selectionBackground: "rgba(203, 166, 247, 0.28)",
        black: "#45475a",
        red: "#f38ba8",
        green: "#a6e3a1",
        yellow: "#f9e2af",
        blue: "#89b4fa",
        magenta: "#f5c2e7",
        cyan: "#94e2d5",
        white: "#bac2de",
        brightBlack: "#585b70",
        brightRed: "#f38ba8",
        brightGreen: "#a6e3a1",
        brightYellow: "#f9e2af",
        brightBlue: "#89b4fa",
        brightMagenta: "#cba6f7",
        brightCyan: "#89dceb",
        brightWhite: "#a6adc8",
      },
      scrollback: 5000,
    });

    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    fit.fit();

    termRef.current = term;
    fitRef.current = fit;

    let suppressCUntilKeyUp = false;
    term.attachCustomKeyEventHandler((e) => {
      const ctrlOnly = e.ctrlKey && !e.altKey && !e.metaKey;
      const isKeyV = e.code === "KeyV" || e.key.toLowerCase() === "v";
      const isKeyC = e.code === "KeyC" || e.key.toLowerCase() === "c";

      if (ctrlOnly && isKeyV) {
        if (!e.shiftKey) {
          e.preventDefault();
          if (e.type === "keydown") {
            if (settingsRef.current.cli_ctrl_v_paste) {
              void readClipboardText().then((text) => {
                if (text) term.paste(text);
              });
            } else {
              invoke("ssh_write", { sessionId, data: "\x16" }).catch(() => {});
            }
          }
          return false;
        }
        e.preventDefault();
        if (e.type === "keydown") {
          if (settingsRef.current.cli_ctrl_v_paste) {
            invoke("ssh_write", { sessionId, data: "\x16" }).catch(() => {});
          } else {
            void readClipboardText().then((text) => {
              if (text) term.paste(text);
            });
          }
        }
        return false;
      }

      if (ctrlOnly && isKeyC) {
        if (!e.shiftKey) {
          if (e.type === "keyup") {
            if (suppressCUntilKeyUp) {
              suppressCUntilKeyUp = false;
              e.preventDefault();
              return false;
            }
            return true;
          }
          if (suppressCUntilKeyUp) {
            e.preventDefault();
            return false;
          }
          if (settingsRef.current.cli_smart_ctrl_c && term.hasSelection()) {
            e.preventDefault();
            if (e.type === "keydown") {
              const selected = term.getSelection();
              if (selected) {
                void writeClipboardText(selected);
              }
              term.clearSelection();
              suppressCUntilKeyUp = true;
            }
            return false;
          }
          if (e.code === "KeyC" && e.key.toLowerCase() !== "c") {
            e.preventDefault();
            if (e.type === "keydown") {
              invoke("ssh_write", { sessionId, data: "\x03" }).catch(() => {});
            }
            return false;
          }
          return true;
        }
        e.preventDefault();
        if (e.type === "keydown" && term.hasSelection()) {
          const selected = term.getSelection();
          if (selected) {
            void writeClipboardText(selected);
          }
        }
        return false;
      }

      return true;
    });

    const oscDisposable = term.parser.registerOscHandler(777, (data) => {
      const parsed = parseOsc777(data);
      if (parsed) {
        onOscRef.current(parsed);
        return true;
      }
      return false;
    });

    const dataDisposable = term.onData((input) => {
      let out = input;
      if (ctrlRef.current && out.length === 1) {
        const code = out.toUpperCase().charCodeAt(0);
        if (code >= 64 && code <= 95) {
          out = String.fromCharCode(code - 64);
        }
        setCtrlSticky(false);
      }
      if (altRef.current) {
        out = `\x1b${out}`;
        setAltSticky(false);
      }
      invoke("ssh_write", { sessionId, data: out }).catch(() => {});
    });

    let resizeTimer: number | null = null;
    const resizeObserver = new ResizeObserver(() => {
      if (!fitRef.current || !termRef.current) return;
      if (el.clientWidth < 80 || el.clientHeight < 60) return;
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        if (!fitRef.current || !termRef.current) return;
        try {
          fitRef.current.fit();
          const cols = Math.max(20, termRef.current.cols);
          const rows = Math.max(5, termRef.current.rows);
          invoke("ssh_resize", {
            sessionId,
            cols,
            rows,
          }).catch(() => {});
        } catch {
          // Ignore transient resize errors
        }
      }, 80);
    });
    resizeObserver.observe(el);

    let unlistenData: (() => void) | null = null;
    let unlistenClosed: (() => void) | null = null;

    listen<{ session_id: string; data_b64: string }>("ssh-data", (ev) => {
      if (ev.payload.session_id !== sessionId) return;
      const bin = atob(ev.payload.data_b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
      }
      term.write(bytes);
    }).then((fn) => {
      unlistenData = fn;
    });

    listen<{ session_id: string; reason: string }>("ssh-closed", (ev) => {
      if (ev.payload.session_id !== sessionId) return;
      term.writeln(`\r\n\x1b[33m[Lazuli] ${ev.payload.reason}\x1b[0m`);
      onClosedRef.current(ev.payload.reason);
    }).then((fn) => {
      unlistenClosed = fn;
    });

    return () => {
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      oscDisposable.dispose();
      dataDisposable.dispose();
      resizeObserver.disconnect();
      unlistenData?.();
      unlistenClosed?.();
      term.dispose();
    };
  }, [sessionId]);

  useEffect(() => {
    if (visible && fitRef.current && termRef.current) {
      const timer = window.setTimeout(() => {
        try {
          fitRef.current?.fit();
          termRef.current?.focus();
          if (termRef.current) {
            invoke("ssh_resize", {
              sessionId,
              cols: termRef.current.cols,
              rows: termRef.current.rows,
            }).catch(() => {});
          }
        } catch {
          // ignore
        }
      }, 50);
      return () => window.clearTimeout(timer);
    }
  }, [visible, showKeyBar, sessionId]);

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[#181825]">
      <div ref={containerRef} className="min-h-0 flex-1 overflow-hidden" />
      {showKeyBar && (
        <MobileKeyBar
          ctrlActive={ctrlSticky}
          altActive={altSticky}
          onToggleCtrl={() => setCtrlSticky((v) => !v)}
          onToggleAlt={() => setAltSticky((v) => !v)}
          onSendRaw={(seq) => {
            sendToSsh(seq);
            termRef.current?.focus();
          }}
        />
      )}
    </div>
  );
};
