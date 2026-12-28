import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Plus,
  Server,
  Terminal as TerminalIcon,
  Monitor,
  FolderOpen,
  Columns2,
  X,
  Trash2,
  Pencil,
  PlugZap,
  PanelLeft,
  Keyboard,
  Lock,
  Route,
  Loader2,
  RefreshCw,
  Download,
  Settings,
} from "lucide-react";
import { HostModal } from "./components/HostModal";
import { ConnectAuthModal, type JumpHopCredInput } from "./components/ConnectAuthModal";
import { UpdateModal } from "./components/UpdateModal";
import { SettingsModal } from "./components/SettingsModal";
import { TerminalView } from "./components/TerminalView";
import { SftpBrowser } from "./components/SftpBrowser";
import { RdpCanvasView } from "./components/RdpCanvasView";
import {
  canAutoConnectWithSavedCreds,
  formatJumpSummary,
  resolveJumpChain,
  type ResolvedJumpHop,
} from "./utils/proxyJump";
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type ConnectResponse,
  type HostProfile,
  type OscLazuliEvent,
  type SessionTab,
  type UpdateInfo,
  type ViewMode,
} from "./types/protocol";

function detectMobileViewport(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.innerWidth < 768 ||
    /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
  );
}

interface PendingConnect {
  attemptId: string;
  host: HostProfile;
  hops: ResolvedJumpHop[];
  fromSaved: boolean;
}

