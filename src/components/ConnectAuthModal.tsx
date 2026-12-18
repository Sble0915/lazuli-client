import React, { useState } from "react";
import { Lock, KeyRound, X, AlertCircle } from "lucide-react";
import type { HostProfile } from "../types/protocol";

interface ConnectAuthModalProps {
  host: HostProfile;
  connecting: boolean;
  errorMessage?: string | null;
  onCancel: () => void;
  onSubmit: (creds: {
    password: string | null;
    passphrase: string | null;
    rdpPassword: string | null;
    savePassword: boolean;
  }) => void;
}

export const ConnectAuthModal: React.FC<ConnectAuthModalProps> = ({
  host,
  connecting,
  errorMessage,
  onCancel,
  onSubmit,
}) => {
  const [password, setPassword] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [rdpPassword, setRdpPassword] = useState("");
  const [savePassword, setSavePassword] = useState<boolean>(Boolean(host.save_password));

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (host.auth_mode === "password") {
      onSubmit({
        password,
        passphrase: null,
        rdpPassword: password,
        savePassword,
      });
    } else {
      onSubmit({
        password: null,
        passphrase: passphrase || null,
        rdpPassword: rdpPassword || null,
        savePassword,
      });
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <form
        onSubmit={handleFormSubmit}
        className="w-full max-w-sm rounded-2xl border border-white/10 bg-[#181825] p-5 shadow-2xl"
      >
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#cba6f7]/15 text-[#cba6f7]">
              {host.auth_mode === "password" ? (
                <Lock className="h-4 w-4" />
              ) : (
                <KeyRound className="h-4 w-4" />
              )}
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[#cdd6f4]">{host.name}</h3>
              <p className="font-mono text-[11px] text-[#7f849c]">
                {host.username}@{host.host}:{host.ssh_port}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg p-1 text-[#a6adc8] hover:bg-white/10"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {errorMessage && (
          <div className="mb-3.5 flex items-start gap-2 rounded-xl border border-[#f38ba8]/30 bg-[#f38ba8]/10 px-3 py-2 text-xs text-[#f38ba8]">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="leading-relaxed">{errorMessage}</span>
          </div>
        )}

        {host.auth_mode === "password" ? (
          <div className="mb-3.5">
            <label className="mb-1.5 block text-xs text-[#a6adc8]">
              계정 비밀번호 (SSH 및 내장 RDP 자동 로그인)
            </label>
            <input
              autoFocus
              required
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="비밀번호 입력"
              className="w-full rounded-xl border border-white/10 bg-[#11111b] px-3 py-2.5 text-sm text-[#cdd6f4] outline-none focus:border-[#cba6f7]"
            />
          </div>
        ) : (
          <div className="mb-3.5 space-y-3">
            <div>
              <label className="mb-1 block text-xs text-[#a6adc8]">
                SSH 개인키 암호 (없으면 비워두세요)
              </label>
              <input
                autoFocus
                type="password"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                placeholder="Passphrase (선택)"
                className="w-full rounded-xl border border-white/10 bg-[#11111b] px-3 py-2 text-xs text-[#cdd6f4] outline-none focus:border-[#cba6f7]"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-[#a6adc8]">
                Linux 계정 비밀번호 (내장 RDP 자동 로그인용, 선택)
              </label>
              <input
                type="password"
                value={rdpPassword}
                onChange={(e) => setRdpPassword(e.target.value)}
                placeholder="입력 시 xrdp 로그인 창 생략"
                className="w-full rounded-xl border border-white/10 bg-[#11111b] px-3 py-2 text-xs text-[#cdd6f4] outline-none focus:border-[#cba6f7]"
              />
            </div>
          </div>
        )}

        {/* Save Password Toggle */}
        <label className="mb-4 flex cursor-pointer items-center justify-between rounded-xl border border-white/10 bg-[#11111b]/70 px-3 py-2.5">
          <div>
            <div className="text-xs font-medium text-[#cdd6f4]">비밀번호 저장</div>
            <div className="text-[11px] text-[#7f849c]">
              다음 접속부터 팝업 없이 즉시 연결합니다
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={savePassword}
            onClick={() => setSavePassword((v) => !v)}
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition ${
              savePassword ? "bg-[#cba6f7]" : "bg-[#45475a]"
            }`}
          >
            <span
              className={`inline-block h-3.5 w-3.5 transform rounded-full bg-[#11111b] transition ${
                savePassword ? "translate-x-4.5" : "translate-x-1"
              }`}
            />
          </button>
        </label>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            disabled={connecting}
            onClick={onCancel}
            className="rounded-xl border border-white/10 px-4 py-2 text-xs text-[#a6adc8] hover:bg-white/5"
          >
            취소
          </button>
          <button
            type="submit"
            disabled={connecting}
            className="rounded-xl bg-[#cba6f7] px-4 py-2 text-xs font-semibold text-[#11111b] hover:bg-[#b4befe] disabled:opacity-50"
          >
            {connecting ? "연결 중..." : "연결"}
          </button>
        </div>
      </form>
    </div>
  );
};
