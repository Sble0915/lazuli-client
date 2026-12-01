import { useEffect, useState } from "react";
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
} from "lucide-react";
import { HostModal } from "./components/HostModal";
import { TerminalView } from "./components/TerminalView";
import { SftpBrowser } from "./components/SftpBrowser";
import type {
  ConnectResponse,
  HostProfile,
  OscLazuliEvent,
  SessionTab,
  ViewMode,
} from "./types/protocol";

export function App() {
  const [hosts, setHosts] = useState<HostProfile[]>([]);
  const [tabs, setTabs] = useState<SessionTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [modalHost, setModalHost] = useState<HostProfile | null | undefined>(undefined);
  const [toast, setToast] = useState<string | null>(null);
  const [connectingHostId, setConnectingHostId] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 4000);
  };

  useEffect(() => {
    invoke<HostProfile[]>("hosts_list")
      .then(setHosts)
      .catch(() => {});
  }, []);

  const handleSaveHost = async (profile: HostProfile) => {
    const updated = await invoke<HostProfile[]>("hosts_save", { profile });
    setHosts(updated);
    showToast(`서버 '${profile.name}' 저장됨`);
  };

  const handleDeleteHost = async (hostId: string) => {
    const updated = await invoke<HostProfile[]>("hosts_delete", { hostId });
    setHosts(updated);
  };

  const handleConnect = async (host: HostProfile) => {
    let password: string | null = null;
    let passphrase: string | null = null;

    if (host.auth_mode === "password") {
      password = window.prompt(`${host.username}@${host.host} 비밀번호를 입력하세요:`);
      if (password === null) return;
    } else {
      passphrase =
        window.prompt(`SSH 키 암호(없으면 Enter):`) || null;
    }

    setConnectingHostId(host.id);
    try {
      const res = await invoke<ConnectResponse>("ssh_connect", {
        req: {
          host_id: host.id,
          host: host.host,
          ssh_port: host.ssh_port,
          rdp_port: host.rdp_port,
          username: host.username,
          auth_mode: host.auth_mode,
          password,
          key_path: host.key_path ?? null,
          passphrase,
          cols: 120,
          rows: 34,
        },
      });

      const newTab: SessionTab = {
        sessionId: res.session_id,
        host,
        localRdpPort: res.local_rdp_port,
        remoteRdpPort: res.remote_rdp_port,
        viewMode: "cli",
        connected: true,
        activeApp: null,
      };
      setTabs((prev) => [...prev, newTab]);
      setActiveTabId(res.session_id);
      showToast(`연결 완료 · RDP 터널 127.0.0.1:${res.local_rdp_port} 자동 활성화`);
    } catch (err) {
      showToast(`연결 실패: ${String(err)}`);
    } finally {
      setConnectingHostId(null);
    }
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
      prev.map((t) => (t.sessionId === sessionId ? { ...t, viewMode } : t))
    );
  };

  const launchRdp = async (sessionId: string, title?: string) => {
    try {
      await invoke<string>("rdp_launch", {
        sessionId,
        title: title ?? null,
        width: 1440,
        height: 900,
      });
      showToast(
        title
          ? `단일 앱 RDP 실행됨 (${title}) — CLI 세션은 그대로 유지됩니다.`
          : "Desktop RDP 실행됨 — CLI 세션은 그대로 유지됩니다."
      );
    } catch (err) {
      showToast(`RDP 실행 오류: ${String(err)}`);
    }
  };

  const handleOscEvent = (sessionId: string, ev: OscLazuliEvent) => {
    if (ev.type === "ready") {
      setTabs((prev) =>
        prev.map((t) =>
          t.sessionId === sessionId ? { ...t, activeApp: ev.app } : t
        )
      );
      launchRdp(sessionId, ev.app);
    } else if (ev.type === "closed") {
      setTabs((prev) =>
        prev.map((t) =>
          t.sessionId === sessionId ? { ...t, activeApp: null } : t
        )
      );
      showToast(`단일 앱 세션 종료됨 (exit code ${ev.code})`);
    }
  };

  const handleOpenInRemoteGui = async (sessionId: string, remotePath: string) => {
    const escaped = remotePath.replace(/'/g, "'\\''");
    await invoke("ssh_write", {
      sessionId,
      data: `lazuli-app xdg-open '${escaped}'\r`,
    }).catch(() => {});
    showToast(`원격 GUI 앱 예약 전송: ${remotePath}`);
  };

  const activeTab = tabs.find((t) => t.sessionId === activeTabId) ?? null;

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#11111b] text-[#cdd6f4]">
      {/* Left Host Sidebar */}
      {sidebarOpen && (
        <aside className="flex w-64 shrink-0 flex-col border-r border-white/10 bg-[#181825]/90">
          <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
            <div className="flex items-center gap-2">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-[#89b4fa] to-[#cba6f7] text-xs font-bold text-[#11111b]">
                L
              </div>
              <span className="text-sm font-semibold tracking-tight">Lazuli Client</span>
            </div>
            <button
              onClick={() => setModalHost(null)}
              title="새 서버 추가"
              className="rounded-lg bg-[#cba6f7]/15 p-1.5 text-[#cba6f7] hover:bg-[#cba6f7]/25"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 space-y-1.5 overflow-y-auto p-3">
            {hosts.length === 0 ? (
              <div className="rounded-xl border border-dashed border-white/10 p-4 text-center text-xs text-[#7f849c]">
                저장된 서버가 없습니다.
                <br />
                우측 상단 <strong>+</strong> 버튼으로 추가하세요.
              </div>
            ) : (
              hosts.map((h) => (
                <div
                  key={h.id}
                  className="group rounded-xl border border-white/5 bg-[#1e1e2e]/70 p-2.5 transition hover:border-[#cba6f7]/40"
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      disabled={connectingHostId === h.id}
                      onClick={() => handleConnect(h)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <Server className="h-4 w-4 shrink-0 text-[#89b4fa]" />
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium text-[#cdd6f4]">
                          {h.name}
                        </div>
                        <div className="truncate font-mono text-[10px] text-[#7f849c]">
                          {h.username}@{h.host}:{h.ssh_port}
                        </div>
                      </div>
                    </button>
                    <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover:opacity-100">
                      <button
                        onClick={() => setModalHost(h)}
                        className="rounded p-1 text-[#a6adc8] hover:bg-white/10"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button
                        onClick={() => handleDeleteHost(h.id)}
                        className="rounded p-1 text-[#f38ba8] hover:bg-white/10"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </aside>
      )}

      {/* Main Multi-Tab Workspace */}
      <main className="flex min-w-0 flex-1 flex-col">
        {/* Top Tab & Action Bar */}
        <header className="flex h-11 shrink-0 items-center gap-2 border-b border-white/10 bg-[#11111b] px-2.5">
          <button
            onClick={() => setSidebarOpen((v) => !v)}
            title="사이드바 토글"
            className="rounded-lg p-1.5 text-[#a6adc8] hover:bg-white/10 hover:text-white"
          >
            <PanelLeft className="h-4 w-4" />
          </button>

          {/* Non-destructive Multi-Tab Strip */}
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
            {tabs.map((tab) => {
              const isActive = tab.sessionId === activeTabId;
              return (
                <div
                  key={tab.sessionId}
                  onClick={() => setActiveTabId(tab.sessionId)}
                  className={`flex max-w-[200px] cursor-pointer items-center gap-2 rounded-xl border px-3 py-1.5 text-xs transition ${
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
          </div>

          {/* Active Session Controls */}
          {activeTab && (
            <div className="flex shrink-0 items-center gap-1.5">
              <div className="hidden items-center gap-1 rounded-lg border border-white/10 bg-[#181825] px-2 py-1 font-mono text-[10px] text-[#a6e3a1] md:flex">
                <PlugZap className="h-3 w-3" />
                127.0.0.1:{activeTab.localRdpPort}
              </div>

              <div className="flex items-center rounded-xl border border-white/10 bg-[#181825] p-0.5 text-[11px]">
                <button
                  onClick={() => setTabViewMode(activeTab.sessionId, "cli")}
                  className={`flex items-center gap-1 rounded-lg px-2 py-1 ${
                    activeTab.viewMode === "cli"
                      ? "bg-[#cba6f7]/20 text-[#cba6f7]"
                      : "text-[#a6adc8] hover:text-white"
                  }`}
                >
                  <TerminalIcon className="h-3.5 w-3.5" /> CLI
                </button>
                <button
                  onClick={() => setTabViewMode(activeTab.sessionId, "sftp")}
                  className={`flex items-center gap-1 rounded-lg px-2 py-1 ${
                    activeTab.viewMode === "sftp"
                      ? "bg-[#89b4fa]/20 text-[#89b4fa]"
                      : "text-[#a6adc8] hover:text-white"
                  }`}
                >
                  <FolderOpen className="h-3.5 w-3.5" /> SFTP
                </button>
                <button
                  onClick={() => setTabViewMode(activeTab.sessionId, "split")}
                  title="데스크톱 분할 뷰 (CLI + SFTP)"
                  className={`hidden items-center gap-1 rounded-lg px-2 py-1 sm:flex ${
                    activeTab.viewMode === "split"
                      ? "bg-[#a6e3a1]/20 text-[#a6e3a1]"
                      : "text-[#a6adc8] hover:text-white"
                  }`}
                >
                  <Columns2 className="h-3.5 w-3.5" /> 분할
                </button>
              </div>

              <button
                onClick={() => launchRdp(activeTab.sessionId)}
                className="flex items-center gap-1.5 rounded-xl bg-[#cba6f7] px-3 py-1.5 text-xs font-semibold text-[#11111b] transition hover:bg-[#b4befe]"
              >
                <Monitor className="h-3.5 w-3.5" /> Desktop RDP
              </button>
            </div>
          )}
        </header>

        {/* Session Content Area (All tabs stay mounted to preserve CLI buffers!) */}
        <div className="relative flex-1 overflow-hidden">
          {tabs.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-[#7f849c]">
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-[#89b4fa]/20 to-[#cba6f7]/20 text-[#cba6f7]">
                <TerminalIcon className="h-7 w-7" />
              </div>
              <div className="text-sm font-medium text-[#cdd6f4]">
                Lazuli SSH · SFTP · RDP 워크스페이스
              </div>
              <p className="max-w-sm text-xs leading-relaxed">
                좌측에서 서버에 연결하면 백그라운드 RDP 터널이 자동으로 열립니다.
                <br />
                CLI에서 <code className="rounded bg-white/10 px-1 text-[#cba6f7]">lazuli-app &lt;앱&gt;</code>을 입력하거나 상단 <strong>Desktop RDP</strong> 버튼을 눌러 바로 GUI를 실행하세요.
              </p>
            </div>
          ) : (
            tabs.map((tab) => {
              const isActive = tab.sessionId === activeTabId;
              const showCli = tab.viewMode === "cli" || tab.viewMode === "split";
              const showSftp = tab.viewMode === "sftp" || tab.viewMode === "split";

              return (
                <div
                  key={tab.sessionId}
                  className={`absolute inset-0 flex ${isActive ? "" : "hidden"}`}
                >
                  <div
                    className={`h-full min-w-0 ${
                      tab.viewMode === "split" ? "w-1/2 border-r border-white/10" : "w-full"
                    } ${showCli ? "" : "hidden"}`}
                  >
                    <TerminalView
                      sessionId={tab.sessionId}
                      visible={isActive && showCli}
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
                  {showSftp && (
                    <div
                      className={`h-full min-w-0 ${
                        tab.viewMode === "split" ? "w-1/2" : "w-full"
                      }`}
                    >
                      <SftpBrowser
                        sessionId={tab.sessionId}
                        onOpenInRemoteGui={(path) =>
                          handleOpenInRemoteGui(tab.sessionId, path)
                        }
                      />
                    </div>
                  )}
                </div>
              );
            })
          )}

          {/* Non-intrusive Toast */}
          {toast && (
            <div className="pointer-events-none absolute bottom-4 right-4 z-40 rounded-xl border border-[#cba6f7]/40 bg-[#1e1e2e]/95 px-4 py-2.5 text-xs text-[#cdd6f4] shadow-xl backdrop-blur-md">
              {toast}
            </div>
          )}
        </div>
      </main>

      {modalHost !== undefined && (
        <HostModal
          initial={modalHost}
          onClose={() => setModalHost(undefined)}
          onSave={handleSaveHost}
        />
      )}
    </div>
  );
}

export default App;
