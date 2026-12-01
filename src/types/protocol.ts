export interface HostProfile {
  id: string;
  name: string;
  host: string;
  ssh_port: number;
  rdp_port: number;
  username: string;
  auth_mode: "password" | "private_key";
  key_path?: string | null;
}

export interface ConnectResponse {
  session_id: string;
  local_rdp_port: number;
  remote_rdp_port: number;
}

export interface SftpEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  modified?: number | null;
  permissions?: number | null;
}

export interface SftpListResponse {
  path: string;
  entries: SftpEntry[];
}

export interface SftpTransferProgress {
  transfer_id: string;
  direction: "upload" | "download";
  filename: string;
  transferred: number;
  total: number;
  done: boolean;
}

export type ViewMode = "cli" | "sftp" | "split";

export interface SessionTab {
  sessionId: string;
  host: HostProfile;
  localRdpPort: number;
  remoteRdpPort: number;
  viewMode: ViewMode;
  connected: boolean;
  activeApp?: string | null;
}

export type OscLazuliEvent =
  | { type: "ready"; id: string; app: string; port: number }
  | { type: "closed"; id: string; code: number };
