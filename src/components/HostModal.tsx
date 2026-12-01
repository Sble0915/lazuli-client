import React, { useState } from "react";
import { X, Server, KeyRound, Lock } from "lucide-react";
import type { HostProfile } from "../types/protocol";

interface HostModalProps {
  initial?: HostProfile | null;
  onClose: () => void;
  onSave: (profile: HostProfile) => Promise<void>;
}

export const HostModal: React.FC<HostModalProps> = ({ initial, onClose, onSave }) => {
  const [name, setName] = useState(initial?.name ?? "");
  const [host, setHost] = useState(initial?.host ?? "");
  const [sshPort, setSshPort] = useState(String(initial?.ssh_port ?? 22));
  const [rdpPort, setRdpPort] = useState(String(initial?.rdp_port ?? 3389));
  const [username, setUsername] = useState(initial?.username ?? "ubuntu");
  const [authMode, setAuthMode] = useState<"password" | "private_key">(
    initial?.auth_mode ?? "password"
  );
  const [keyPath, setKeyPath] = useState(initial?.key_path ?? "~/.ssh/id_ed25519");
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!host.trim() || !username.trim()) return;
    setSaving(true);
    try {
      await onSave({
        id: initial?.id ?? "",
        name: name.trim() || `${username}@${host.trim()}`,
        host: host.trim(),
        ssh_port: Number.parseInt(sshPort, 10) || 22,
        rdp_port: Number.parseInt(rdpPort, 10) || 3389,
        username: username.trim(),
        auth_mode: authMode,
        key_path: authMode === "private_key" ? keyPath.trim() : null,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4">
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#181825] p-6 shadow-2xl">
        <div className="mb-5 flex items-center justify-between">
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

        <form onSubmit={handleSubmit} className="space-y-4 text-sm">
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
              <label className="mb-1 block text-xs text-[#a6adc8]">원격 RDP 포트</label>
              <input
                type="number"
                value={rdpPort}
                onChange={(e) => setRdpPort(e.target.value)}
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
            <div>
              <label className="mb-1 block text-xs text-[#a6adc8]">개인키 경로</label>
              <input
                type="text"
                value={keyPath}
                onChange={(e) => setKeyPath(e.target.value)}
                placeholder="~/.ssh/id_ed25519"
                className="w-full rounded-xl border border-white/10 bg-[#11111b] px-3 py-2 font-mono text-xs text-[#cdd6f4] outline-none focus:border-[#cba6f7]"
              />
            </div>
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
