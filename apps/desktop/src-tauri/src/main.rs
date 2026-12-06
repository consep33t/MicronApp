#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::Mutex;
use tauri::{Manager, RunEvent};
use tauri_plugin_shell::process::CommandChild;
use tauri_plugin_shell::ShellExt;

struct SidecarState(Mutex<Option<CommandChild>>);

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .manage(SidecarState(Mutex::new(None)))
        .setup(|app| {
            let parent_pid = std::process::id().to_string();
            let workspace = std::env::current_dir()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_else(|_| ".".to_string());

            if let Ok(cmd) = app.shell().sidecar("micron-engine") {
                if let Ok((_rx, child)) = cmd
                    .args(["--workspace", &workspace, "--parent-pid", &parent_pid])
                    .spawn()
                {
                    if let Ok(mut guard) = app.state::<SidecarState>().0.lock() {
                        *guard = Some(child);
                    }
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building micronApp Tauri shell");

    app.run(|app_handle, event| {
        if let RunEvent::ExitRequested { .. } = event {
            if let Ok(mut guard) = app_handle.state::<SidecarState>().0.lock() {
                if let Some(child) = guard.take() {
                    let _ = child.kill();
                }
            }
        }
    });
}
