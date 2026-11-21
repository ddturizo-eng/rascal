use std::path::PathBuf;

use rascal_core::pty::{PtyId, PtyManager, SpawnOptions};
use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{Manager, RunEvent, State};

#[derive(Clone, Serialize)]
struct ExitEvent {
    code: Option<u32>,
}

/// Abre un shell en un PTY. La salida llega como bytes crudos por `on_data`
/// (ArrayBuffer en JS) y el fin del proceso por `on_exit`.
#[tauri::command]
fn pty_spawn(
    pty: State<'_, PtyManager>,
    cols: u16,
    rows: u16,
    cwd: Option<String>,
    on_data: Channel,
    on_exit: Channel<ExitEvent>,
) -> Result<PtyId, String> {
    let cwd = cwd.map(PathBuf::from).or_else(|| std::env::var_os("USERPROFILE").map(PathBuf::from));
    pty.spawn(
        SpawnOptions::default_shell(cols, rows, cwd),
        move |bytes| {
            let _ = on_data.send(InvokeResponseBody::Raw(bytes));
        },
        move |code| {
            let _ = on_exit.send(ExitEvent { code });
        },
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn pty_write(pty: State<'_, PtyManager>, id: PtyId, data: String) -> Result<(), String> {
    pty.write(id, data.as_bytes()).map_err(|e| e.to_string())
}

#[tauri::command]
fn pty_resize(pty: State<'_, PtyManager>, id: PtyId, cols: u16, rows: u16) -> Result<(), String> {
    pty.resize(id, cols, rows).map_err(|e| e.to_string())
}

#[tauri::command]
fn pty_kill(pty: State<'_, PtyManager>, id: PtyId) -> Result<(), String> {
    pty.kill(id).map_err(|e| e.to_string())
}

/// Aplica el efecto de vidrio de Windows 11 a la ventana principal.
/// Devuelve "mica", "acrylic" o "none" para que la UI elija su fondo.
#[tauri::command]
fn window_vibrancy(app: tauri::AppHandle) -> String {
    #[cfg(windows)]
    {
        if let Some(win) = app.get_webview_window("main") {
            let mode = std::env::var("RASCAL_VIBRANCY").unwrap_or_else(|_| "mica".into());
            let applied = match mode.as_str() {
                "acrylic" => window_vibrancy::apply_acrylic(&win, Some((16, 16, 18, 140))).map(|_| "acrylic"),
                "none" => Ok("none"),
                _ => window_vibrancy::apply_mica(&win, Some(true)).map(|_| "mica"),
            };
            return applied.unwrap_or("none").to_string();
        }
    }
    let _ = app;
    "none".into()
}

pub fn run() {
    let app = tauri::Builder::default()
        .manage(PtyManager::new())
        .invoke_handler(tauri::generate_handler![pty_spawn, pty_write, pty_resize, pty_kill, window_vibrancy])
        .build(tauri::generate_context!())
        .expect("error al construir Rascal");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            // Ningún shell queda vivo al cerrar la app.
            handle.state::<PtyManager>().kill_all();
        }
    });
}
