mod commands;
// Shared adb-shell plumbing (timeouts, remote quoting, getprop parsing) for
// the service modules below.
mod adbutil;
// Device Detection Service (Home tab device facts).
mod device_info;
// Root Detection / Root Feasibility / Emulator Detection / Root Manager /
// Victor Module / Performance Optimization services.
mod root;
// DEX Desktop Service / Application Manager / Media Service / DEX file
// manager.
mod dex;
// Windows-only: drag the borderless scrcpy window with the mouse
// (Ctrl+Alt+Shift+W).
#[cfg(target_os = "windows")]
mod grab;
// Cross-platform global OS shortcuts (e.g. Ctrl+Alt+Shift+C to recentre the
// active mirror window), shared with grab.rs's Windows-only drag toggle.
mod shortcuts;
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::Manager;
use tokio::process::Child;

#[cfg(target_os = "linux")]
use std::os::unix::process::CommandExt;

pub struct ScrcpyState {
    pub processes: Mutex<HashMap<String, Child>>,
    pub active_device: Mutex<Option<String>>,
    /// A raw window position captured by `stop_scrcpy` right before it kills
    /// the process (the window is still exactly where the user left it at
    /// that instant), handed off to the run_scrcpy monitor loop so it can
    /// apply its already-learned decoration offset instead of persisting its
    /// own periodic sample, which can be a few seconds stale. See
    /// `resolve_window_pos_to_persist` in commands.rs.
    pub final_capture_hint: Mutex<HashMap<String, (i32, i32)>>,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Fix for white screen on Linux (Wayland/NVIDIA)
    #[cfg(target_os = "linux")]
    {
        if std::env::var("WEBKIT_DISABLE_COMPOSITING_MODE").is_err() {
            std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
        }

        // Workaround for AppImage blank UI on Fedora/Wayland
        // Preload the host's libwayland-client.so.0 to prevent conflicts with bundled version
        // Checking whether it is an AppImage or not by checking APPDIR environment variable
        if std::env::var("APPDIR").is_ok() && std::env::var("WAYLAND_DISPLAY").is_ok() {
            let preload = std::env::var("LD_PRELOAD").unwrap_or_default();
            if !preload.contains("libwayland-client.so.0") {
                // checking host native libwayland-client.so.0 is loaded or not by checking LD_PRELOAD environment variable
                let paths = [
                    "/usr/lib64/libwayland-client.so.0",
                    "/usr/lib/x86_64-linux-gnu/libwayland-client.so.0",
                    "/usr/lib/libwayland-client.so.0",
                ];
                for path in paths {
                    // if host native libwayland-client.so.0 is found it will be loaded instead of bundled version
                    if std::path::Path::new(path).exists() {
                        let mut new_preload = preload;
                        if !new_preload.is_empty() {
                            new_preload.push(':');
                        }
                        new_preload.push_str(path);
                        std::env::set_var("LD_PRELOAD", &new_preload);

                        let current_exe = std::env::current_exe().unwrap_or_else(|_| {
                            std::path::PathBuf::from(std::env::args().next().unwrap())
                        });
                        let mut cmd = std::process::Command::new(current_exe);
                        cmd.args(std::env::args().skip(1));
                        let _ = cmd.exec();
                        break;
                    }
                }
            }
        }
    }

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        // The global-shortcut plugin must be registered on the builder (its
        // setup wires the OS hotkey manager on the main thread). Individual
        // shortcuts are registered below in setup.
        .plugin(shortcuts::plugin());

    builder
        .setup(|app| {
            // Capture the app handle before anything else: commands that run
            // before a window exists (e.g. scrcpy/adb binary resolution in
            // commands::get_binary_path) use it to find the bundled resource
            // directory (scrcpy-bin/) shipped inside the installers.
            commands::set_app_handle(app.handle().clone());

            app.manage(ScrcpyState {
                processes: Mutex::new(HashMap::new()),
                active_device: Mutex::new(None),
                final_capture_hint: Mutex::new(HashMap::new()),
            });

            // Ctrl+Alt+Shift+C (recentre the active mirror window) on every
            // platform, plus Ctrl+Alt+Shift+W (drag the borderless window) on
            // Windows. Non-fatal if a shortcut fails to register.
            if let Err(e) = shortcuts::register(app.handle()) {
                eprintln!("[shortcuts] failed to register global shortcuts: {e}");
            }

            // Windows-only: start the drag-follow thread backing Ctrl+Alt+Shift+W.
            #[cfg(target_os = "windows")]
            grab::register(app.handle());

            // Show splashscreen instantly
            if let Some(splash_window) = app.get_webview_window("splashscreen") {
                splash_window.show().unwrap();
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::greet,
            commands::check_scrcpy,
            commands::get_devices,
            commands::adb_connect,
            commands::get_mdns_devices,
            commands::adb_pair,
            commands::adb_shell,
            commands::push_file,
            commands::install_apk,
            commands::kill_adb,
            commands::run_scrcpy,
            commands::stop_scrcpy,
            commands::recenter_scrcpy_window,
            commands::set_active_device,
            commands::download_scrcpy,
            commands::list_scrcpy_options,
            commands::get_render_drivers,
            commands::get_videos_dir,
            commands::save_report,
            commands::get_scrcpy_bin_dir,
            commands::run_terminal_command,
            commands::check_scrcpy_update,
            // Device Detection Service (Home tab).
            device_info::get_device_overview,
            // Root services (Root tab).
            root::get_root_status,
            root::get_root_feasibility,
            root::list_root_modules,
            root::open_root_manager,
            root::victor_module_status,
            root::victor_module_remove,
            root::get_performance_capabilities,
            root::apply_performance_profile,
            root::restore_performance_snapshot,
            // DEX services (DEX tab).
            dex::list_installed_apps,
            dex::get_display_ids,
            dex::launch_app_on_display,
            dex::stop_app,
            dex::media_dispatch,
            dex::set_media_volume,
            dex::get_media_session,
            dex::dex_list_dir,
            dex::dex_mkdir,
            dex::dex_delete,
            dex::dex_pull_file,
            close_splashscreen,
            get_app_version
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[tauri::command]
fn get_app_version(app: tauri::AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
async fn close_splashscreen(window: tauri::Window) {
    // Get the main window
    if let Some(main_window) = window.get_webview_window("main") {
        // Show the main window
        main_window.show().unwrap();
    }
    // Close the splashscreen window
    if let Some(splash_window) = window.get_webview_window("splashscreen") {
        splash_window.close().unwrap();
    }
}
