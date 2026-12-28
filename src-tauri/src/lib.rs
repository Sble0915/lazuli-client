mod commands;
mod platform;
mod state;

use state::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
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
            commands::sftp_download_to_temp,
            commands::rdp_launch,
            commands::rdp_embedded_connect,
            commands::rdp_embedded_input,
            commands::rdp_embedded_disconnect,
            commands::app_version,
            commands::app_check_update,
            commands::app_open_url,
            commands::app_download_and_install_update,
            commands::settings_get,
            commands::settings_save,
            commands::clipboard_read_text,
            commands::clipboard_write_text,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Lazuli Client");
}
