export type ProxyJumpMode = "none" | "saved_host" | "inline";

export interface InlineJumpConfig {
  host: string;
  ssh_port: number;
  username: string;
  auth_mode: "password" | "private_key";
  key_path?: string | null;
  key_data?: string | null;
  save_password?: boolean;
  saved_password?: string | null;
  saved_passphrase?: string | null;
}

export interface HostProfile {
  id: string;
  name: string;
  host: string;
  ssh_port: number;
  rdp_port: number;
  username: string;
  auth_mode: "password" | "private_key";
  key_path?: string | null;
  key_data?: string | null;
  save_password?: boolean;
  saved_password?: string | null;
  saved_passphrase?: string | null;
  saved_rdp_password?: string | null;
  proxy_jump_mode?: ProxyJumpMode;
  jump_host_id?: string | null;
  inline_jump?: InlineJumpConfig | null;
}

export interface ConnectResponse {
  session_id: string;
  local_rdp_port: number;
  remote_rdp_port: number;
  has_rdp_password: boolean;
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
  session_id?: string;
  transfer_id: string;
  direction: "upload" | "download";
  filename: string;
  transferred: number;
  total: number;
  done: boolean;
}

export type ViewMode = "cli" | "rdp" | "sftp" | "split_rdp" | "split_sftp";

export interface SessionTab {
  sessionId: string;
  host: HostProfile;
  localRdpPort: number;
  remoteRdpPort: number;
  hasRdpPassword: boolean;
  viewMode: ViewMode;
  connected: boolean;
  rdpLaunched: boolean;
  sftpLaunched: boolean;
  rdpConnectTrigger: number;
  activeApp?: string | null;
}

export type OscLazuliEvent =
  | { type: "ready"; id: string; app: string; port: number }
  | { type: "closed"; id: string; code: number };

export type RdpFrameEvent =
  | { type: "desktop_size"; width: number; height: number }
  | {
      type: "dirty_rect";
      x: number;
      y: number;
      width: number;
      height: number;
      rgba_b64: string;
    }
  | { type: "closed"; reason: string };

export type RdpInputCommand =
  | { type: "mouse_move"; x: number; y: number }
  | { type: "mouse_button"; x: number; y: number; button: number; pressed: boolean }
  | { type: "mouse_wheel"; x: number; y: number; delta_x: number; delta_y: number }
  | { type: "key_scancode"; scancode: number; extended: boolean; pressed: boolean }
  | { type: "unicode_text"; text: string }
  | { type: "resize"; width: number; height: number }
  | { type: "refresh_full" }
  | { type: "close" };

export interface UpdateInfo {
  current_version: string;
  latest_version: string;
  has_update: boolean;
  release_name: string;
  notes: string;
  published_at?: string | null;
  release_url: string;
  asset_name?: string | null;
  download_url?: string | null;
  sha256?: string | null;
  asset_size?: number | null;
  platform_key: string;
  can_auto_install: boolean;
}

export interface UpdateDownloadProgress {
  downloaded: number;
  total?: number | null;
  percent?: number | null;
}

export interface AppSettings {
  cli_ctrl_v_paste: boolean;
  cli_smart_ctrl_c: boolean;
  sftp_show_hidden: boolean;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  cli_ctrl_v_paste: false,
  cli_smart_ctrl_c: false,
  sftp_show_hidden: false,
};

declare global {
  interface Window {
    LazuliAndroid?: {
      setActiveSessionCount: (count: number) => void;
      copyFileToContentUri?: (
        tempPath: string,
        contentUri: string,
        callbackId: string
      ) => void;
    };
    __lazuliAndroidCopyCallback?: (
      callbackId: string,
      ok: boolean,
      errorMessage: string
    ) => void;
  }
}
