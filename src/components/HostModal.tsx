import React, { useMemo, useState } from "react";
import { X, Server, KeyRound, Lock, Route, AlertCircle } from "lucide-react";
import type { HostProfile, InlineJumpConfig, ProxyJumpMode } from "../types/protocol";
import { resolveJumpChain, wouldCreateCycle } from "../utils/proxyJump";

interface HostModalProps {
  initial?: HostProfile | null;
  allHosts: HostProfile[];
  onClose: () => void;
  onSave: (profile: HostProfile) => Promise<void>;
}

export const HostModal: React.FC<HostModalProps> = ({
  initial,
  allHosts,
  onClose,
  onSave,
}) => {
  const [name, setName] = useState(initial?.name ?? "");
  const [host, setHost] = useState(initial?.host ?? "");
  const [sshPort, setSshPort] = useState(String(initial?.ssh_port ?? 22));
  const [rdpPort, setRdpPort] = useState(String(initial?.rdp_port ?? 3389));
  const [username, setUsername] = useState(initial?.username ?? "ubuntu");
  const [authMode, setAuthMode] = useState<"password" | "private_key">(
    initial?.auth_mode ?? "password"
  );
  const [keySource, setKeySource] = useState<"pem" | "path">(
    initial?.key_data ? "pem" : "path"
  );
  const [keyPath, setKeyPath] = useState(initial?.key_path ?? "~/.ssh/id_ed25519");
  const [keyData, setKeyData] = useState(initial?.key_data ?? "");

  // ProxyJump state
  const [proxyJumpMode, setProxyJumpMode] = useState<ProxyJumpMode>(
    initial?.proxy_jump_mode ?? "none"
  );
  const [jumpHostId, setJumpHostId] = useState(initial?.jump_host_id ?? "");
  const [inlineHost, setInlineHost] = useState(initial?.inline_jump?.host ?? "");
  const [inlinePort, setInlinePort] = useState(
    String(initial?.inline_jump?.ssh_port ?? 22)
  );
  const [inlineUsername, setInlineUsername] = useState(
    initial?.inline_jump?.username ?? "ubuntu"
  );
  const [inlineAuthMode, setInlineAuthMode] = useState<"password" | "private_key">(
    initial?.inline_jump?.auth_mode ?? "password"
  );
  const [inlineKeySource, setInlineKeySource] = useState<"pem" | "path">(
    initial?.inline_jump?.key_data ? "pem" : "path"
  );
  const [inlineKeyPath, setInlineKeyPath] = useState(
    initial?.inline_jump?.key_path ?? "~/.ssh/id_ed25519"
  );
  const [inlineKeyData, setInlineKeyData] = useState(
    initial?.inline_jump?.key_data ?? ""
  );

  const [clearSavedPassword, setClearSavedPassword] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const eligibleJumpHosts = useMemo(
    () => allHosts.filter((h) => !wouldCreateCycle(initial?.id, h.id, allHosts)),
    [allHosts, initial?.id]
  );

  const jumpPreview = useMemo(() => {
    if (proxyJumpMode !== "saved_host" || !jumpHostId) return null;
    const virtualProfile: HostProfile = {
      id: initial?.id ?? "",
      name: name.trim() || `${username.trim() || "user"}@${host.trim() || "target"}`,
      host: host.trim() || "target",
      ssh_port: Number.parseInt(sshPort, 10) || 22,
      rdp_port: Number.parseInt(rdpPort, 10) || 3389,
      username: username.trim() || "ubuntu",
      auth_mode: authMode,
      proxy_jump_mode: "saved_host",
      jump_host_id: jumpHostId,
      inline_jump: null,
    };
    const resolved = resolveJumpChain(virtualProfile, allHosts);
    if (!resolved.ok) return null;
    return [
      ...resolved.hops.map((h) => h.label),
      virtualProfile.name,
    ].join(" → ");
  }, [proxyJumpMode, jumpHostId, initial?.id, name, username, host, sshPort, rdpPort, authMode, allHosts]);

  const hasSavedCreds = Boolean(
    (initial?.save_password &&
      (initial?.saved_password ||
        initial?.saved_passphrase ||
        initial?.saved_rdp_password)) ||
      (initial?.inline_jump?.save_password &&
        (initial.inline_jump.saved_password || initial.inline_jump.saved_passphrase))
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setValidationError(null);
    if (!host.trim() || !username.trim()) return;

    if (proxyJumpMode === "saved_host" && !jumpHostId) {
      setValidationError("경유할 저장된 서버를 선택해 주세요.");
      return;
    }

    if (
      proxyJumpMode === "inline" &&
      (!inlineHost.trim() || !inlineUsername.trim())
    ) {
      setValidationError("직접 입력 경유 서버의 호스트 / IP와 사용자 이름을 입력해 주세요.");
      return;
    }

    setSaving(true);
    try {
      const keepSaved = Boolean(initial?.save_password) && !clearSavedPassword;

      let inlineJumpPayload: InlineJumpConfig | null = null;
      if (proxyJumpMode === "inline") {
        const trimmedInlineHost = inlineHost.trim();
        const trimmedInlineUser = inlineUsername.trim();
        const prevInline = initial?.inline_jump;
        const inlineUnchanged =
          Boolean(prevInline?.save_password) &&
          prevInline?.host.trim() === trimmedInlineHost &&
          prevInline?.username.trim() === trimmedInlineUser &&
          prevInline?.auth_mode === inlineAuthMode;
        const keepInlineSaved = inlineUnchanged && !clearSavedPassword;

        inlineJumpPayload = {
          host: trimmedInlineHost,
          ssh_port: Number.parseInt(inlinePort, 10) || 22,
          username: trimmedInlineUser,
          auth_mode: inlineAuthMode,
          key_path:
            inlineAuthMode === "private_key" && inlineKeySource === "path"
              ? inlineKeyPath.trim()
              : null,
          key_data:
            inlineAuthMode === "private_key" && inlineKeySource === "pem"
              ? inlineKeyData.trim()
              : null,
          save_password: keepInlineSaved,
          saved_password: keepInlineSaved ? prevInline?.saved_password ?? null : null,
          saved_passphrase: keepInlineSaved ? prevInline?.saved_passphrase ?? null : null,
        };
      }

      await onSave({
        id: initial?.id ?? "",
        name: name.trim() || `${username.trim()}@${host.trim()}`,
        host: host.trim(),
        ssh_port: Number.parseInt(sshPort, 10) || 22,
        rdp_port: Number.parseInt(rdpPort, 10) || 3389,
        username: username.trim(),
        auth_mode: authMode,
        key_path:
          authMode === "private_key" && keySource === "path" ? keyPath.trim() : null,
        key_data:
          authMode === "private_key" && keySource === "pem" ? keyData.trim() : null,
        save_password: keepSaved,
        saved_password: keepSaved ? initial?.saved_password ?? null : null,
        saved_passphrase: keepSaved ? initial?.saved_passphrase ?? null : null,
        saved_rdp_password: keepSaved ? initial?.saved_rdp_password ?? null : null,
        proxy_jump_mode: proxyJumpMode,
        jump_host_id: proxyJumpMode === "saved_host" ? jumpHostId : null,
        inline_jump: inlineJumpPayload,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4 overflow-y-auto">
      <div className="my-auto max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-2xl border border-white/10 bg-[#181825] p-5 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#cba6f7]/15 text-[#cba6f7]">
              <Server className="h-5 w-5" />
            </div>
            <h2 className="text-base font-semibold text-[#cdd6f4]">
              {initial ? "서버 프로필 수정" : "새 Lazuli 서버 추가"}
            </h2>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-[#a6adc8] hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5 text-sm">
          {validationError && (
            <div className="flex items-start gap-2 rounded-xl border border-[#f38ba8]/30 bg-[#f38ba8]/10 px-3 py-2 text-xs text-[#f38ba8]">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{validationError}</span>
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs text-[#a6adc8]">표시 이름</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="예: Ubuntu Dev Server"
              className="w-full rounded-xl border border-white/10 bg-[#11111b] px-3 py-2 text-[#cdd6f4] outline-none focus:border-[#cba6f7]"
            />
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <label className="mb-1 block text-xs text-[#a6adc8]">호스트 / IP *</label>
              <input
                required
                type="text"
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="192.168.0.10"
                className="w-full rounded-xl border border-white/10 bg-[#11111b] px-3 py-2 text-[#cdd6f4] outline-none focus:border-[#cba6f7]"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-[#a6adc8]">SSH 포트</label>
              <input
                type="number"
                value={sshPort}
                onChange={(e) => setSshPort(e.target.value)}
                className="w-full rounded-xl border border-white/10 bg-[#11111b] px-3 py-2 text-[#cdd6f4] outline-none focus:border-[#cba6f7]"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <label className="mb-1 block text-xs text-[#a6adc8]">사용자 이름 *</label>
              <input
                required
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="w-full rounded-xl border border-white/10 bg-[#11111b] px-3 py-2 text-[#cdd6f4] outline-none focus:border-[#cba6f7]"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-[#a6adc8]">서버 xrdp 포트</label>
              <input
                type="number"
                value={rdpPort}
                onChange={(e) => setRdpPort(e.target.value)}
                title="원격 Ubuntu 서버의 xrdp 포트 (기본값: 3389)"
                className="w-full rounded-xl border border-white/10 bg-[#11111b] px-3 py-2 text-[#cdd6f4] outline-none focus:border-[#cba6f7]"
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs text-[#a6adc8]">인증 방식</label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setAuthMode("password")}
                className={`flex items-center justify-center gap-2 rounded-xl border px-3 py-2 text-xs font-medium transition ${
                  authMode === "password"
                    ? "border-[#cba6f7] bg-[#cba6f7]/15 text-[#cba6f7]"
                    : "border-white/10 bg-[#11111b] text-[#a6adc8] hover:border-white/20"
                }`}
              >
                <Lock className="h-3.5 w-3.5" /> 비밀번호
              </button>
              <button
                type="button"
                onClick={() => setAuthMode("private_key")}
                className={`flex items-center justify-center gap-2 rounded-xl border px-3 py-2 text-xs font-medium transition ${
                  authMode === "private_key"
                    ? "border-[#cba6f7] bg-[#cba6f7]/15 text-[#cba6f7]"
                    : "border-white/10 bg-[#11111b] text-[#a6adc8] hover:border-white/20"
                }`}
              >
                <KeyRound className="h-3.5 w-3.5" /> SSH 개인키
              </button>
            </div>
          </div>

          {authMode === "private_key" && (
            <div className="space-y-2">
              <div className="flex gap-2 text-[11px]">
                <button
                  type="button"
                  onClick={() => setKeySource("pem")}
                  className={`rounded-lg px-2.5 py-1 ${
                    keySource === "pem"
                      ? "bg-[#89b4fa]/20 text-[#89b4fa]"
                      : "text-[#7f849c] hover:text-[#cdd6f4]"
                  }`}
                >
                  키 내용 붙여넣기 (모바일 권장)
                </button>
                <button
                  type="button"
                  onClick={() => setKeySource("path")}
                  className={`rounded-lg px-2.5 py-1 ${
                    keySource === "path"
                      ? "bg-[#89b4fa]/20 text-[#89b4fa]"
                      : "text-[#7f849c] hover:text-[#cdd6f4]"
                  }`}
                >
                  파일 경로 (PC)
                </button>
              </div>
              {keySource === "pem" ? (
                <textarea
                  rows={4}
                  value={keyData}
                  onChange={(e) => setKeyData(e.target.value)}
                  placeholder="-----BEGIN OPENSSH PRIVATE KEY-----..."
                  className="w-full rounded-xl border border-white/10 bg-[#11111b] p-2.5 font-mono text-[11px] text-[#cdd6f4] outline-none focus:border-[#cba6f7]"
                />
              ) : (
                <input
                  type="text"
                  value={keyPath}
                  onChange={(e) => setKeyPath(e.target.value)}
                  placeholder="~/.ssh/id_ed25519"
                  className="w-full rounded-xl border border-white/10 bg-[#11111b] px-3 py-2 font-mono text-xs text-[#cdd6f4] outline-none focus:border-[#cba6f7]"
                />
              )}
            </div>
          )}

          {/* ProxyJump Configuration Section */}
          <div className="space-y-2.5 rounded-xl border border-white/10 bg-[#11111b]/60 p-3">
            <div className="flex items-center gap-1.5 text-xs font-medium text-[#cdd6f4]">
              <Route className="h-3.5 w-3.5 text-[#89b4fa]" />
              <span>경유 서버 (ProxyJump)</span>
            </div>

            <div className="grid grid-cols-3 gap-1.5 text-[11px]">
              {(
                [
                  { id: "none", label: "사용 안 함" },
                  { id: "saved_host", label: "저장된 서버 선택" },
                  { id: "inline", label: "직접 입력" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setProxyJumpMode(opt.id);
                    setValidationError(null);
                  }}
                  className={`rounded-lg border px-2 py-1.5 font-medium transition ${
                    proxyJumpMode === opt.id
                      ? "border-[#89b4fa] bg-[#89b4fa]/15 text-[#89b4fa]"
                      : "border-white/10 bg-[#181825] text-[#a6adc8] hover:border-white/20"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {proxyJumpMode === "saved_host" && (
              <div className="space-y-1.5">
                {eligibleJumpHosts.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-white/10 px-2.5 py-2 text-[11px] text-[#7f849c]">
                    선택 가능한 서버가 없습니다. 먼저 경유(Bastion) 서버를 추가하거나{" "}
                    <strong>직접 입력</strong> 모드를 사용해 주세요.
                  </p>
                ) : (
                  <select
                    value={jumpHostId}
                    onChange={(e) => {
                      setJumpHostId(e.target.value);
                      setValidationError(null);
                    }}
                    className="w-full rounded-xl border border-white/10 bg-[#181825] px-2.5 py-2 text-xs text-[#cdd6f4] outline-none focus:border-[#89b4fa]"
                  >
                    <option value="">경유 서버를 선택하세요...</option>
                    {eligibleJumpHosts.map((h) => (
                      <option key={h.id} value={h.id}>
                        {h.name} ({h.username}@{h.host}:{h.ssh_port})
                      </option>
                    ))}
                  </select>
                )}
                {jumpPreview && (
                  <div className="rounded-lg bg-[#181825]/90 px-2.5 py-1.5 font-mono text-[10px] text-[#89b4fa]">
                    연결 경로: {jumpPreview}
                  </div>
                )}
              </div>
            )}

            {proxyJumpMode === "inline" && (
              <div className="space-y-2.5 rounded-xl border border-white/10 bg-[#181825]/70 p-2.5">
                <div className="grid grid-cols-3 gap-2">
                  <div className="col-span-2">
                    <label className="mb-1 block text-[11px] text-[#a6adc8]">
                      경유 호스트 / IP *
                    </label>
                    <input
                      type="text"
                      value={inlineHost}
                      onChange={(e) => setInlineHost(e.target.value)}
                      placeholder="bastion.example.com"
                      className="w-full rounded-lg border border-white/10 bg-[#11111b] px-2.5 py-1.5 text-xs text-[#cdd6f4] outline-none focus:border-[#89b4fa]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[#a6adc8]">SSH 포트</label>
                    <input
                      type="number"
                      value={inlinePort}
                      onChange={(e) => setInlinePort(e.target.value)}
                      className="w-full rounded-lg border border-white/10 bg-[#11111b] px-2.5 py-1.5 text-xs text-[#cdd6f4] outline-none focus:border-[#89b4fa]"
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] text-[#a6adc8]">사용자 이름 *</label>
                  <input
                    type="text"
                    value={inlineUsername}
                    onChange={(e) => setInlineUsername(e.target.value)}
                    placeholder="ubuntu"
                    className="w-full rounded-lg border border-white/10 bg-[#11111b] px-2.5 py-1.5 text-xs text-[#cdd6f4] outline-none focus:border-[#89b4fa]"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-[11px] text-[#a6adc8]">경유 서버 인증 방식</label>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => setInlineAuthMode("password")}
                      className={`flex items-center justify-center gap-1.5 rounded-lg border px-2 py-1.5 text-[11px] font-medium transition ${
                        inlineAuthMode === "password"
                          ? "border-[#89b4fa] bg-[#89b4fa]/15 text-[#89b4fa]"
                          : "border-white/10 bg-[#11111b] text-[#a6adc8] hover:border-white/20"
                      }`}
                    >
                      <Lock className="h-3 w-3" /> 비밀번호
                    </button>
                    <button
                      type="button"
                      onClick={() => setInlineAuthMode("private_key")}
                      className={`flex items-center justify-center gap-1.5 rounded-lg border px-2 py-1.5 text-[11px] font-medium transition ${
                        inlineAuthMode === "private_key"
                          ? "border-[#89b4fa] bg-[#89b4fa]/15 text-[#89b4fa]"
                          : "border-white/10 bg-[#11111b] text-[#a6adc8] hover:border-white/20"
                      }`}
                    >
                      <KeyRound className="h-3 w-3" /> SSH 개인키
                    </button>
                  </div>
                </div>

                {inlineAuthMode === "private_key" && (
                  <div className="space-y-1.5">
                    <div className="flex gap-2 text-[10px]">
                      <button
                        type="button"
                        onClick={() => setInlineKeySource("pem")}
                        className={`rounded px-2 py-0.5 ${
                          inlineKeySource === "pem"
                            ? "bg-[#89b4fa]/20 text-[#89b4fa]"
                            : "text-[#7f849c] hover:text-[#cdd6f4]"
                        }`}
                      >
                        키 내용 붙여넣기 (모바일 권장)
                      </button>
                      <button
                        type="button"
                        onClick={() => setInlineKeySource("path")}
                        className={`rounded px-2 py-0.5 ${
                          inlineKeySource === "path"
                            ? "bg-[#89b4fa]/20 text-[#89b4fa]"
                            : "text-[#7f849c] hover:text-[#cdd6f4]"
                        }`}
                      >
                        파일 경로 (PC)
                      </button>
                    </div>
                    {inlineKeySource === "pem" ? (
                      <textarea
                        rows={3}
                        value={inlineKeyData}
                        onChange={(e) => setInlineKeyData(e.target.value)}
                        placeholder="-----BEGIN OPENSSH PRIVATE KEY-----..."
                        className="w-full rounded-lg border border-white/10 bg-[#11111b] p-2 font-mono text-[10px] text-[#cdd6f4] outline-none focus:border-[#89b4fa]"
                      />
                    ) : (
                      <input
                        type="text"
                        value={inlineKeyPath}
                        onChange={(e) => setInlineKeyPath(e.target.value)}
                        placeholder="~/.ssh/id_ed25519"
                        className="w-full rounded-lg border border-white/10 bg-[#11111b] px-2.5 py-1.5 font-mono text-[11px] text-[#cdd6f4] outline-none focus:border-[#89b4fa]"
                      />
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {hasSavedCreds && (
            <label className="flex cursor-pointer items-center justify-between rounded-xl border border-white/10 bg-[#11111b]/70 px-3 py-2 text-xs">
              <span className="text-[#a6adc8]">저장된 비밀번호 삭제</span>
              <input
                type="checkbox"
                checked={clearSavedPassword}
                onChange={(e) => setClearSavedPassword(e.target.checked)}
                className="h-4 w-4 accent-[#f38ba8]"
              />
            </label>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-white/10 px-4 py-2 text-xs text-[#a6adc8] hover:bg-white/5"
            >
              취소
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-xl bg-[#cba6f7] px-4 py-2 text-xs font-semibold text-[#11111b] hover:bg-[#b4befe] disabled:opacity-50"
            >
              {saving ? "저장 중..." : "저장"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
