mod commands;
mod platform;
mod state;

use state::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::new())
        .invoke_handler(tauri::generate_handler![
            commands::hosts_list,
            commands::hosts_save,
            commands::hosts_delete,
            commands::ssh_connect,
            commands::ssh_cancel_connect,
            commands::ssh_write,
            commands::ssh_resize,
            commands::ssh_disconnect,
            commands::tunnel_info,
            commands::sftp_list,
            commands::sftp_mkdir,
            commands::sftp_delete,
            commands::sftp_rename,
            commands::sftp_upload,
            commands::sftp_upload_bytes,
            commands::sftp_download,
            commands::rdp_launch,
            commands::rdp_embedded_connect,
            commands::rdp_embedded_input,
            commands::rdp_embedded_disconnect,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Lazuli Client");
}
