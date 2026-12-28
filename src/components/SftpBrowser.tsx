import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  Home,
  CornerDownLeft,
  Eye,
  EyeOff,
  CheckCircle2,
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Clock,
  Loader2,
  X,
} from "lucide-react";
import type {
  SftpEntry,
  SftpListResponse,
  SftpTransferProgress,
} from "../types/protocol";

interface SftpBrowserProps {
  sessionId: string;
  visible: boolean;
  showHidden: boolean;
  onToggleShowHidden: () => void;
}

interface TransferItem extends SftpTransferProgress {
  status: "queued" | "active" | "done" | "error";
  error?: string;
}

const MAX_CONCURRENT_TRANSFERS = 3;
const AUTO_DISMISS_MS = 4500;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function createTransferId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `xfer-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function joinLocalPath(dir: string, filename: string): string {
  const sep = dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
  const trimmed = dir.replace(/[\\/]+$/, "");
  return `${trimmed}${sep}${filename}`;
}

function resolveInputPath(raw: string, currentCwd: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return currentCwd;
  if (trimmed === "~" || trimmed.startsWith("~/") || trimmed.startsWith("/")) {
    return trimmed;
  }
  if (currentCwd.startsWith("/")) {
    return currentCwd === "/"
      ? `/${trimmed}`
      : `${currentCwd.replace(/\/+$/, "")}/${trimmed}`;
  }
  return trimmed;
}

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  let cursor = 0;
  const count = Math.min(limit, items.length);
  const runners = Array.from({ length: count }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      await worker(items[idx]);
    }
  });
  await Promise.all(runners);
}

const pendingAndroidCopies = new Map<
  string,
  { resolve: () => void; reject: (err: Error) => void }
>();

function copyTempFileToAndroidContentUri(
  tempPath: string,
  contentUri: string
): Promise<void> {
  const bridge = window.LazuliAndroid;
  if (!bridge?.copyFileToContentUri) {
    return Promise.reject(
      new Error("Android 파일 저장 브리지를 사용할 수 없습니다.")
    );
  }
  const callbackId = createTransferId();
  window.__lazuliAndroidCopyCallback = (id, ok, errorMessage) => {
    const entry = pendingAndroidCopies.get(id);
    if (!entry) return;
    pendingAndroidCopies.delete(id);
    if (ok) {
      entry.resolve();
    } else {
      entry.reject(new Error(errorMessage || "Android 파일 저장 실패"));
    }
  };
  return new Promise<void>((resolve, reject) => {
    pendingAndroidCopies.set(callbackId, { resolve, reject });
    try {
      bridge.copyFileToContentUri!(tempPath, contentUri, callbackId);
    } catch (err) {
      pendingAndroidCopies.delete(callbackId);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

export const SftpBrowser: React.FC<SftpBrowserProps> = ({
  sessionId,
  visible,
  showHidden,
  onToggleShowHidden,
}) => {
  const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  const [cwd, setCwd] = useState(".");
  const [pathInput, setPathInput] = useState(".");
  const cwdRef = useRef(".");
  cwdRef.current = cwd;
  const pathInputRef = useRef<HTMLInputElement | null>(null);
  const loadSeqRef = useRef(0);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const [entries, setEntries] = useState<SftpEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [transfers, setTransfers] = useState<TransferItem[]>([]);
  const [transfersExpanded, setTransfersExpanded] = useState(true);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [deleteTarget, setDeleteTarget] = useState<SftpEntry | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const transferTimersRef = useRef<Map<string, number>>(new Map());
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const clearAutoDismissTimer = useCallback((transferId: string) => {
    const existing = transferTimersRef.current.get(transferId);
    if (existing !== undefined) {
      window.clearTimeout(existing);
      transferTimersRef.current.delete(transferId);
    }
  }, []);

  const removeTransfer = useCallback(
    (transferId: string) => {
      clearAutoDismissTimer(transferId);
      setTransfers((prev) => prev.filter((item) => item.transfer_id !== transferId));
    },
    [clearAutoDismissTimer]
  );

  const scheduleAutoDismiss = useCallback(
    (transferId: string) => {
      clearAutoDismissTimer(transferId);
      const timer = window.setTimeout(() => {
        transferTimersRef.current.delete(transferId);
        setTransfers((prev) =>
          prev.filter(
            (item) => !(item.transfer_id === transferId && item.status === "done")
          )
        );
      }, AUTO_DISMISS_MS);
      transferTimersRef.current.set(transferId, timer);
    },
    [clearAutoDismissTimer]
  );

  const clearFinishedTransfers = useCallback(() => {
    setTransfers((prev) => {
      for (const item of prev) {
        if (item.status === "done" || item.status === "error") {
          clearAutoDismissTimer(item.transfer_id);
        }
      }
      return prev.filter((item) => item.status === "queued" || item.status === "active");
    });
  }, [clearAutoDismissTimer]);

  const upsertTransfer = useCallback((item: TransferItem) => {
    setTransfers((prev) => {
      const idx = prev.findIndex((t) => t.transfer_id === item.transfer_id);
      if (idx === -1) return [...prev, item];
      const next = [...prev];
      next[idx] = { ...next[idx], ...item };
      return next;
    });
  }, []);

  const patchTransfer = useCallback(
    (transferId: string, patch: Partial<TransferItem>) => {
      setTransfers((prev) => {
        const idx = prev.findIndex((t) => t.transfer_id === transferId);
        if (idx === -1) return prev;
        const next = [...prev];
        next[idx] = { ...next[idx], ...patch };
        return next;
      });
    },
    []
  );

  const markTransferDone = useCallback(
    (transferId: string) => {
      setTransfers((prev) => {
        const idx = prev.findIndex((t) => t.transfer_id === transferId);
        if (idx === -1) return prev;
        const existing = prev[idx];
        const next = [...prev];
        next[idx] = {
          ...existing,
          status: "done",
          done: true,
          transferred: existing.total > 0 ? existing.total : existing.transferred,
        };
        return next;
      });
      scheduleAutoDismiss(transferId);
    },
    [scheduleAutoDismiss]
  );

  const loadDir = useCallback(
    async (targetPath: string): Promise<boolean> => {
      const seq = ++loadSeqRef.current;
      setLoading(true);
      setError(null);
      try {
        const res = await invoke<SftpListResponse>("sftp_list", {
          sessionId,
          path: targetPath,
        });
        if (seq !== loadSeqRef.current) return false;
        setCwd(res.path);
        setPathInput(res.path);
        setEntries(res.entries);
        setSelectedPaths(new Set());
        return true;
      } catch (err) {
        if (seq === loadSeqRef.current) {
          setError(String(err));
        }
        return false;
      } finally {
        if (seq === loadSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [sessionId]
  );

  useEffect(() => {
    void loadDir(".");
  }, [loadDir]);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    listen<SftpTransferProgress>("sftp-progress", (ev) => {
      const payload = ev.payload;
      if (payload.session_id && payload.session_id !== sessionId) {
        return;
      }
      setTransfers((prev) => {
        const idx = prev.findIndex((t) => t.transfer_id === payload.transfer_id);
        const nextStatus: TransferItem["status"] = payload.done ? "done" : "active";
        if (idx === -1) {
          return [
            ...prev,
            {
              ...payload,
              status: nextStatus,
            },
          ];
        }
        const existing = prev[idx];
        const next = [...prev];
        next[idx] = {
          ...existing,
          filename: payload.filename || existing.filename,
          direction: payload.direction || existing.direction,
          transferred: payload.transferred,
          total: payload.total || existing.total,
          done: payload.done,
          status: existing.status === "error" && !payload.done ? "error" : nextStatus,
        };
        return next;
      });
      if (payload.done) {
        scheduleAutoDismiss(payload.transfer_id);
      }
    }).then((fn) => {
      unlisten = fn;
    });

    return () => {
      unlisten?.();
    };
  }, [sessionId, scheduleAutoDismiss]);

  useEffect(() => {
    const timers = transferTimersRef.current;
    return () => {
      timers.forEach((timerId) => window.clearTimeout(timerId));
      timers.clear();
    };
  }, []);

  // Native OS file drag-and-drop upload for Windows & macOS
  useEffect(() => {
    if (isMobile || !visible) {
      setIsDragging(false);
      return;
    }

    let cancelled = false;
    let unlistenDrop: (() => void) | null = null;

    getCurrentWebview()
      .onDragDropEvent(async (event) => {
        if (!visibleRef.current) return;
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
          setTransfersExpanded(true);
          const baseDir = cwdRef.current;
          const jobs = paths.map((localPath) => {
            const filename = localPath.split(/[\\/]/).pop() || "upload.bin";
            const remotePath =
              baseDir === "/"
                ? `/${filename}`
                : `${baseDir.replace(/\/+$/, "")}/${filename}`;
            const transferId = createTransferId();
            return { localPath, filename, remotePath, transferId };
          });

          setTransfers((prev) => [
            ...prev,
            ...jobs.map((job) => ({
              transfer_id: job.transferId,
              session_id: sessionId,
              direction: "upload" as const,
              filename: job.filename,
              transferred: 0,
              total: 0,
              done: false,
              status: "queued" as const,
            })),
          ]);

          const errors: string[] = [];
          await runWithConcurrency(jobs, MAX_CONCURRENT_TRANSFERS, async (job) => {
            patchTransfer(job.transferId, { status: "active" });
            try {
              await invoke("sftp_upload", {
                sessionId,
                localPath: job.localPath,
                remotePath: job.remotePath,
                transferId: job.transferId,
              });
            } catch (err) {
              clearAutoDismissTimer(job.transferId);
              const errMsg = String(err);
              patchTransfer(job.transferId, {
                status: "error",
                done: false,
                error: errMsg,
              });
              errors.push(`${job.filename}: ${errMsg}`);
            }
          });

          if (errors.length > 0) {
            setError(`일부 파일 업로드 실패 — ${errors.join(" / ")}`);
          }
          if (cwdRef.current === baseDir) {
            void loadDir(baseDir);
          }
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
  }, [isMobile, visible, sessionId, loadDir, patchTransfer, clearAutoDismissTimer]);

  const handleGoUp = () => {
    if (cwd === "/") return;
    const parent = cwd.replace(/\/+$/, "").split("/").slice(0, -1).join("/") || "/";
    void loadDir(parent);
  };

  const handleNavigateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = pathInput.trim();
    if (!trimmed) {
      setPathInput(cwd);
      return;
    }
    const targetPath = resolveInputPath(trimmed, cwd);
    const ok = await loadDir(targetPath);
    if (ok) {
      pathInputRef.current?.blur();
    }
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
    const uploadDir = cwdRef.current;
    const remotePath =
      uploadDir === "/" ? `/${filename}` : `${uploadDir.replace(/\/+$/, "")}/${filename}`;
    const transferId = createTransferId();
    setTransfersExpanded(true);
    upsertTransfer({
      transfer_id: transferId,
      session_id: sessionId,
      direction: "upload",
      filename,
      transferred: 0,
      total: file.size,
      done: false,
      status: "active",
    });
    try {
      const buf = await file.arrayBuffer();
      const dataB64 = arrayBufferToBase64(buf);
      await invoke("sftp_upload_bytes", {
        sessionId,
        filename,
        remotePath,
        dataB64,
        transferId,
      });
      if (cwdRef.current === uploadDir) {
        void loadDir(uploadDir);
      }
    } catch (err) {
      clearAutoDismissTimer(transferId);
      const errMsg = String(err);
      patchTransfer(transferId, { status: "error", done: false, error: errMsg });
      setError(errMsg);
    }
  };

  const handleUpload = async () => {
    // On Android/iOS, native file dialog returns SAF content:// URIs which cannot be opened as POSIX paths
    if (isMobile) {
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
    const uploadDir = cwdRef.current;
    const remotePath =
      uploadDir === "/" ? `/${filename}` : `${uploadDir.replace(/\/+$/, "")}/${filename}`;
    const transferId = createTransferId();
    setTransfersExpanded(true);
    upsertTransfer({
      transfer_id: transferId,
      session_id: sessionId,
      direction: "upload",
      filename,
      transferred: 0,
      total: 0,
      done: false,
      status: "active",
    });
    try {
      await invoke("sftp_upload", {
        sessionId,
        localPath: selected,
        remotePath,
        transferId,
      });
      if (cwdRef.current === uploadDir) {
        void loadDir(uploadDir);
      }
    } catch (err) {
      clearAutoDismissTimer(transferId);
      const errMsg = String(err);
      patchTransfer(transferId, { status: "error", done: false, error: errMsg });
      setError(errMsg);
    }
  };

  const handleDownload = async (entry: SftpEntry) => {
    const dest = await save({ defaultPath: entry.name });
    if (!dest) return;
    setError(null);
    const transferId = createTransferId();
    setTransfersExpanded(true);
    upsertTransfer({
      transfer_id: transferId,
      session_id: sessionId,
      direction: "download",
      filename: entry.name,
      transferred: 0,
      total: entry.size,
      done: false,
      status: "active",
    });
    try {
      if (dest.startsWith("content://")) {
        const tempPath = await invoke<string>("sftp_download_to_temp", {
          sessionId,
          remotePath: entry.path,
          transferId,
        });
        await copyTempFileToAndroidContentUri(tempPath, dest);
        markTransferDone(transferId);
      } else {
        await invoke("sftp_download", {
          sessionId,
          remotePath: entry.path,
          localPath: dest,
          transferId,
        });
      }
    } catch (err) {
      clearAutoDismissTimer(transferId);
      const errMsg = String(err);
      patchTransfer(transferId, { status: "error", done: false, error: errMsg });
      setError(`${entry.name}: ${errMsg}`);
    }
  };

  const handleBatchDownload = async () => {
    const targets = entries.filter((e) => !e.is_dir && selectedPaths.has(e.path));
    if (targets.length === 0) return;

    const destDir = await open({ directory: true, multiple: false });
    if (!destDir || Array.isArray(destDir) || destDir.startsWith("content://")) {
      return;
    }

    setError(null);
    setSelectedPaths(new Set());
    setTransfersExpanded(true);

    const jobs = targets.map((entry) => ({
      entry,
      localPath: joinLocalPath(destDir, entry.name),
      transferId: createTransferId(),
    }));

    setTransfers((prev) => [
      ...prev,
      ...jobs.map((job) => ({
        transfer_id: job.transferId,
        session_id: sessionId,
        direction: "download" as const,
        filename: job.entry.name,
        transferred: 0,
        total: job.entry.size,
        done: false,
        status: "queued" as const,
      })),
    ]);

    const errors: string[] = [];
    await runWithConcurrency(jobs, MAX_CONCURRENT_TRANSFERS, async (job) => {
      patchTransfer(job.transferId, { status: "active" });
      try {
        await invoke("sftp_download", {
          sessionId,
          remotePath: job.entry.path,
          localPath: job.localPath,
          transferId: job.transferId,
        });
      } catch (err) {
        clearAutoDismissTimer(job.transferId);
        const errMsg = String(err);
        patchTransfer(job.transferId, {
          status: "error",
          done: false,
          error: errMsg,
        });
        errors.push(`${job.entry.name}: ${errMsg}`);
      }
    });

    if (errors.length > 0) {
      setError(`일부 파일 다운로드 실패 — ${errors.join(" / ")}`);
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

  const visibleEntries = useMemo(
    () => (showHidden ? entries : entries.filter((e) => !e.name.startsWith("."))),
    [entries, showHidden]
  );

  const visibleFiles = useMemo(
    () => visibleEntries.filter((e) => !e.is_dir),
    [visibleEntries]
  );

  const selectedFileCount = useMemo(
    () => entries.filter((e) => !e.is_dir && selectedPaths.has(e.path)).length,
    [entries, selectedPaths]
  );

  const allVisibleFilesSelected =
    visibleFiles.length > 0 &&
    visibleFiles.every((f) => selectedPaths.has(f.path));

  const toggleSelectFile = (path: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  };

  const toggleSelectAllVisibleFiles = () => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (allVisibleFilesSelected) {
        for (const f of visibleFiles) next.delete(f.path);
      } else {
        for (const f of visibleFiles) next.add(f.path);
      }
      return next;
    });
  };

  const transferStats = useMemo(() => {
    let active = 0;
    let queued = 0;
    let done = 0;
    let failed = 0;
    let totalBytes = 0;
    let transferredBytes = 0;
    for (const item of transfers) {
      if (item.status === "active") active++;
      else if (item.status === "queued") queued++;
      else if (item.status === "done") done++;
      else if (item.status === "error") failed++;
      if (item.status !== "error" && item.total > 0) {
        totalBytes += item.total;
        transferredBytes +=
          item.status === "done"
            ? item.total
            : Math.min(item.transferred, item.total);
      }
    }
    const overallPct =
      totalBytes > 0
        ? Math.min(100, Math.round((transferredBytes / totalBytes) * 100))
        : done > 0 && active === 0 && queued === 0
        ? 100
        : 0;
    return { active, queued, done, failed, overallPct };
  }, [transfers]);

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
          type="button"
          onClick={handleGoUp}
          title="상위 폴더"
          className="cursor-pointer rounded-lg border border-white/10 bg-[#1e1e2e] p-1.5 hover:border-[#cba6f7]/50"
        >
          <ArrowUp className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => void loadDir(".")}
          title="홈 디렉터리 (~)"
          aria-label="홈 디렉터리"
          className="cursor-pointer rounded-lg border border-white/10 bg-[#1e1e2e] p-1.5 hover:border-[#cba6f7]/50"
        >
          <Home className="h-3.5 w-3.5" />
        </button>
        <form
          onSubmit={(e) => void handleNavigateSubmit(e)}
          className="flex min-w-[140px] flex-1 items-center gap-1"
        >
          <input
            ref={pathInputRef}
            type="text"
            value={pathInput}
            onChange={(e) => setPathInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                setPathInput(cwd);
                e.currentTarget.blur();
              }
            }}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            aria-label="원격 경로 입력"
            placeholder="/경로 또는 ~/폴더"
            className="min-w-0 flex-1 rounded-lg border border-white/10 bg-[#181825] px-2.5 py-1.5 font-mono text-[11px] text-[#cdd6f4] outline-none transition placeholder:text-[#6c7086] focus:border-[#cba6f7]/70 focus:bg-[#11111b]"
          />
          <button
            type="submit"
            disabled={loading}
            title="입력한 경로로 이동 (Enter)"
            aria-label="경로 이동"
            className="shrink-0 cursor-pointer rounded-lg border border-white/10 bg-[#1e1e2e] p-1.5 text-[#a6adc8] hover:border-[#cba6f7]/50 hover:text-[#cdd6f4] disabled:opacity-40"
          >
            <CornerDownLeft className="h-3.5 w-3.5" />
          </button>
        </form>
        <button
          type="button"
          onClick={onToggleShowHidden}
          title={showHidden ? "숨김 파일 숨기기" : "숨김 파일 표시"}
          className="cursor-pointer rounded-lg border border-white/10 bg-[#1e1e2e] p-1.5 hover:border-[#cba6f7]/50"
        >
          {showHidden ? <Eye className="h-3.5 w-3.5 text-[#cba6f7]" /> : <EyeOff className="h-3.5 w-3.5" />}
        </button>
        <button
          onClick={() => {
            setNewFolderName("");
            setMkdirOpen(true);
          }}
          title="새 폴더"
          className="cursor-pointer rounded-lg border border-white/10 bg-[#1e1e2e] p-1.5 hover:border-[#cba6f7]/50"
        >
          <FolderPlus className="h-3.5 w-3.5" />
        </button>
        {!isMobile && selectedFileCount > 0 && (
          <button
            type="button"
            onClick={() => void handleBatchDownload()}
            className="flex cursor-pointer items-center gap-1 rounded-lg bg-[#cba6f7]/20 px-2.5 py-1.5 font-medium text-[#cba6f7] hover:bg-[#cba6f7]/30"
          >
            <Download className="h-3.5 w-3.5" /> 선택 다운로드 ({selectedFileCount})
          </button>
        )}
        <button
          onClick={handleUpload}
          className="flex cursor-pointer items-center gap-1 rounded-lg bg-[#89b4fa]/20 px-2.5 py-1.5 font-medium text-[#89b4fa] hover:bg-[#89b4fa]/30"
        >
          <Upload className="h-3.5 w-3.5" /> 업로드
        </button>
        <button
          onClick={() => loadDir(cwd)}
          title="새로고침"
          className="cursor-pointer rounded-lg border border-white/10 bg-[#1e1e2e] p-1.5 hover:border-[#cba6f7]/50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
        </button>
      </div>

      {/* Multi-Transfer Progress Panel */}
      {transfers.length > 0 && (
        <div className="border-b border-white/10 bg-[#1e1e2e]">
          <div className="flex items-center justify-between gap-2 px-3 py-1.5">
            <button
              type="button"
              onClick={() => setTransfersExpanded((v) => !v)}
              className="flex min-w-0 cursor-pointer items-center gap-2 text-[11px] font-medium text-[#cdd6f4]"
            >
              {transferStats.active > 0 ? (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#cba6f7]" />
              ) : transferStats.failed > 0 ? (
                <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[#f38ba8]" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#a6e3a1]" />
              )}
              <span className="truncate">
                전송 목록 ({transfers.length})
              </span>
              <div className="hidden items-center gap-1.5 text-[10px] sm:flex">
                {transferStats.active > 0 && (
                  <span className="rounded-full bg-[#cba6f7]/15 px-1.5 py-0.5 text-[#cba6f7]">
                    진행 중 {transferStats.active}
                  </span>
                )}
                {transferStats.queued > 0 && (
                  <span className="rounded-full bg-[#89b4fa]/15 px-1.5 py-0.5 text-[#89b4fa]">
                    대기 {transferStats.queued}
                  </span>
                )}
                {transferStats.done > 0 && (
                  <span className="rounded-full bg-[#a6e3a1]/15 px-1.5 py-0.5 text-[#a6e3a1]">
                    완료 {transferStats.done}
                  </span>
                )}
                {transferStats.failed > 0 && (
                  <span className="rounded-full bg-[#f38ba8]/15 px-1.5 py-0.5 text-[#f38ba8]">
                    실패 {transferStats.failed}
                  </span>
                )}
              </div>
              {transfersExpanded ? (
                <ChevronUp className="h-3.5 w-3.5 shrink-0 text-[#7f849c]" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#7f849c]" />
              )}
            </button>
            <div className="flex shrink-0 items-center gap-2">
              <span className="font-mono text-[11px] text-[#a6adc8]">
                {transferStats.overallPct}%
              </span>
              {(transferStats.done > 0 || transferStats.failed > 0) && (
                <button
                  type="button"
                  onClick={clearFinishedTransfers}
                  className="cursor-pointer rounded-md border border-white/10 px-1.5 py-0.5 text-[10px] text-[#a6adc8] hover:bg-white/5 hover:text-[#cdd6f4]"
                >
                  완료 지우기
                </button>
              )}
            </div>
          </div>

          {transfersExpanded && (
            <div className="max-h-44 divide-y divide-white/5 overflow-y-auto border-t border-white/5 bg-[#181825]/60">
              {transfers.map((item) => {
                const itemPct =
                  item.status === "done"
                    ? 100
                    : item.total > 0
                    ? Math.min(100, Math.round((item.transferred / item.total) * 100))
                    : 0;
                const isUpload = item.direction === "upload";
                const statusColor =
                  item.status === "done"
                    ? "text-[#a6e3a1]"
                    : item.status === "error"
                    ? "text-[#f38ba8]"
                    : item.status === "queued"
                    ? "text-[#89b4fa]"
                    : "text-[#cba6f7]";
                const barColor =
                  item.status === "done"
                    ? "bg-[#a6e3a1]"
                    : item.status === "error"
                    ? "bg-[#f38ba8]"
                    : item.status === "queued"
                    ? "bg-[#89b4fa]/60"
                    : "bg-[#cba6f7]";

                return (
                  <div key={item.transfer_id} className="px-3 py-1.5">
                    <div className="mb-1 flex items-center justify-between gap-2 text-[11px]">
                      <div className={`flex min-w-0 items-center gap-1.5 ${statusColor}`}>
                        {item.status === "done" ? (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        ) : item.status === "error" ? (
                          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                        ) : item.status === "queued" ? (
                          <Clock className="h-3.5 w-3.5 shrink-0" />
                        ) : (
                          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                        )}
                        {isUpload ? (
                          <Upload className="h-3 w-3 shrink-0 opacity-75" />
                        ) : (
                          <Download className="h-3 w-3 shrink-0 opacity-75" />
                        )}
                        <span className="truncate text-[#cdd6f4]" title={item.filename}>
                          {item.filename}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="font-mono text-[10px] text-[#7f849c]">
                          {item.status === "error"
                            ? "실패"
                            : item.status === "queued"
                            ? "대기 중"
                            : item.total > 0
                            ? `${formatBytes(
                                item.status === "done" ? item.total : item.transferred
                              )} / ${formatBytes(item.total)} (${itemPct}%)`
                            : `${formatBytes(item.transferred)}`}
                        </span>
                        {(item.status === "done" || item.status === "error") && (
                          <button
                            type="button"
                            onClick={() => removeTransfer(item.transfer_id)}
                            title="목록에서 제거"
                            className="cursor-pointer rounded p-0.5 text-[#7f849c] hover:bg-white/10 hover:text-[#cdd6f4]"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="h-1 w-full overflow-hidden rounded-full bg-[#11111b]">
                      <div
                        className={`h-full rounded-full transition-all duration-150 ${barColor}`}
                        style={{
                          width: `${
                            item.status === "active" && item.total === 0
                              ? 25
                              : itemPct
                          }%`,
                        }}
                      />
                    </div>
                    {item.status === "error" && item.error && (
                      <div className="mt-1 truncate text-[10px] text-[#f38ba8]" title={item.error}>
                        {item.error}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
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
                {!isMobile && (
                  <th className="w-8 px-2 py-1.5 text-center">
                    <input
                      type="checkbox"
                      checked={allVisibleFilesSelected}
                      disabled={visibleFiles.length === 0}
                      onChange={toggleSelectAllVisibleFiles}
                      title="현재 폴더 파일 전체 선택"
                      className="h-3.5 w-3.5 cursor-pointer accent-[#cba6f7] disabled:opacity-30"
                    />
                  </th>
                )}
                <th className="px-2 py-1.5 font-medium">이름</th>
                <th className="w-24 px-2 py-1.5 text-right font-medium">크기</th>
                <th className="w-24 px-2 py-1.5 text-right font-medium">작업</th>
              </tr>
            </thead>
            <tbody>
              {visibleEntries.map((entry) => {
                const isSelected = !entry.is_dir && selectedPaths.has(entry.path);
                return (
                  <tr
                    key={entry.path}
                    onDoubleClick={() => entry.is_dir && loadDir(entry.path)}
                    className={`group rounded-lg ${
                      isSelected ? "bg-[#cba6f7]/10" : "hover:bg-white/5"
                    }`}
                  >
                    {!isMobile && (
                      <td className="px-2 py-1.5 text-center">
                        {!entry.is_dir && (
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleSelectFile(entry.path)}
                            aria-label={`${entry.name} 선택`}
                            className="h-3.5 w-3.5 cursor-pointer accent-[#cba6f7]"
                          />
                        )}
                      </td>
                    )}
                    <td className="px-2 py-1.5">
                      <button
                        onClick={() => entry.is_dir && loadDir(entry.path)}
                        className="flex w-full cursor-pointer items-center gap-2 text-left"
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
                            className="cursor-pointer rounded p-1 text-[#89b4fa] hover:bg-white/10"
                          >
                            <Download className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          onClick={() => setDeleteTarget(entry)}
                          title="삭제"
                          className="cursor-pointer rounded p-1 text-[#f38ba8] hover:bg-white/10"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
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
