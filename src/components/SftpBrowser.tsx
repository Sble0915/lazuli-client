import React, { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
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
  CheckCircle2,
} from "lucide-react";
import type {
  SftpEntry,
  SftpListResponse,
  SftpTransferProgress,
} from "../types/protocol";

interface SftpBrowserProps {
  sessionId: string;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export const SftpBrowser: React.FC<SftpBrowserProps> = ({ sessionId }) => {
  const [cwd, setCwd] = useState(".");
  const cwdRef = useRef(".");
  cwdRef.current = cwd;
  const [entries, setEntries] = useState<SftpEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [transfer, setTransfer] = useState<SftpTransferProgress | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SftpEntry | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const transferTimerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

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
      if (transferTimerRef.current !== null) {
        window.clearTimeout(transferTimerRef.current);
        transferTimerRef.current = null;
      }
      setTransfer(ev.payload);
      if (ev.payload.done) {
        transferTimerRef.current = window.setTimeout(() => {
          setTransfer(null);
          transferTimerRef.current = null;
        }, 1200);
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (transferTimerRef.current !== null) {
        window.clearTimeout(transferTimerRef.current);
      }
      unlisten?.();
    };
  }, []);

  // Native OS file drag-and-drop upload for Windows & macOS
  useEffect(() => {
    if (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) return;

    let cancelled = false;
    let unlistenDrop: (() => void) | null = null;

    getCurrentWebview()
      .onDragDropEvent(async (event) => {
        const payload = event.payload;
        if (payload.type === "enter" || payload.type === "over") {
          setIsDragging(true);
        } else if (payload.type === "leave") {
          setIsDragging(false);
        } else if (payload.type === "drop") {
          setIsDragging(false);
          const paths = payload.paths ?? [];
          if (paths.length === 0) return;

          setError(null);
          const baseDir = cwdRef.current;
          const errors: string[] = [];
          for (const localPath of paths) {
            const filename = localPath.split(/[\\/]/).pop() || "upload.bin";
            const remotePath =
              baseDir === "/"
                ? `/${filename}`
                : `${baseDir.replace(/\/+$/, "")}/${filename}`;
            try {
              await invoke("sftp_upload", {
                sessionId,
                localPath,
                remotePath,
              });
            } catch (err) {
              errors.push(`${filename}: ${String(err)}`);
            }
          }
          if (errors.length > 0) {
            setError(`일부 파일 업로드 실패 — ${errors.join(" / ")}`);
          }
          loadDir(baseDir);
        }
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlistenDrop = fn;
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      unlistenDrop?.();
    };
  }, [sessionId, loadDir]);

  const handleGoUp = () => {
    if (cwd === "/") return;
    const parent = cwd.replace(/\/+$/, "").split("/").slice(0, -1).join("/") || "/";
    loadDir(parent);
  };

  const arrayBufferToBase64 = (buf: ArrayBuffer): string => {
    const bytes = new Uint8Array(buf);
    const chunkSize = 0x8000;
    let binary = "";
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  };

  const handleWebFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setError(null);
    const filename = file.name || "upload.bin";
    const remotePath = cwd === "/" ? `/${filename}` : `${cwd.replace(/\/+$/, "")}/${filename}`;
    try {
      const buf = await file.arrayBuffer();
      const dataB64 = arrayBufferToBase64(buf);
      await invoke("sftp_upload_bytes", {
        sessionId,
        filename,
        remotePath,
        dataB64,
      });
      loadDir(cwd);
    } catch (err) {
      setError(String(err));
    }
  };

  const handleUpload = async () => {
    // On Android/iOS, native file dialog returns SAF content:// URIs which cannot be opened as POSIX paths
    if (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) {
      fileInputRef.current?.click();
      return;
    }

    const selected = await open({ multiple: false });
    if (!selected || Array.isArray(selected)) return;
    if (selected.startsWith("content://")) {
      fileInputRef.current?.click();
      return;
    }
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

  const handleConfirmMkdir = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newFolderName.trim();
    if (!trimmed) return;
    const remotePath =
      cwd === "/" ? `/${trimmed}` : `${cwd.replace(/\/+$/, "")}/${trimmed}`;
    try {
      await invoke("sftp_mkdir", { sessionId, path: remotePath });
      setMkdirOpen(false);
      setNewFolderName("");
      loadDir(cwd);
    } catch (err) {
      setError(String(err));
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await invoke("sftp_delete", {
        sessionId,
        path: deleteTarget.path,
        isDir: deleteTarget.is_dir,
      });
      setDeleteTarget(null);
      loadDir(cwd);
    } catch (err) {
      setError(String(err));
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  };

  const visibleEntries = showHidden
    ? entries
    : entries.filter((e) => !e.name.startsWith("."));

  const pct =
    transfer && transfer.done
      ? 100
      : transfer && transfer.total > 0
      ? Math.min(100, Math.round((transfer.transferred / transfer.total) * 100))
      : 0;

  return (
    <div className="relative flex h-full flex-col bg-[#181825] text-xs text-[#cdd6f4]">
      <input
        ref={fileInputRef}
        type="file"
        onChange={handleWebFileUpload}
        className="hidden"
      />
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
          onClick={() => {
            setNewFolderName("");
            setMkdirOpen(true);
          }}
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
            <span
              className={`flex items-center gap-1.5 truncate ${
                transfer.done ? "text-[#a6e3a1]" : "text-[#cba6f7]"
              }`}
            >
              {transfer.done && <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />}
              {transfer.direction === "upload"
                ? transfer.done
                  ? "업로드 완료"
                  : "업로드 중"
                : transfer.done
                ? "다운로드 완료"
                : "다운로드 중"}
              : {transfer.filename}
            </span>
            <span className="font-mono text-[#a6adc8]">{pct}%</span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#11111b]">
            <div
              className={`h-full rounded-full transition-all ${
                transfer.done ? "bg-[#a6e3a1]" : "bg-[#cba6f7]"
              }`}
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
                        <button
                          onClick={() => handleDownload(entry)}
                          title="다운로드"
                          className="rounded p-1 text-[#89b4fa] hover:bg-white/10"
                        >
                          <Download className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button
                        onClick={() => setDeleteTarget(entry)}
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

      {/* Drag & Drop Upload Overlay (Windows / macOS) */}
      {isDragging && (
        <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 border-2 border-dashed border-[#89b4fa] bg-[#11111b]/85 backdrop-blur-xs">
          <Upload className="h-8 w-8 text-[#89b4fa]" />
          <div className="text-sm font-semibold text-[#cdd6f4]">
            여기에 파일을 놓아 업로드
          </div>
          <div className="font-mono text-[11px] text-[#a6adc8]">{cwd}</div>
        </div>
      )}

      {/* Delete Confirmation Modal (replaces non-blocking WebView2 window.confirm) */}
      {deleteTarget && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
          <div className="w-full max-w-sm rounded-2xl border border-white/10 bg-[#1e1e2e] p-5 shadow-2xl">
            <h3 className="mb-2 text-sm font-semibold text-[#cdd6f4]">항목 삭제 확인</h3>
            <p className="mb-4 text-xs leading-relaxed text-[#a6adc8]">
              <span className="font-mono text-[#f38ba8]">{deleteTarget.name}</span>{" "}
              {deleteTarget.is_dir ? "폴더" : "파일"}를 원격 서버에서 삭제하시겠습니까?
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="rounded-xl border border-white/10 px-3.5 py-1.5 text-xs text-[#a6adc8] hover:bg-white/5"
              >
                취소
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="rounded-xl bg-[#f38ba8] px-3.5 py-1.5 text-xs font-semibold text-[#11111b] hover:bg-[#eba0ac] disabled:opacity-50"
              >
                {deleting ? "삭제 중..." : "삭제"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* New Folder Modal (replaces WebView2 window.prompt) */}
      {mkdirOpen && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
          <form
            onSubmit={handleConfirmMkdir}
            className="w-full max-w-sm rounded-2xl border border-white/10 bg-[#1e1e2e] p-5 shadow-2xl"
          >
            <h3 className="mb-3 text-sm font-semibold text-[#cdd6f4]">새 폴더 만들기</h3>
            <input
              autoFocus
              type="text"
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder="폴더 이름"
              className="mb-4 w-full rounded-xl border border-white/10 bg-[#11111b] px-3 py-2 text-xs text-[#cdd6f4] outline-none focus:border-[#cba6f7]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setMkdirOpen(false)}
                className="rounded-xl border border-white/10 px-3.5 py-1.5 text-xs text-[#a6adc8] hover:bg-white/5"
              >
                취소
              </button>
              <button
                type="submit"
                className="rounded-xl bg-[#cba6f7] px-3.5 py-1.5 text-xs font-semibold text-[#11111b] hover:bg-[#b4befe]"
              >
                생성
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
