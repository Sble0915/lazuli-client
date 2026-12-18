import type { HostProfile } from "../types/protocol";

export interface ResolvedJumpHop {
  kind: "saved_host" | "inline";
  key: string;
  hostId?: string;
  label: string;
  host: string;
  ssh_port: number;
  username: string;
  auth_mode: "password" | "private_key";
  key_path?: string | null;
  key_data?: string | null;
  save_password: boolean;
  saved_password?: string | null;
  saved_passphrase?: string | null;
}

export type ResolveJumpResult =
  | { ok: true; hops: ResolvedJumpHop[] }
  | { ok: false; error: string };

const MAX_JUMP_HOPS = 5;

export function resolveJumpChain(
  target: HostProfile,
  allHosts: HostProfile[]
): ResolveJumpResult {
  const mode = target.proxy_jump_mode ?? "none";
  if (mode === "none") {
    return { ok: true, hops: [] };
  }

  if (mode === "inline") {
    const inline = target.inline_jump;
    if (!inline || !inline.host.trim() || !inline.username.trim()) {
      return {
        ok: false,
        error: "직접 입력한 경유 서버 정보가 올바르지 않습니다. 서버 설정을 확인해 주세요.",
      };
    }
    const port = inline.ssh_port || 22;
    return {
      ok: true,
      hops: [
        {
          kind: "inline",
          key: `inline:${target.id || "draft"}`,
          label: `${inline.username}@${inline.host}:${port}`,
          host: inline.host.trim(),
          ssh_port: port,
          username: inline.username.trim(),
          auth_mode: inline.auth_mode,
          key_path: inline.key_path ?? null,
          key_data: inline.key_data ?? null,
          save_password: Boolean(inline.save_password),
          saved_password: inline.saved_password ?? null,
          saved_passphrase: inline.saved_passphrase ?? null,
        },
      ],
    };
  }

  // mode === "saved_host"
  if (!target.jump_host_id) {
    return {
      ok: false,
      error: "설정된 경유 서버를 찾을 수 없습니다. 서버 설정에서 다시 선택해 주세요.",
    };
  }

  const hops: ResolvedJumpHop[] = [];
  const visited = new Set<string>();
  if (target.id) visited.add(target.id);

  let nextId: string | null | undefined = target.jump_host_id;

  while (nextId) {
    if (visited.has(nextId)) {
      return {
        ok: false,
        error: "경유 서버 순환 참조가 감지되었습니다. ProxyJump 설정을 확인해 주세요.",
      };
    }
    if (hops.length >= MAX_JUMP_HOPS) {
      return {
        ok: false,
        error: `경유 서버가 최대 단계(${MAX_JUMP_HOPS}홉)를 초과했습니다. ProxyJump 설정을 확인해 주세요.`,
      };
    }

    const cur = allHosts.find((h) => h.id === nextId);
    if (!cur) {
      return {
        ok: false,
        error: "설정된 경유 서버를 찾을 수 없습니다. 서버 설정에서 다시 선택해 주세요.",
      };
    }

    visited.add(cur.id);
    const port = cur.ssh_port || 22;
    hops.unshift({
      kind: "saved_host",
      key: `host:${cur.id}`,
      hostId: cur.id,
      label: cur.name || `${cur.username}@${cur.host}:${port}`,
      host: cur.host,
      ssh_port: port,
      username: cur.username,
      auth_mode: cur.auth_mode,
      key_path: cur.key_path ?? null,
      key_data: cur.key_data ?? null,
      save_password: Boolean(cur.save_password),
      saved_password: cur.saved_password ?? null,
      saved_passphrase: cur.saved_passphrase ?? null,
    });

    const curMode = cur.proxy_jump_mode ?? "none";
    if (curMode === "saved_host" && cur.jump_host_id) {
      nextId = cur.jump_host_id;
    } else if (curMode === "inline" && cur.inline_jump?.host.trim()) {
      const inline = cur.inline_jump;
      const inlinePort = inline.ssh_port || 22;
      if (hops.length >= MAX_JUMP_HOPS) {
        return {
          ok: false,
          error: `경유 서버가 최대 단계(${MAX_JUMP_HOPS}홉)를 초과했습니다. ProxyJump 설정을 확인해 주세요.`,
        };
      }
      hops.unshift({
        kind: "inline",
        key: `inline:${cur.id}`,
        label: `${inline.username}@${inline.host}:${inlinePort}`,
        host: inline.host.trim(),
        ssh_port: inlinePort,
        username: inline.username.trim(),
        auth_mode: inline.auth_mode,
        key_path: inline.key_path ?? null,
        key_data: inline.key_data ?? null,
        save_password: Boolean(inline.save_password),
        saved_password: inline.saved_password ?? null,
        saved_passphrase: inline.saved_passphrase ?? null,
      });
      nextId = null;
    } else {
      nextId = null;
    }
  }

  return { ok: true, hops };
}

export function wouldCreateCycle(
  editingHostId: string | null | undefined,
  candidateJumpId: string,
  allHosts: HostProfile[]
): boolean {
  if (editingHostId && editingHostId === candidateJumpId) {
    return true;
  }

  const visited = new Set<string>();
  let curId: string | null | undefined = candidateJumpId;

  while (curId) {
    if (editingHostId && curId === editingHostId) {
      return true;
    }
    if (visited.has(curId)) {
      return true;
    }
    visited.add(curId);

    const cur = allHosts.find((h) => h.id === curId);
    if (!cur) break;
    if ((cur.proxy_jump_mode ?? "none") === "saved_host" && cur.jump_host_id) {
      curId = cur.jump_host_id;
    } else {
      curId = null;
    }
  }

  return false;
}

export function formatJumpSummary(
  host: HostProfile,
  allHosts: HostProfile[]
): string | null {
  const mode = host.proxy_jump_mode ?? "none";
  if (mode === "none") return null;

  const resolved = resolveJumpChain(host, allHosts);
  if (!resolved.ok) {
    return "경유 서버 설정 오류";
  }
  if (resolved.hops.length === 0) return null;
  return resolved.hops.map((h) => h.label).join(" → ");
}

export function canAutoConnectWithSavedCreds(
  target: HostProfile,
  hops: ResolvedJumpHop[]
): boolean {
  const targetReady =
    Boolean(target.save_password) &&
    (target.auth_mode === "private_key" || Boolean(target.saved_password));
  if (!targetReady) return false;

  for (const hop of hops) {
    const hopReady =
      hop.save_password &&
      (hop.auth_mode === "private_key" || Boolean(hop.saved_password));
    if (!hopReady) return false;
  }

  return true;
}
