import type { OscLazuliEvent } from "../types/protocol";

function decodeOscField(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Parses OSC 777 payloads emitted by `lazuli-app`:
 *   lazuli;ready;id=<id>;app=<encoded>;port=3389
 *   lazuli;closed;id=<id>;code=<exit_code>
 */
export function parseOsc777(payload: string): OscLazuliEvent | null {
  const parts = payload.split(";");
  if (parts.length < 3 || parts[0] !== "lazuli") {
    return null;
  }

  const kind = parts[1];
  let id = "";
  let app = "";
  let port = 3389;
  let code = 0;

  for (let i = 2; i < parts.length; i++) {
    const idx = parts[i].indexOf("=");
    if (idx === -1) continue;
    const key = parts[i].slice(0, idx);
    const val = parts[i].slice(idx + 1);
    if (key === "id") id = decodeOscField(val);
    else if (key === "app") app = decodeOscField(val);
    else if (key === "port") {
      const parsed = Number.parseInt(val, 10);
      if (!Number.isNaN(parsed)) port = parsed;
    } else if (key === "code") {
      const parsed = Number.parseInt(val, 10);
      if (!Number.isNaN(parsed)) code = parsed;
    }
  }

  if (kind === "ready" && id) {
    return { type: "ready", id, app, port };
  }
  if (kind === "closed" && id) {
    return { type: "closed", id, code };
  }
  return null;
}
