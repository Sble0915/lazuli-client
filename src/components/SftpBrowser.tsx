import React, { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  Folder,
  File,
  RefreshCw,
  Upload,
  Download,
  FolderPlus,
  Trash2,
  ArrowUp,
  Eye,
  EyeOff,
  ExternalLink,
} from "lucide-react";
import type {
  SftpEntry,
  SftpListResponse,
  SftpTransferProgress,
} from "../types/protocol";

interface SftpBrowserProps {
  sessionId: string;
  onOpenInRemoteGui: (remotePath: string) => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export const SftpBrowser: React.FC<SftpBrowserProps> = ({
  sessionId,
  onOpenInRemoteGui,
}) => {
  const [cwd, setCwd] = useState(".");
  const [entries, setEntries] = useState<SftpEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [transfer, setTransfer] = useState<SftpTransferProgress | null>(null);

  const loadDir = useCallback(
    async (targetPath: string) => {
      setLoading(true);
      setError(null);
      try {
        const res = await invoke<SftpListResponse>("sftp_list", {
          sessionId,
          path: targetPath,
        });
        setCwd(res.path);
        setEntries(res.entries);
      } catch (err) {
        setError(String(err));
      } finally {
        setLoading(false);
      }
    },
    [sessionId]
  );

  useEffect(() => {
    loadDir(".");
  }, [loadDir]);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    listen<SftpTransferProgress>("sftp-progress", (ev) => {
      setTransfer(ev.payload);
      if (ev.payload.done) {
        window.setTimeout(() => setTransfer(null), 1800);
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, []);

  const handleGoUp = () => {
    if (cwd === "/") return;
    const parent = cwd.replace(/\/+$/, "").split("/").slice(0, -1).join("/") || "/";
    loadDir(parent);
  };

  const handleUpload = async () => {
    const selected = await open({ multiple: false });
    if (!selected || Array.isArray(selected)) return;
    const filename = selected.split(/[\\/]/).pop() || "upload.bin";
    const remotePath = cwd === "/" ? `/${filename}` : `${cwd.replace(/\/+$/, "")}/${filename}`;
    try {
      await invoke("sftp_upload", {
        sessionId,
        localPath: selected,
        remotePath,
      });
      loadDir(cwd);
    } catch (err) {
      setError(String(err));
    }
  };

  const handleDownload = async (entry: SftpEntry) => {
    const dest = await save({ defaultPath: entry.name });
    if (!dest) return;
    try {
      await invoke("sftp_download", {
        sessionId,
        remotePath: entry.path,
        localPath: dest,
      });
    } catch (err) {
      setError(String(err));
    }
  };

  const handleMkdir = async () => {
    const name = window.prompt("새 폴더 이름을 입력하세요:");
    if (!name || !name.trim()) return;
    const remotePath =
      cwd === "/" ? `/${name.trim()}` : `${cwd.replace(/\/+$/, "")}/${name.trim()}`;
    try {
      await invoke("sftp_mkdir", { sessionId, path: remotePath });
      loadDir(cwd);
    } catch (err) {
      setError(String(err));
    }
  };

  const handleDelete = async (entry: SftpEntry) => {
    if (!window.confirm(`'${entry.name}' 항목을 삭제하시겠습니까?`)) return;
    try {
      await invoke("sftp_delete", {
        sessionId,
        path: entry.path,
        isDir: entry.is_dir,
      });
      loadDir(cwd);
    } catch (err) {
      setError(String(err));
    }
  };

  const visibleEntries = showHidden
    ? entries
    : entries.filter((e) => !e.name.startsWith("."));

  const pct =
    transfer && transfer.total > 0
      ? Math.min(100, Math.round((transfer.transferred / transfer.total) * 100))
      : 0;

  return (
    <div className="flex h-full flex-col bg-[#181825] text-xs text-[#cdd6f4]">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-white/10 bg-[#11111b]/80 px-3 py-2">
        <button
          onClick={handleGoUp}
          title="상위 폴더"
          className="rounded-lg border border-white/10 bg-[#1e1e2e] p-1.5 hover:border-[#cba6f7]/50"
        >
          <ArrowUp className="h-3.5 w-3.5" />
        </button>
        <div className="min-w-0 flex-1 truncate rounded-lg border border-white/10 bg-[#181825] px-2.5 py-1.5 font-mono text-[11px] text-[#bac2de]">
          {cwd}
        </div>
        <button
          onClick={() => setShowHidden((v) => !v)}
          title={showHidden ? "숨김 파일 숨기기" : "숨김 파일 표시"}
          className="rounded-lg border border-white/10 bg-[#1e1e2e] p-1.5 hover:border-[#cba6f7]/50"
        >
          {showHidden ? <Eye className="h-3.5 w-3.5 text-[#cba6f7]" /> : <EyeOff className="h-3.5 w-3.5" />}
        </button>
        <button
          onClick={handleMkdir}
          title="새 폴더"
          className="rounded-lg border border-white/10 bg-[#1e1e2e] p-1.5 hover:border-[#cba6f7]/50"
        >
          <FolderPlus className="h-3.5 w-3.5" />
        </button>
        <button
          onClick={handleUpload}
          className="flex items-center gap-1 rounded-lg bg-[#89b4fa]/20 px-2.5 py-1.5 font-medium text-[#89b4fa] hover:bg-[#89b4fa]/30"
        >
          <Upload className="h-3.5 w-3.5" /> 업로드
        </button>
        <button
          onClick={() => loadDir(cwd)}
          title="새로고침"
          className="rounded-lg border border-white/10 bg-[#1e1e2e] p-1.5 hover:border-[#cba6f7]/50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
        </button>
      </div>

      {/* Transfer Progress Bar */}
      {transfer && (
        <div className="border-b border-white/10 bg-[#1e1e2e] px-3 py-2">
          <div className="mb-1 flex items-center justify-between text-[11px]">
            <span className="truncate text-[#cba6f7]">
              {transfer.direction === "upload" ? "업로드 중" : "다운로드 중"}: {transfer.filename}
            </span>
            <span className="font-mono text-[#a6adc8]">{pct}%</span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#11111b]">
            <div
              className="h-full rounded-full bg-[#cba6f7] transition-all"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      )}

      {error && (
        <div className="border-b border-[#f38ba8]/30 bg-[#f38ba8]/10 px-3 py-2 text-[#f38ba8]">
          {error}
        </div>
      )}

      {/* File List */}
      <div className="flex-1 overflow-y-auto p-1.5">
        {visibleEntries.length === 0 && !loading ? (
          <div className="flex h-32 items-center justify-center text-[#6c7086]">
            빈 디렉터리입니다.
          </div>
        ) : (
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-white/5 text-[11px] text-[#7f849c]">
                <th className="px-2 py-1.5 font-medium">이름</th>
                <th className="w-24 px-2 py-1.5 text-right font-medium">크기</th>
                <th className="w-24 px-2 py-1.5 text-right font-medium">작업</th>
              </tr>
            </thead>
            <tbody>
              {visibleEntries.map((entry) => (
                <tr
                  key={entry.path}
                  onDoubleClick={() => entry.is_dir && loadDir(entry.path)}
                  className="group rounded-lg hover:bg-white/5"
                >
                  <td className="px-2 py-1.5">
                    <button
                      onClick={() => entry.is_dir && loadDir(entry.path)}
                      className="flex w-full items-center gap-2 text-left"
                    >
                      {entry.is_dir ? (
                        <Folder className="h-4 w-4 shrink-0 text-[#89b4fa]" />
                      ) : (
                        <File className="h-4 w-4 shrink-0 text-[#a6adc8]" />
                      )}
                      <span className="truncate">{entry.name}</span>
                    </button>
                  </td>
                  <td className="px-2 py-1.5 text-right font-mono text-[11px] text-[#7f849c]">
                    {entry.is_dir ? "—" : formatBytes(entry.size)}
                  </td>
                  <td className="px-2 py-1.5 text-right">
                    <div className="flex items-center justify-end gap-1 opacity-75 group-hover:opacity-100">
                      {!entry.is_dir && (
                        <>
                          <button
                            onClick={() => onOpenInRemoteGui(entry.path)}
                            title="원격 단일 앱 RDP로 열기 (lazuli-app xdg-open)"
                            className="rounded p-1 text-[#a6e3a1] hover:bg-white/10"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                          </button>
                          <button
                            onClick={() => handleDownload(entry)}
                            title="다운로드"
                            className="rounded p-1 text-[#89b4fa] hover:bg-white/10"
                          >
                            <Download className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                      <button
                        onClick={() => handleDelete(entry)}
                        title="삭제"
                        className="rounded p-1 text-[#f38ba8] hover:bg-white/10"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};
