import React, { useState } from "react";
import { Lock, KeyRound, X } from "lucide-react";
import type { HostProfile } from "../types/protocol";

interface ConnectAuthModalProps {
  host: HostProfile;
  connecting: boolean;
  onCancel: () => void;
  onSubmit: (creds: {
    password: string | null;
    passphrase: string | null;
    rdpPassword: string | null;
  }) => void;
}

export const ConnectAuthModal: React.FC<ConnectAuthModalProps> = ({
  host,
  connecting,
  onCancel,
  onSubmit,
}) => {
  const [password, setPassword] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [rdpPassword, setRdpPassword] = useState("");

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (host.auth_mode === "password") {
      onSubmit({ password, passphrase: null, rdpPassword: password });
    } else {
      onSubmit({
        password: null,
        passphrase: passphrase || null,
        rdpPassword: rdpPassword || null,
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

        {host.auth_mode === "password" ? (
          <div className="mb-4">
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
          <div className="space-y-3 mb-4">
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
