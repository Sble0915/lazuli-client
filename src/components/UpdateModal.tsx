import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  Download,
  ExternalLink,
  X,
  AlertCircle,
  CheckCircle2,
  ArrowRight,
  Loader2,
  Sparkles,
} from "lucide-react";
import type { UpdateDownloadProgress, UpdateInfo } from "../types/protocol";

interface UpdateModalProps {
  info: UpdateInfo;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(1)} MB`;
}

function formatDate(raw?: string | null): string | null {
  if (!raw) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("ko-KR", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

export const UpdateModal: React.FC<UpdateModalProps> = ({
  info,
  onClose,
  onNotify,
}) => {
  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState<UpdateDownloadProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [doneMessage, setDoneMessage] = useState<string | null>(null);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    listen<UpdateDownloadProgress>("update-download-progress", (event) => {
      setProgress(event.payload);
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  const isWindowsPortable = info.platform_key === "windows-x86_64-portable";
  const isWindowsInstaller = info.platform_key === "windows-x86_64";
  const isMac = info.platform_key.startsWith("macos-");
  const isAndroid = info.platform_key.startsWith("android-");
  const pubDate = formatDate(info.published_at);

  const primaryLabel = isWindowsPortable
    ? "지금 업데이트 (포터블 교체)"
    : isWindowsInstaller
    ? "지금 업데이트"
    : isMac
    ? "자동 업데이트 설치"
    : isAndroid
    ? "APK 다운로드"
    : "다운로드 페이지 열기";

  const platformHint = isWindowsPortable
    ? "최신 lazuli-client.exe를 내려받아 SHA-256 무결성 검증 후 현재 실행 파일을 자동 교체하고 재실행합니다."
    : isWindowsInstaller
    ? "설치 파일을 내려받아 SHA-256 무결성 검증 후 설치 프로그램을 자동 실행합니다."
    : isMac
    ? "DMG를 내려받아 SHA-256 검증 후 앱을 자동 교체하고 xattr 격리 해제 및 재실행까지 진행합니다. (권한 부족 시 DMG를 열어 수동 복사를 안내합니다.)"
    : isAndroid
    ? "브라우저에서 최신 APK를 다운로드한 뒤 설치해 주세요."
    : "릴리즈 페이지에서 사용 환경에 맞는 파일을 내려받으세요.";

  const handleOpenReleasePage = async () => {
    try {
      await invoke("app_open_url", { url: info.release_url });
    } catch (err) {
      setError(`릴리즈 페이지를 열지 못했습니다: ${String(err)}`);
    }
  };

  const handleInstall = async () => {
    if (!info.download_url) {
      await handleOpenReleasePage();
      return;
    }

    setError(null);
    setDoneMessage(null);
    setDownloading(true);
    setProgress({ downloaded: 0, total: info.asset_size ?? null, percent: 0 });

    try {
      const result = await invoke<string>("app_download_and_install_update", {
        downloadUrl: info.download_url,
        assetName: info.asset_name ?? "lazuli-client-update",
        expectedSha256: info.sha256 ?? null,
      });

      if (result === "PORTABLE_UPDATING") {
        setDoneMessage(
          "새 포터블 실행 파일로 교체하고 자동으로 재실행합니다. 잠시 후 앱이 종료됩니다."
        );
        onNotify("포터블 자동 교체 및 재실행을 시작했습니다.");
      } else if (result === "MACOS_AUTO_UPDATING") {
        setDoneMessage(
          "앱 교체 및 격리 속성 해제(xattr) 후 자동으로 재실행합니다. 잠시 후 앱이 종료됩니다."
        );
        onNotify("macOS 자동 업데이트 설치를 시작했습니다.");
      } else if (result === "INSTALLER_LAUNCHED") {
        setDoneMessage("설치 프로그램을 실행했습니다. 잠시 후 앱이 종료됩니다.");
        onNotify("설치 프로그램을 실행했습니다. 안내에 따라 업데이트를 완료해 주세요.");
      } else if (result.startsWith("DMG_OPENED:")) {
        const dmgPath = result.slice("DMG_OPENED:".length);
        setDoneMessage(
          `DMG를 열고 격리 속성을 해제했습니다. 마운트된 창에서 Lazuli Client.app을 응용 프로그램 폴더로 복사하세요. (${dmgPath})`
        );
        onNotify("새 버전 DMG를 열었습니다.");
      } else {
        setDoneMessage("브라우저에서 다운로드를 열었습니다. 완료 후 새 버전을 설치해 주세요.");
        onNotify("브라우저에서 업데이트 파일 다운로드를 열었습니다.");
      }
    } catch (err) {
      const msg = String(err);
      setError(`업데이트 실패: ${msg}`);
      onNotify(`업데이트 실패: ${msg}`);
    } finally {
      setDownloading(false);
    }
  };

  const progressPct = progress?.percent ?? null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-2xl border border-white/10 bg-[#181825] p-5 shadow-2xl">
        <div className="mb-4 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#cba6f7]/15 text-[#cba6f7]">
              <Sparkles className="h-4.5 w-4.5" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[#cdd6f4]">
                새 버전 업데이트 가능
              </h3>
              <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[11px]">
                <span className="text-[#7f849c]">v{info.current_version}</span>
                <ArrowRight className="h-3 w-3 text-[#7f849c]" />
                <span className="font-semibold text-[#a6e3a1]">
                  v{info.latest_version}
                </span>
                {pubDate && <span className="text-[#6c7086]">· {pubDate}</span>}
              </div>
            </div>
          </div>
          <button
            type="button"
            disabled={downloading}
            onClick={onClose}
            className="cursor-pointer rounded-lg p-1 text-[#a6adc8] hover:bg-white/10 disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mb-3 rounded-xl border border-white/10 bg-[#11111b]/80 p-3">
          <div className="mb-1.5 text-[11px] font-semibold text-[#89b4fa]">
            {info.release_name}
          </div>
          <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words font-sans text-xs leading-relaxed text-[#bac2de]">
            {info.notes.trim() ||
              "변경 사항 요약이 없습니다. 아래 릴리즈 페이지에서 자세한 내용을 확인할 수 있습니다."}
          </pre>
        </div>

        <div className="mb-3.5 rounded-xl border border-[#89b4fa]/20 bg-[#89b4fa]/5 px-3 py-2.5 text-[11px] leading-relaxed text-[#a6adc8]">
          {info.asset_name && (
            <div className="mb-1 flex items-center justify-between gap-2 font-mono text-[10px] text-[#cdd6f4]">
              <span className="truncate">{info.asset_name}</span>
              {typeof info.asset_size === "number" && (
                <span className="shrink-0 text-[#89b4fa]">
                  {formatBytes(info.asset_size)}
                </span>
              )}
            </div>
          )}
          <p>{platformHint}</p>
        </div>

        {downloading && progress && (
          <div className="mb-3.5 rounded-xl border border-[#cba6f7]/25 bg-[#11111b]/70 p-3">
            <div className="mb-1.5 flex items-center justify-between text-[11px] text-[#cdd6f4]">
              <span className="flex items-center gap-1.5">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#cba6f7]" />
                다운로드 중...
              </span>
              <span className="font-mono text-[#a6adc8]">
                {formatBytes(progress.downloaded)}
                {typeof progress.total === "number"
                  ? ` / ${formatBytes(progress.total)}`
                  : ""}
                {progressPct !== null ? ` (${progressPct}%)` : ""}
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#89b4fa] to-[#cba6f7] transition-all duration-150"
                style={{ width: `${progressPct ?? 15}%` }}
              />
            </div>
          </div>
        )}

        {error && (
          <div className="mb-3.5 flex items-start gap-2 rounded-xl border border-[#f38ba8]/30 bg-[#f38ba8]/10 px-3 py-2 text-xs text-[#f38ba8]">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="leading-relaxed">{error}</span>
          </div>
        )}

        {doneMessage && (
          <div className="mb-3.5 flex items-start gap-2 rounded-xl border border-[#a6e3a1]/30 bg-[#a6e3a1]/10 px-3 py-2 text-xs text-[#a6e3a1]">
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="leading-relaxed">{doneMessage}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => void handleOpenReleasePage()}
            className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-white/10 px-3 py-2 text-xs text-[#a6adc8] hover:bg-white/5 hover:text-[#cdd6f4]"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span>릴리즈 페이지</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={downloading}
              onClick={onClose}
              className="cursor-pointer rounded-xl border border-white/10 px-3.5 py-2 text-xs text-[#a6adc8] hover:bg-white/5 disabled:opacity-40"
            >
              나중에
            </button>
            <button
              type="button"
              disabled={downloading}
              onClick={() => void handleInstall()}
              className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-[#cba6f7] px-4 py-2 text-xs font-semibold text-[#11111b] hover:bg-[#b4befe] disabled:opacity-50"
            >
              {downloading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              <span>{downloading ? "처리 중..." : primaryLabel}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
