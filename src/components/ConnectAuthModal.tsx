import React, { useState } from "react";
import { Lock, KeyRound, X, AlertCircle, Route, ArrowRight } from "lucide-react";
import type { HostProfile } from "../types/protocol";
import type { ResolvedJumpHop } from "../utils/proxyJump";

export interface JumpHopCredInput {
  key: string;
  password: string | null;
  passphrase: string | null;
}

interface ConnectAuthModalProps {
  host: HostProfile;
  jumpHops: ResolvedJumpHop[];
  connecting: boolean;
  errorMessage?: string | null;
  onCancel: () => void;
  onBackground?: () => void;
  onSubmit: (creds: {
    password: string | null;
    passphrase: string | null;
    rdpPassword: string | null;
    jumpCreds: Record<string, JumpHopCredInput>;
    savePassword: boolean;
  }) => void;
}

export const ConnectAuthModal: React.FC<ConnectAuthModalProps> = ({
  host,
  jumpHops,
  connecting,
  errorMessage,
  onCancel,
  onBackground,
  onSubmit,
}) => {
  const [password, setPassword] = useState(
    host.save_password ? host.saved_password ?? "" : ""
  );
  const [passphrase, setPassphrase] = useState(
    host.save_password ? host.saved_passphrase ?? "" : ""
  );
  const [rdpPassword, setRdpPassword] = useState(
    host.save_password ? host.saved_rdp_password ?? "" : ""
  );
  const [jumpInputs, setJumpInputs] = useState<
    Record<string, { password: string; passphrase: string }>
  >(() => {
    const init: Record<string, { password: string; passphrase: string }> = {};
    for (const hop of jumpHops) {
      init[hop.key] = {
        password: hop.save_password ? hop.saved_password ?? "" : "",
        passphrase: hop.save_password ? hop.saved_passphrase ?? "" : "",
      };
    }
    return init;
  });
  const [savePassword, setSavePassword] = useState<boolean>(Boolean(host.save_password));

  const updateHopInput = (
    key: string,
    field: "password" | "passphrase",
    val: string
  ) => {
    setJumpInputs((prev) => ({
      ...prev,
      [key]: {
        password: prev[key]?.password ?? "",
        passphrase: prev[key]?.passphrase ?? "",
        [field]: val,
      },
    }));
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const jumpCreds: Record<string, JumpHopCredInput> = {};
    for (const hop of jumpHops) {
      const cur = jumpInputs[hop.key] ?? { password: "", passphrase: "" };
      jumpCreds[hop.key] =
        hop.auth_mode === "password"
          ? { key: hop.key, password: cur.password, passphrase: null }
          : { key: hop.key, password: null, passphrase: cur.passphrase || null };
    }

    if (host.auth_mode === "password") {
      onSubmit({
        password,
        passphrase: null,
        rdpPassword: password,
        jumpCreds,
        savePassword,
      });
    } else {
      onSubmit({
        password: null,
        passphrase: passphrase || null,
        rdpPassword: rdpPassword || null,
        jumpCreds,
        savePassword,
      });
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <form
        onSubmit={handleFormSubmit}
        className="max-h-[90dvh] w-full max-w-sm overflow-y-auto rounded-2xl border border-white/10 bg-[#181825] p-5 shadow-2xl"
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
            className="cursor-pointer rounded-lg p-1 text-[#a6adc8] hover:bg-white/10"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {jumpHops.length > 0 && (
          <div className="mb-3.5 flex flex-wrap items-center gap-1 rounded-xl border border-[#89b4fa]/25 bg-[#89b4fa]/10 px-2.5 py-2 text-[11px] text-[#89b4fa]">
            <Route className="mr-0.5 h-3.5 w-3.5 shrink-0" />
            {jumpHops.map((hop) => (
              <React.Fragment key={hop.key}>
                <span className="max-w-[115px] truncate font-medium">{hop.label}</span>
                <ArrowRight className="h-3 w-3 shrink-0 opacity-75" />
              </React.Fragment>
            ))}
            <span className="max-w-[115px] truncate font-semibold text-[#cdd6f4]">
              {host.name}
            </span>
          </div>
        )}

        {errorMessage && (
          <div className="mb-3.5 flex items-start gap-2 rounded-xl border border-[#f38ba8]/30 bg-[#f38ba8]/10 px-3 py-2 text-xs text-[#f38ba8]">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="leading-relaxed">{errorMessage}</span>
          </div>
        )}

        {jumpHops.length > 0 && (
          <div className="mb-3.5 space-y-2.5">
            {jumpHops.map((hop, idx) => {
              const val = jumpInputs[hop.key] ?? { password: "", passphrase: "" };
              return (
                <div
                  key={hop.key}
                  className="rounded-xl border border-white/10 bg-[#11111b]/65 p-3"
                >
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="truncate text-[11px] font-semibold text-[#89b4fa]">
                      경유 #{idx + 1} · {hop.label}
                    </span>
                    {hop.save_password && (
                      <span className="shrink-0 rounded-full bg-[#a6e3a1]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#a6e3a1]">
                        저장됨
                      </span>
                    )}
                  </div>
                  {hop.auth_mode === "password" ? (
                    <input
                      autoFocus={idx === 0}
                      required
                      type="password"
                      value={val.password}
                      onChange={(e) =>
                        updateHopInput(hop.key, "password", e.target.value)
                      }
                      placeholder="경유 서버 비밀번호 입력"
                      className="w-full rounded-lg border border-white/10 bg-[#181825] px-2.5 py-2 text-xs text-[#cdd6f4] outline-none focus:border-[#89b4fa]"
                    />
                  ) : (
                    <input
                      autoFocus={idx === 0}
                      type="password"
                      value={val.passphrase}
                      onChange={(e) =>
                        updateHopInput(hop.key, "passphrase", e.target.value)
                      }
                      placeholder="경유 서버 개인키 암호 (없으면 비워두세요)"
                      className="w-full rounded-lg border border-white/10 bg-[#181825] px-2.5 py-2 text-xs text-[#cdd6f4] outline-none focus:border-[#89b4fa]"
                    />
                  )}
                </div>
              );
            })}
          </div>
        )}

        {jumpHops.length > 0 && (
          <div className="mb-2 text-[11px] font-semibold text-[#cba6f7]">
            대상 서버 · {host.name}
          </div>
        )}

        {host.auth_mode === "password" ? (
          <div className="mb-3.5">
            <label className="mb-1.5 block text-xs text-[#a6adc8]">
              계정 비밀번호 (SSH 및 내장 RDP 자동 로그인)
            </label>
            <input
              autoFocus={jumpHops.length === 0}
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
                autoFocus={jumpHops.length === 0}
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
              {jumpHops.length > 0
                ? "경유 서버 포함 다음 접속부터 즉시 연결합니다"
                : "다음 접속부터 팝업 없이 즉시 연결합니다"}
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
          {connecting && onBackground && (
            <button
              type="button"
              onClick={onBackground}
              className="mr-auto cursor-pointer rounded-xl border border-[#89b4fa]/30 bg-[#89b4fa]/10 px-3 py-2 text-xs font-medium text-[#89b4fa] hover:bg-[#89b4fa]/20"
            >
              백그라운드
            </button>
          )}
          <button
            type="button"
            onClick={onCancel}
            className="cursor-pointer rounded-xl border border-white/10 px-4 py-2 text-xs text-[#a6adc8] hover:bg-white/5"
          >
            {connecting ? "연결 취소" : "취소"}
          </button>
          <button
            type="submit"
            disabled={connecting}
            className="cursor-pointer rounded-xl bg-[#cba6f7] px-4 py-2 text-xs font-semibold text-[#11111b] hover:bg-[#b4befe] disabled:opacity-50"
          >
            {connecting ? "연결 중..." : "연결"}
          </button>
        </div>
      </form>
    </div>
  );
};