function createAttemptId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `attempt-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function isAuthError(errText: string): boolean {
  const lower = errText.toLowerCase();
  return (
    lower.includes("authentication") ||
    lower.includes("rejected by server") ||
    lower.includes("private key") ||
    lower.includes("passphrase") ||
    lower.includes("decode")
  );
}

declare global {
  interface Window {
    LazuliAndroid?: {
      setActiveSessionCount: (count: number) => void;
    };
  }
}

export function App() {
  const [hosts, setHosts] = useState<HostProfile[]>([]);
  const [tabs, setTabs] = useState<SessionTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [isMobile, setIsMobile] = useState<boolean>(detectMobileViewport);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(true);
  const [showCliKeyBar, setShowCliKeyBar] = useState<boolean>(detectMobileViewport);
  const [modalHost, setModalHost] = useState<HostProfile | null | undefined>(undefined);
  const [authPromptHost, setAuthPromptHost] = useState<HostProfile | null>(null);
  const [authPromptHops, setAuthPromptHops] = useState<ResolvedJumpHop[]>([]);
  const [authPromptError, setAuthPromptError] = useState<string | null>(null);
  const [deleteConfirmHost, setDeleteConfirmHost] = useState<HostProfile | null>(null);
  const [pendingConnects, setPendingConnects] = useState<PendingConnect[]>([]);
  const [modalAttemptId, setModalAttemptId] = useState<string | null>(null);
  const [appVersion, setAppVersion] = useState<string>("0.3.6");
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState<boolean>(false);
  const [showUpdateModal, setShowUpdateModal] = useState<boolean>(false);
  const [appSettings, setAppSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [showSettingsModal, setShowSettingsModal] = useState<boolean>(false);
  const [toast, setToast] = useState<string | null>(null);

  const modalAttemptIdRef = useRef<string | null>(null);
  const authPromptHostRef = useRef<HostProfile | null>(null);
  const cancelledAttemptsRef = useRef<Set<string>>(new Set());
  const hostsRef = useRef<HostProfile[]>([]);
  const checkingUpdateRef = useRef<boolean>(false);
  const startupUpdateCheckedRef = useRef<boolean>(false);

  hostsRef.current = hosts;
  authPromptHostRef.current = authPromptHost;

  const activeAndroidKeepAliveCount =
    tabs.filter((t) => t.connected).length + pendingConnects.length;

  useEffect(() => {
    try {
      window.LazuliAndroid?.setActiveSessionCount(activeAndroidKeepAliveCount);
    } catch {
      // Ignore outside Android WebView
    }
  }, [activeAndroidKeepAliveCount]);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 4000);
  };

  const handleUpdateSettings = (next: AppSettings) => {
    setAppSettings(next);
    invoke<AppSettings>("settings_save", { settings: next }).catch((err) => {
      showToast(`설정 저장 실패: ${String(err)}`);
    });
  };

  const checkForUpdate = async (manual: boolean) => {
    if (checkingUpdateRef.current) return;
    checkingUpdateRef.current = true;
    setCheckingUpdate(true);
    try {
      const info = await invoke<UpdateInfo>("app_check_update");
      setAppVersion(info.current_version);
      setUpdateInfo(info);
      if (info.has_update) {
        if (manual) {
          setShowUpdateModal(true);
        } else {
          showToast(
            `새 버전 v${info.latest_version}을(를) 사용할 수 있습니다. 업데이트 버튼을 눌러 확인하세요.`
          );
        }
      } else if (manual) {
        showToast(`현재 최신 버전입니다 (v${info.current_version}).`);
      }
    } catch (err) {
      if (manual) {
        showToast(`업데이트 확인 실패: ${String(err)}`);
      }
    } finally {
      checkingUpdateRef.current = false;
      setCheckingUpdate(false);
    }
  };

  useEffect(() => {
    invoke<HostProfile[]>("hosts_list")
      .then((loaded) => {
        setHosts(loaded);
        if (loaded.length === 0) setSidebarOpen(true);
      })
      .catch(() => {});

    invoke<AppSettings>("settings_get")
      .then((loaded) => {
        setAppSettings({ ...DEFAULT_APP_SETTINGS, ...loaded });
      })
      .catch(() => {});

    invoke<string>("app_version")
      .then(setAppVersion)
      .catch(() => {});

    if (!startupUpdateCheckedRef.current) {
      startupUpdateCheckedRef.current = true;
      void checkForUpdate(false);
    }

    const onResize = () => {
      setIsMobile(detectMobileViewport());
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const handleSaveHost = async (profile: HostProfile) => {
    const updated = await invoke<HostProfile[]>("hosts_save", { profile });
    hostsRef.current = updated;
    setHosts(updated);
    showToast(`서버 '${profile.name}' 저장됨`);
  };

  const handleDeleteHost = async (hostId: string) => {
    const updated = await invoke<HostProfile[]>("hosts_delete", { hostId });
    hostsRef.current = updated;
    setHosts(updated);
  };

  const clearAuthModal = () => {
    modalAttemptIdRef.current = null;
    authPromptHostRef.current = null;
    setModalAttemptId(null);
    setAuthPromptHost(null);
    setAuthPromptHops([]);
    setAuthPromptError(null);
  };

  const cancelConnectAttempt = async (attemptId: string) => {
    cancelledAttemptsRef.current.add(attemptId);
    setPendingConnects((prev) => prev.filter((p) => p.attemptId !== attemptId));
    if (modalAttemptIdRef.current === attemptId) {
      clearAuthModal();
    }
    await invoke("ssh_cancel_connect", { attemptId }).catch(() => {});
  };

  const detachModalToBackground = () => {
    clearAuthModal();
    showToast("백그라운드에서 연결을 계속 시도합니다. 다른 서버에 바로 연결할 수 있습니다.");
  };

  const connectToHost = async (
    host: HostProfile,
    hops: ResolvedJumpHop[],
    creds: {
      password: string | null;
      passphrase: string | null;
      rdpPassword: string | null;
      jumpCreds: Record<string, JumpHopCredInput>;
      savePassword: boolean;
    },
    fromSaved: boolean
  ) => {
    const attemptId = createAttemptId();
    setPendingConnects((prev) => [...prev, { attemptId, host, hops, fromSaved }]);
    if (!fromSaved) {
      modalAttemptIdRef.current = attemptId;
      setModalAttemptId(attemptId);
      setAuthPromptError(null);
    } else {
      showToast(`'${host.name}' 저장된 인증 정보로 자동 연결 중...`);
    }
    try {
      const jumpHostsPayload = hops.map((hop) => {
        const hopCred = creds.jumpCreds[hop.key];
        return {
          host: hop.host,
          ssh_port: hop.ssh_port,
          username: hop.username,
          auth_mode: hop.auth_mode,
          password:
            hop.auth_mode === "password" ? (hopCred?.password ?? null) : null,
          key_path: hop.auth_mode === "private_key" ? (hop.key_path ?? null) : null,
          key_data: hop.auth_mode === "private_key" ? (hop.key_data ?? null) : null,
          passphrase:
            hop.auth_mode === "private_key" ? (hopCred?.passphrase ?? null) : null,
        };
      });

      const res = await invoke<ConnectResponse>("ssh_connect", {
        req: {
          host_id: host.id,
          host: host.host,
          ssh_port: host.ssh_port,
          rdp_port: host.rdp_port,
          username: host.username,
          auth_mode: host.auth_mode,
          password: creds.password,
          rdp_password: creds.rdpPassword,
          key_path: host.key_path ?? null,
          key_data: host.key_data ?? null,
          passphrase: creds.passphrase,
          jump_hosts: jumpHostsPayload,
          attempt_id: attemptId,
          cols: isMobile ? 56 : 120,
          rows: isMobile ? 24 : 34,
        },
      });

      setPendingConnects((prev) => prev.filter((p) => p.attemptId !== attemptId));

      if (cancelledAttemptsRef.current.has(attemptId)) {
        cancelledAttemptsRef.current.delete(attemptId);
        await invoke("ssh_disconnect", { sessionId: res.session_id }).catch(() => {});
        return;
      }

      // Persist or clear saved credentials when connecting from the auth modal
      let effectiveHost = host;
      if (!fromSaved) {
        const shouldSave = creds.savePassword;
        let latestHosts: HostProfile[] | null = null;

        // 1. Update saved credentials on any saved_host hops sequentially
        const seenJumpIds = new Set<string>();
        for (const hop of hops) {
          if (hop.kind !== "saved_host" || !hop.hostId || seenJumpIds.has(hop.hostId)) {
            continue;
          }
          seenJumpIds.add(hop.hostId);
          const hopHost = hostsRef.current.find((h) => h.id === hop.hostId);
          if (!hopHost) continue;

          const hopCred = creds.jumpCreds[hop.key];
          if (!hopCred) continue;

          const nextPw =
            hopHost.auth_mode === "password" ? hopCred.password : hopHost.saved_password ?? null;
          const nextPass =
            hopHost.auth_mode === "private_key"
              ? hopCred.passphrase
              : hopHost.saved_passphrase ?? null;

          const credChanged =
            (hopHost.auth_mode === "password" &&
              nextPw !== (hopHost.saved_password ?? null)) ||
            (hopHost.auth_mode === "private_key" &&
              nextPass !== (hopHost.saved_passphrase ?? null));

          // Save if user checked Save Password OR if jump host already had saved credentials that changed
          if (shouldSave || (hopHost.save_password && credChanged)) {
            const updatedJumpHost: HostProfile = {
              ...hopHost,
              save_password: true,
              saved_password:
                hopHost.auth_mode === "password" ? nextPw : null,
              saved_passphrase:
                hopHost.auth_mode === "private_key" ? nextPass : null,
            };
            const savedList = await invoke<HostProfile[]>("hosts_save", {
              profile: updatedJumpHost,
            }).catch(() => null);
            if (savedList) {
              latestHosts = savedList;
              hostsRef.current = savedList;
            }
          }
        }

        // 2. Persist or clear credentials on target host (including inline jump if configured)
        const inlineCred =
          host.proxy_jump_mode === "inline" && host.inline_jump
            ? creds.jumpCreds[`inline:${host.id}`]
            : undefined;
        const needsTargetUpdate =
          shouldSave ||
          Boolean(host.save_password) ||
          Boolean(host.saved_password) ||
          Boolean(host.saved_passphrase) ||
          Boolean(host.saved_rdp_password) ||
          Boolean(host.inline_jump?.save_password) ||
          Boolean(host.inline_jump?.saved_password) ||
          Boolean(host.inline_jump?.saved_passphrase);

        if (needsTargetUpdate) {
          const updatedInline =
            host.proxy_jump_mode === "inline" && host.inline_jump
              ? {
                  ...host.inline_jump,
                  save_password: shouldSave,
                  saved_password:
                    shouldSave && host.inline_jump.auth_mode === "password"
                      ? inlineCred?.password ?? null
                      : null,
                  saved_passphrase:
                    shouldSave && host.inline_jump.auth_mode === "private_key"
                      ? inlineCred?.passphrase ?? null
                      : null,
                }
              : host.inline_jump ?? null;

          const updatedProfile: HostProfile = {
            ...host,
            save_password: shouldSave,
            saved_password:
              shouldSave && host.auth_mode === "password" ? creds.password : null,
            saved_passphrase:
              shouldSave && host.auth_mode === "private_key" ? creds.passphrase : null,
            saved_rdp_password:
              shouldSave && host.auth_mode === "private_key" ? creds.rdpPassword : null,
            inline_jump: updatedInline,
          };
          const savedList = await invoke<HostProfile[]>("hosts_save", {
            profile: updatedProfile,
          }).catch(() => null);
          if (savedList) {
            latestHosts = savedList;
            hostsRef.current = savedList;
            effectiveHost = updatedProfile;
          }
        }

        if (latestHosts) {
          setHosts(latestHosts);
        }
      }

      const newTab: SessionTab = {
        sessionId: res.session_id,
        host: effectiveHost,
        localRdpPort: res.local_rdp_port,
        remoteRdpPort: res.remote_rdp_port,
        hasRdpPassword: res.has_rdp_password,
        viewMode: "cli",
        connected: true,
        rdpLaunched: false,
        sftpLaunched: false,
        rdpConnectTrigger: 0,
        activeApp: null,
      };
      setTabs((prev) => [...prev, newTab]);
      setActiveTabId(res.session_id);
      if (modalAttemptIdRef.current === attemptId) {
        clearAuthModal();
      }
      if (isMobile && !authPromptHostRef.current) {
        setSidebarOpen(false);
      }
      if (hops.length > 0) {
        const routeSummary = hops.map((h) => h.label).join(" → ");
        showToast(
          `'${host.name}' 연결 완료 (ProxyJump: ${routeSummary}) · 내장 RDP 터널(127.0.0.1:${res.local_rdp_port}) 준비됨`
        );
      } else {
        showToast(`'${host.name}' 연결 완료 · 내장 RDP 터널(127.0.0.1:${res.local_rdp_port}) 준비됨`);
      }
    } catch (err) {
      setPendingConnects((prev) => prev.filter((p) => p.attemptId !== attemptId));
      const errText = String(err);
      const wasCancelled =
        cancelledAttemptsRef.current.has(attemptId) || errText === "CANCELLED";
      cancelledAttemptsRef.current.delete(attemptId);
      if (wasCancelled) {
        if (modalAttemptIdRef.current === attemptId) {
          clearAuthModal();
        }
        showToast(`'${host.name}' 연결 시도를 취소했습니다.`);
        return;
      }

      const ownedByOpenModal = modalAttemptIdRef.current === attemptId;
      if (ownedByOpenModal) {
        modalAttemptIdRef.current = null;
        setModalAttemptId(null);
        setAuthPromptError(errText);
        showToast(`'${host.name}' 연결 실패: ${errText}`);
      } else if (fromSaved && isAuthError(errText) && !authPromptHostRef.current) {
        // Saved credentials failed (e.g., password changed): re-open auth modal
        setAuthPromptError(
          `저장된 비밀번호로 접속에 실패했습니다. 다시 입력해 주세요. (${errText})`
        );
        setAuthPromptHops(hops);
        setAuthPromptHost(host);
      } else {
        showToast(`'${host.name}' 연결 실패: ${errText}`);
      }
    }
  };

  const handleHostClick = (host: HostProfile) => {
    if (pendingConnects.some((p) => p.host.id === host.id)) {
      showToast(
        `'${host.name}' 이미 연결 시도 중입니다. 취소(×) 후 재시도하거나 다른 서버에 연결할 수 있습니다.`
      );
      return;
    }
    const resolved = resolveJumpChain(host, hosts);
    if (!resolved.ok) {
      showToast(resolved.error);
      return;
    }

    if (canAutoConnectWithSavedCreds(host, resolved.hops)) {
      const jumpCreds: Record<string, JumpHopCredInput> = {};
      for (const hop of resolved.hops) {
        jumpCreds[hop.key] = {
          key: hop.key,
          password: hop.auth_mode === "password" ? hop.saved_password ?? null : null,
          passphrase:
            hop.auth_mode === "private_key" ? hop.saved_passphrase ?? null : null,
        };
      }

      if (host.auth_mode === "password" && host.saved_password) {
        void connectToHost(
          host,
          resolved.hops,
          {
            password: host.saved_password,
            passphrase: null,
            rdpPassword: host.saved_password,
            jumpCreds,
            savePassword: true,
          },
          true
        );
        return;
      }
      if (host.auth_mode === "private_key") {
        void connectToHost(
          host,
          resolved.hops,
          {
            password: null,
            passphrase: host.saved_passphrase ?? null,
            rdpPassword: host.saved_rdp_password ?? null,
            jumpCreds,
            savePassword: true,
          },
          true
        );
        return;
      }
    }

    modalAttemptIdRef.current = null;
    setModalAttemptId(null);
    setAuthPromptError(null);
    setAuthPromptHops(resolved.hops);
    setAuthPromptHost(host);
  };

  const handleConnectSubmit = async (creds: {
    password: string | null;
    passphrase: string | null;
    rdpPassword: string | null;
    jumpCreds: Record<string, JumpHopCredInput>;
    savePassword: boolean;
  }) => {
    if (!authPromptHost) return;
    await connectToHost(authPromptHost, authPromptHops, creds, false);
  };

  const handleCloseTab = async (sessionId: string) => {
    await invoke("ssh_disconnect", { sessionId }).catch(() => {});
    setTabs((prev) => {
      const next = prev.filter((t) => t.sessionId !== sessionId);
      if (activeTabId === sessionId) {
        setActiveTabId(next.length > 0 ? next[next.length - 1].sessionId : null);
      }
      return next;
    });
  };

  const setTabViewMode = (sessionId: string, viewMode: ViewMode) => {
    setTabs((prev) =>
      prev.map((t) => {
        if (t.sessionId !== sessionId) return t;
        const needsRdp = viewMode === "rdp" || viewMode === "split_rdp";
        const needsSftp = viewMode === "sftp" || viewMode === "split_sftp";
        const trigger =
          needsRdp && !t.rdpLaunched ? t.rdpConnectTrigger + 1 : t.rdpConnectTrigger;
        return {
          ...t,
          viewMode,
          rdpLaunched: t.rdpLaunched || needsRdp,
          sftpLaunched: t.sftpLaunched || needsSftp,
          rdpConnectTrigger: trigger,
        };
      })
    );
  };

  const openEmbeddedRdp = (sessionId: string, preferSplit: boolean, label?: string) => {
    setTabs((prev) =>
      prev.map((t) => {
        if (t.sessionId !== sessionId) return t;
        const nextMode: ViewMode =
          preferSplit && !isMobile && window.innerWidth >= 1100 ? "split_rdp" : "rdp";
        return {
          ...t,
          viewMode: nextMode,
          rdpLaunched: true,
          rdpConnectTrigger: t.rdpConnectTrigger + 1,
          activeApp: label ?? t.activeApp,
        };
      })
    );
    showToast(
      label
        ? `단일 앱 RDP 전환 (${label}) — CLI 탭은 백그라운드에 보존됩니다.`
        : "내장 RDP 탭으로 전환됨 — CLI 탭은 백그라운드에 보존됩니다."
    );
  };

  const launchExternalOsRdp = async (sessionId: string, title?: string) => {
    try {
      await invoke<string>("rdp_launch", {
        sessionId,
        title: title ?? null,
        width: 1440,
        height: 900,
      });
      showToast("OS 외부 RDP 창이 실행되었습니다.");
    } catch (err) {
      showToast(`외부 RDP 실행 오류: ${String(err)}`);
    }
  };

  const handleOscEvent = (sessionId: string, ev: OscLazuliEvent) => {
    if (ev.type === "ready") {
      openEmbeddedRdp(sessionId, true, ev.app);
    } else if (ev.type === "closed") {
      setTabs((prev) =>
        prev.map((t) =>
          t.sessionId === sessionId
            ? {
                ...t,
                activeApp: null,
                rdpLaunched: false,
                viewMode: t.viewMode === "rdp" || t.viewMode === "split_rdp" ? "cli" : t.viewMode,
              }
            : t
        )
      );
      showToast(`단일 앱 세션 종료됨 (exit code ${ev.code})`);
    }
  };

  const activeTab = tabs.find((t) => t.sessionId === activeTabId) ?? null;

  return (
    <div className="relative flex h-dvh w-screen overflow-hidden bg-[#11111b] text-[#cdd6f4]">
      {/* Mobile Backdrop */}
      {isMobile && sidebarOpen && (
        <div
          onClick={() => setSidebarOpen(false)}
          className="fixed inset-0 z-30 bg-black/60 backdrop-blur-xs"
        />
      )}

      {/* Left Host Sidebar (Drawer on Android/Mobile, Docked on Desktop) */}
      {sidebarOpen && (
        <aside
          className={`${
            isMobile ? "fixed inset-y-0 left-0 z-40 w-72 shadow-2xl" : "w-64 shrink-0"
          } flex flex-col border-r border-white/10 bg-[#181825]`}
        >
          <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
            <div className="flex items-center gap-2">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-[#89b4fa] to-[#cba6f7] text-xs font-bold text-[#11111b]">
                L
              </div>
              <span className="text-sm font-semibold tracking-tight">Lazuli Client</span>
            </div>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setModalHost(null)}
                title="새 서버 추가"
                className="rounded-lg bg-[#cba6f7]/15 p-1.5 text-[#cba6f7] hover:bg-[#cba6f7]/25"
              >
                <Plus className="h-4 w-4" />
              </button>
              {isMobile && (
                <button
                  onClick={() => setSidebarOpen(false)}
                  className="rounded-lg p-1.5 text-[#a6adc8] hover:bg-white/10"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>

          <div className="flex-1 space-y-1.5 overflow-y-auto p-3">
            {hosts.length === 0 ? (
              <div className="rounded-xl border border-dashed border-white/10 p-4 text-center text-xs text-[#7f849c]">
                저장된 서버가 없습니다.
                <br />
                우측 상단 <strong>+</strong> 버튼으로 추가하세요.
              </div>
            ) : (
              hosts.map((h) => {
                const jumpSummary = formatJumpSummary(h, hosts);
                const pending = pendingConnects.find((p) => p.host.id === h.id);
                return (
                <div
                  key={h.id}
                  className={`group rounded-xl border bg-[#1e1e2e]/80 p-2.5 transition ${
                    pending
                      ? "border-[#f9e2af]/45"
                      : "border-white/5 hover:border-[#cba6f7]/40"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => handleHostClick(h)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                    >
                      {pending ? (
                        <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#f9e2af]" />
                      ) : (
                        <Server className="h-4 w-4 shrink-0 text-[#89b4fa]" />
                      )}
                      <div className="min-w-0">
                        <div className="flex items-center gap-1 text-xs font-medium text-[#cdd6f4]">
                          <span className="truncate">{h.name}</span>
                          {pending && (
                            <span className="shrink-0 rounded-full bg-[#f9e2af]/15 px-1.5 py-0.5 text-[9px] font-semibold text-[#f9e2af]">
                              연결 중
                            </span>
                          )}
                          {h.save_password && (
                            <Lock
                              className="h-2.5 w-2.5 shrink-0 text-[#a6e3a1]"
                              aria-label="비밀번호 저장됨"
                            />
                          )}
                        </div>
                        <div className="truncate font-mono text-[10px] text-[#7f849c]">
                          {h.username}@{h.host}:{h.ssh_port}
                        </div>
                        {jumpSummary && (
                          <div className="mt-0.5 flex items-center gap-1 truncate text-[10px] text-[#89b4fa]">
                            <Route className="h-2.5 w-2.5 shrink-0" />
                            <span className="truncate">via {jumpSummary}</span>
                          </div>
                        )}
                      </div>
                    </button>
                    <div
                      className={`flex shrink-0 items-center gap-0.5 transition ${
                        isMobile || pending
                          ? "opacity-100"
                          : "opacity-65 group-hover:opacity-100"
                      }`}
                    >
                      {pending ? (
                        <button
                          type="button"
                          onClick={() => void cancelConnectAttempt(pending.attemptId)}
                          title="연결 시도 취소"
                          className="cursor-pointer rounded p-1.5 text-[#f9e2af] hover:bg-[#f9e2af]/15"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => setModalHost(h)}
                            title="서버 설정 수정"
                            className="cursor-pointer rounded p-1.5 text-[#a6adc8] hover:bg-white/10 hover:text-white"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteConfirmHost(h)}
                            title="서버 삭제"
                            className="cursor-pointer rounded p-1.5 text-[#f38ba8] hover:bg-[#f38ba8]/15"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
                );
              })
            )}
          </div>

          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-white/10 px-3 py-2.5">
            <span className="font-mono text-[11px] text-[#7f849c]">
              v{appVersion}
            </span>
            <div className="flex items-center gap-1">
              {updateInfo?.has_update ? (
                <>
                  <button
                    type="button"
                    onClick={() => setShowUpdateModal(true)}
                    className="flex cursor-pointer items-center gap-1 rounded-lg bg-[#cba6f7]/20 px-2 py-1 text-[11px] font-semibold text-[#cba6f7] ring-1 ring-[#cba6f7]/40 transition hover:bg-[#cba6f7]/30"
                  >
                    <Download className="h-3 w-3" />
                    <span>v{updateInfo.latest_version}</span>
                  </button>
                  <button
                    type="button"
                    disabled={checkingUpdate}
                    onClick={() => void checkForUpdate(true)}
                    title="업데이트 다시 확인"
                    className="cursor-pointer rounded-lg p-1 text-[#a6adc8] hover:bg-white/10 hover:text-white disabled:opacity-40"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${checkingUpdate ? "animate-spin" : ""}`} />
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={checkingUpdate}
                  onClick={() => void checkForUpdate(true)}
                  className="flex cursor-pointer items-center gap-1 rounded-lg border border-white/10 bg-[#1e1e2e] px-2.5 py-1 text-[11px] text-[#a6adc8] transition hover:border-[#cba6f7]/40 hover:text-[#cdd6f4] disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${checkingUpdate ? "animate-spin" : ""}`} />
                  <span>{checkingUpdate ? "확인 중..." : "업데이트 확인"}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowSettingsModal(true)}
                title="옵션 (설정)"
                aria-label="옵션"
                className="cursor-pointer rounded-lg border border-white/10 bg-[#1e1e2e] p-1.5 text-[#a6adc8] transition hover:border-[#cba6f7]/40 hover:text-[#cdd6f4]"
              >
                <Settings className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </aside>
      )}

      {/* Main Non-Destructive Multi-Tab Workspace */}
      <main className="flex min-w-0 flex-1 flex-col">
        {/* Top Session Tab & View Switcher Bar */}
        <header className="flex h-11 shrink-0 items-center gap-1.5 border-b border-white/10 bg-[#11111b] px-2">
          <button
            onClick={() => setSidebarOpen((v) => !v)}
            title="서버 목록"
            className="rounded-lg p-1.5 text-[#a6adc8] hover:bg-white/10 hover:text-white"
          >
            <PanelLeft className="h-4 w-4" />
          </button>

          {/* Session Tabs */}
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
            {tabs.map((tab) => {
              const isActive = tab.sessionId === activeTabId;
              return (
                <div
                  key={tab.sessionId}
                  onClick={() => setActiveTabId(tab.sessionId)}
                  className={`flex max-w-[160px] shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border px-2.5 py-1 text-xs transition ${
                    isActive
                      ? "border-[#cba6f7]/45 bg-[#1e1e2e] text-[#cdd6f4]"
                      : "border-transparent bg-transparent text-[#7f849c] hover:bg-white/5"
                  }`}
                >
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      tab.connected ? "bg-[#a6e3a1]" : "bg-[#f38ba8]"
                    }`}
                  />
                  <span className="truncate font-medium">{tab.host.name}</span>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleCloseTab(tab.sessionId);
                    }}
                    className="rounded p-0.5 hover:bg-white/10"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
            {pendingConnects.map((p) => (
              <div
                key={p.attemptId}
                className="flex max-w-[170px] shrink-0 items-center gap-1.5 rounded-xl border border-[#f9e2af]/35 bg-[#f9e2af]/10 px-2.5 py-1 text-xs text-[#f9e2af]"
              >
                <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                <span className="truncate font-medium">{p.host.name}</span>
                <button
                  type="button"
                  onClick={() => void cancelConnectAttempt(p.attemptId)}
                  title="연결 시도 취소"
                  className="cursor-pointer rounded p-0.5 hover:bg-[#f9e2af]/20"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>

          {/* Non-Destructive View Switcher (CLI | RDP | SFTP | Split) */}
          {activeTab && (
            <div className="flex shrink-0 items-center gap-1">
              <div className="hidden items-center gap-1 rounded-lg border border-white/10 bg-[#181825] px-2 py-1 font-mono text-[10px] text-[#a6e3a1] xl:flex">
                <PlugZap className="h-3 w-3" />
                127.0.0.1:{activeTab.localRdpPort}
              </div>

              {(activeTab.viewMode === "cli" ||
                activeTab.viewMode === "split_rdp" ||
                activeTab.viewMode === "split_sftp") && (
                <button
                  onClick={() => setShowCliKeyBar((v) => !v)}
                  title="CLI 특수키 바 토글"
                  className={`rounded-lg border p-1.5 ${
                    showCliKeyBar
                      ? "border-[#cba6f7]/40 bg-[#cba6f7]/15 text-[#cba6f7]"
                      : "border-white/10 text-[#a6adc8]"
                  }`}
                >
                  <Keyboard className="h-3.5 w-3.5" />
                </button>
              )}

              <div className="flex items-center rounded-xl border border-white/10 bg-[#181825] p-0.5 text-[11px]">
                <button
                  onClick={() => setTabViewMode(activeTab.sessionId, "cli")}
                  className={`flex items-center gap-1 rounded-lg px-2 py-1 ${
                    activeTab.viewMode === "cli"
                      ? "bg-[#cba6f7]/25 font-semibold text-[#cba6f7]"
                      : "text-[#a6adc8] hover:text-white"
                  }`}
                >
                  <TerminalIcon className="h-3.5 w-3.5" />
                  <span>CLI</span>
                </button>
                <button
                  onClick={() => setTabViewMode(activeTab.sessionId, "rdp")}
                  className={`flex items-center gap-1 rounded-lg px-2 py-1 ${
                    activeTab.viewMode === "rdp"
                      ? "bg-[#a6e3a1]/25 font-semibold text-[#a6e3a1]"
                      : "text-[#a6adc8] hover:text-white"
                  }`}
                >
                  <Monitor className="h-3.5 w-3.5" />
                  <span>RDP</span>
                </button>
                <button
                  onClick={() => setTabViewMode(activeTab.sessionId, "sftp")}
                  className={`flex items-center gap-1 rounded-lg px-2 py-1 ${
                    activeTab.viewMode === "sftp"
                      ? "bg-[#89b4fa]/25 font-semibold text-[#89b4fa]"
                      : "text-[#a6adc8] hover:text-white"
                  }`}
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  <span>SFTP</span>
                </button>
                <button
                  onClick={() =>
                    setTabViewMode(
                      activeTab.sessionId,
                      activeTab.viewMode === "split_rdp" ? "split_sftp" : "split_rdp"
                    )
                  }
                  title="데스크톱 분할 뷰 토글 (CLI+RDP / CLI+SFTP)"
                  className={`hidden items-center gap-1 rounded-lg px-2 py-1 lg:flex ${
                    activeTab.viewMode === "split_rdp" || activeTab.viewMode === "split_sftp"
                      ? "bg-[#f9e2af]/20 font-semibold text-[#f9e2af]"
                      : "text-[#a6adc8] hover:text-white"
                  }`}
                >
                  <Columns2 className="h-3.5 w-3.5" />
                  <span>
                    {activeTab.viewMode === "split_sftp" ? "CLI+SFTP" : "CLI+RDP"}
                  </span>
                </button>
              </div>
            </div>
          )}

          {updateInfo?.has_update ? (
            <button
              type="button"
              onClick={() => setShowUpdateModal(true)}
              title={`새 버전 v${updateInfo.latest_version} 업데이트`}
              className="flex shrink-0 cursor-pointer items-center gap-1 rounded-xl border border-[#cba6f7]/45 bg-[#cba6f7]/20 px-2.5 py-1 text-[11px] font-semibold text-[#cba6f7] transition hover:bg-[#cba6f7]/30"
            >
              <Download className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">v{updateInfo.latest_version}</span>
            </button>
          ) : (
            !sidebarOpen && (
              <button
                type="button"
                disabled={checkingUpdate}
                onClick={() => void checkForUpdate(true)}
                title="업데이트 확인"
                className="shrink-0 cursor-pointer rounded-lg border border-white/10 bg-[#181825] p-1.5 text-[#a6adc8] hover:text-white disabled:opacity-40"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${checkingUpdate ? "animate-spin" : ""}`} />
              </button>
            )
          )}
          {!sidebarOpen && (
            <button
              type="button"
              onClick={() => setShowSettingsModal(true)}
              title="옵션 (설정)"
              aria-label="옵션"
              className="shrink-0 cursor-pointer rounded-lg border border-white/10 bg-[#181825] p-1.5 text-[#a6adc8] hover:text-white"
            >
              <Settings className="h-3.5 w-3.5" />
            </button>
          )}
        </header>

        {/* Session Content Area — CLI and Embedded RDP stay mounted across tab switches! */}
        <div className="relative min-h-0 flex-1 overflow-hidden">
          {tabs.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-[#7f849c]">
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-[#89b4fa]/20 to-[#cba6f7]/20 text-[#cba6f7]">
                <Monitor className="h-7 w-7" />
              </div>
              <div className="text-sm font-medium text-[#cdd6f4]">
                Lazuli 올인원 워크스페이스 (SSH · SFTP · 내장 RDP)
              </div>
              <p className="max-w-sm text-xs leading-relaxed">
                서버 목록에서 접속하거나 새 서버를 추가하면 SSH CLI, SFTP 파일 탐색기, 그리고 <strong>내장 IronRDP 그래픽 탭</strong>을 한 앱에서 즉시 전환할 수 있습니다.
              </p>
              <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                {!sidebarOpen && (
                  <button
                    type="button"
                    onClick={() => setSidebarOpen(true)}
                    className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-white/15 bg-[#1e1e2e] px-4 py-2 text-xs font-medium text-[#cdd6f4] transition hover:border-[#cba6f7]/40 hover:bg-[#252538] active:scale-[0.98]"
                  >
                    <PanelLeft className="h-3.5 w-3.5 text-[#89b4fa]" />
                    <span>서버 목록 열기</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setModalHost(null)}
                  className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-[#cba6f7] px-4 py-2 text-xs font-semibold text-[#11111b] transition hover:bg-[#b4befe] active:scale-[0.98]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>새 서버 추가</span>
                </button>
              </div>
            </div>
          ) : (
            tabs.map((tab) => {
              const isActive = tab.sessionId === activeTabId;
              const isSplit =
                tab.viewMode === "split_rdp" || tab.viewMode === "split_sftp";
              const showCli = tab.viewMode === "cli" || isSplit;
              const showRdp = tab.viewMode === "rdp" || tab.viewMode === "split_rdp";
              const showSftp = tab.viewMode === "sftp" || tab.viewMode === "split_sftp";

              return (
                <div
                  key={tab.sessionId}
                  className={`absolute inset-0 flex ${isActive ? "" : "hidden"}`}
                >
                  {/* SSH CLI Pane (never unmounted!) */}
                  <div
                    className={`h-full min-w-0 ${
                      isSplit ? "w-5/12 border-r border-white/10" : "w-full"
                    } ${showCli ? "" : "hidden"}`}
                  >
                    <TerminalView
                      sessionId={tab.sessionId}
                      visible={isActive && showCli}
                      showKeyBar={showCliKeyBar}
                      settings={appSettings}
                      onOscEvent={(ev) => handleOscEvent(tab.sessionId, ev)}
                      onSessionClosed={() =>
                        setTabs((prev) =>
                          prev.map((t) =>
                            t.sessionId === tab.sessionId
                              ? { ...t, connected: false }
                              : t
                          )
                        )
                      }
                    />
                  </div>

                  {/* Embedded IronRDP Pane (stays mounted once launched so switching CLI <-> RDP is instant!) */}
                  {tab.rdpLaunched && (
                    <div
                      className={`h-full min-w-0 ${
                        isSplit ? "w-7/12" : "w-full"
                      } ${showRdp ? "" : "hidden"}`}
                    >
                      <RdpCanvasView
                        sessionId={tab.sessionId}
                        hasCachedPassword={tab.hasRdpPassword}
                        connectTrigger={tab.rdpConnectTrigger}
                        visible={isActive && showRdp}
                        isMobile={isMobile}
                        onLaunchExternal={() =>
                          launchExternalOsRdp(tab.sessionId, tab.activeApp ?? undefined)
                        }
                        onRdpClosed={(reason) => {
                          showToast(`RDP 연결 종료: ${reason}`);
                        }}
                      />
                    </div>
                  )}

                  {/* SFTP File Browser Pane (stays mounted once opened so cwd & transfers persist across view/tab switches) */}
                  {tab.sftpLaunched && (
                    <div
                      className={`h-full min-w-0 ${
                        isSplit ? "w-7/12" : "w-full"
                      } ${showSftp ? "" : "hidden"}`}
                    >
                      <SftpBrowser
                        sessionId={tab.sessionId}
                        visible={isActive && showSftp}
                        showHidden={appSettings.sftp_show_hidden}
                        onToggleShowHidden={() =>
                          handleUpdateSettings({
                            ...appSettings,
                            sftp_show_hidden: !appSettings.sftp_show_hidden,
                          })
                        }
                      />
                    </div>
                  )}
                </div>
              );
            })
          )}

          {toast && (
            <div className="pointer-events-none absolute bottom-14 right-3 left-3 sm:left-auto sm:bottom-4 sm:max-w-sm z-40 rounded-xl border border-[#cba6f7]/40 bg-[#1e1e2e]/95 px-4 py-2.5 text-xs text-[#cdd6f4] shadow-xl backdrop-blur-md">
              {toast}
            </div>
          )}
        </div>
      </main>

      {modalHost !== undefined && (
        <HostModal
          initial={modalHost}
          allHosts={hosts}
          onClose={() => setModalHost(undefined)}
          onSave={handleSaveHost}
        />
      )}

      {authPromptHost && (
        <ConnectAuthModal
          key={authPromptHost.id}
          host={authPromptHost}
          jumpHops={authPromptHops}
          connecting={modalAttemptId !== null}
          errorMessage={authPromptError}
          onCancel={() => {
            if (modalAttemptIdRef.current) {
              void cancelConnectAttempt(modalAttemptIdRef.current);
            } else {
              clearAuthModal();
            }
          }}
          onBackground={modalAttemptId ? detachModalToBackground : undefined}
          onSubmit={handleConnectSubmit}
        />
      )}

      {deleteConfirmHost && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs">
          <div className="w-full max-w-xs rounded-2xl border border-white/10 bg-[#181825] p-5 shadow-2xl">
            <h3 className="text-sm font-semibold text-[#cdd6f4]">서버 프로필 삭제</h3>
            <p className="mt-2 text-xs leading-relaxed text-[#a6adc8]">
              <strong className="text-[#f38ba8]">{deleteConfirmHost.name}</strong>{" "}
              ({deleteConfirmHost.username}@{deleteConfirmHost.host}) 항목을 삭제하시겠습니까?
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteConfirmHost(null)}
                className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-[#bac2de] hover:bg-white/5"
              >
                취소
              </button>
              <button
                type="button"
                onClick={async () => {
                  const target = deleteConfirmHost;
                  setDeleteConfirmHost(null);
                  await handleDeleteHost(target.id);
                  showToast(`서버 '${target.name}' 삭제됨`);
                }}
                className="rounded-lg bg-[#f38ba8] px-3 py-1.5 text-xs font-semibold text-[#11111b] hover:opacity-90"
              >
                삭제
              </button>
            </div>
          </div>
        </div>
      )}

      {showUpdateModal && updateInfo && (
        <UpdateModal
          info={updateInfo}
          onClose={() => setShowUpdateModal(false)}
          onNotify={showToast}
        />
      )}

      {showSettingsModal && (
        <SettingsModal
          settings={appSettings}
          onUpdate={handleUpdateSettings}
          onClose={() => setShowSettingsModal(false)}
        />
      )}
    </div>
  );
}

export default App;
