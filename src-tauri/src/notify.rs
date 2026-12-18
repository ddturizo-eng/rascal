//! Avisos de escritorio: un agente pide permiso, termina o falla un turno, el proceso del
//! agente se cierra solo, o termina un check.
//!
//! Solo se muestran si la ventana de Rascal no está activa: si el usuario la está mirando, el
//! panel ya lo dice. El usuario los apaga en el menú de apariencia (`settings.json`,
//! `notifications`). `RASCAL_NOTIFY_LOG` anota cada aviso, mostrado o no, en un archivo JSON
//! por línea: así lo comprueba `pnpm e2e` sin depender de la bandeja de Windows.
//!
//! En Windows, Tauri identifica la app por su id (`dev.rascal.app`) solo cuando está
//! instalada; con `pnpm tauri dev` el aviso sale a nombre de PowerShell.

use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::Serialize;
use tauri::{AppHandle, Manager};
use tauri_plugin_notification::NotificationExt;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Approval,
    TurnDone,
    TurnFailed,
    AgentClosed,
    CheckPassed,
    CheckFailed,
}

pub struct Notifier {
    enabled: AtomicBool,
}

impl Default for Notifier {
    fn default() -> Self {
        Notifier { enabled: AtomicBool::new(true) }
    }
}

#[derive(Serialize)]
struct LogLine<'a> {
    kind: Kind,
    project: &'a str,
    title: &'a str,
    body: &'a str,
    shown: bool,
}

fn settings_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(crate::data_dir(app)?.join("settings.json"))
}

fn read_settings(app: &AppHandle) -> serde_json::Value {
    settings_path(app).ok().and_then(|p| std::fs::read_to_string(p).ok()).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_else(|| serde_json::json!({}))
}

/// Lee la preferencia guardada al arrancar.
pub fn init(app: &AppHandle) {
    let on = read_settings(app).get("notifications").and_then(|v| v.as_bool()).unwrap_or(true);
    app.state::<Notifier>().enabled.store(on, Ordering::Relaxed);
}

/// Avisa del evento de `project`. Nunca falla: un aviso perdido no debe romper la sesión.
pub fn notify(app: &AppHandle, project: &str, kind: Kind, body: &str) {
    let name = crate::load_projects(app).ok().and_then(|ps| ps.into_iter().find(|p| p.id == project)).map(|p| p.name).unwrap_or_else(|| project.to_string());
    let title = format!("Rascal · {name}");
    let focused = app.get_webview_window("main").and_then(|w| w.is_focused().ok()).unwrap_or(false);
    let shown = app.state::<Notifier>().enabled.load(Ordering::Relaxed) && !focused;
    if shown {
        if let Err(e) = app.notification().builder().title(&title).body(body).show() {
            eprintln!("aviso: {e}");
        }
    }
    if let Some(path) = std::env::var_os("RASCAL_NOTIFY_LOG").filter(|p| !p.is_empty()) {
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
            let line = serde_json::to_string(&LogLine { kind, project, title: &title, body, shown }).unwrap_or_default();
            let _ = writeln!(f, "{line}");
        }
    }
}

#[tauri::command]
pub fn notifications_get(notifier: tauri::State<'_, Notifier>) -> bool {
    notifier.enabled.load(Ordering::Relaxed)
}

/// Activa o apaga los avisos y lo guarda en `settings.json`, sin tocar otras claves.
#[tauri::command]
pub fn notifications_set(app: AppHandle, notifier: tauri::State<'_, Notifier>, enabled: bool) -> Result<(), String> {
    let mut doc = read_settings(&app);
    if !doc.is_object() {
        doc = serde_json::json!({});
    }
    doc["notifications"] = serde_json::Value::Bool(enabled);
    let path = settings_path(&app)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_string_pretty(&doc).unwrap()).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
    notifier.enabled.store(enabled, Ordering::Relaxed);
    Ok(())
}
