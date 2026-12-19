//! Tareas del proyecto y roadmap en Markdown (SPEC-001). El trabajo lo hace
//! `rascal_core::task`; aquí se exponen los comandos y la pasada de exportación.
//!
//! La exportación corre después de cada cambio hecho desde aquí y, además, en una pasada
//! periódica: el estado de una tarea sale de sus intentos, que cambian en el panel de agente
//! y en el de check sin pasar por este módulo.

use std::time::Duration;

use rascal_core::task::{ExportMode, ExportStatus, MarkBy, MarkState, Task};
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::agent::{project_root, Agents};

/// Cada cuánto se comprueba si hay exportaciones pendientes.
const EXPORT_EVERY: Duration = Duration::from_secs(2);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskBoard {
    tasks: Vec<Task>,
    /// `None` si el proyecto nunca tuvo tareas (no hay archivo que exportar).
    export: Option<ExportStatus>,
}

fn board(app: &AppHandle, agents: &Agents, project: &str) -> Result<TaskBoard, String> {
    let store = agents.attempts()?;
    let root = project_root(app, project)?;
    Ok(TaskBoard { tasks: store.tasks(project)?, export: store.export_status(project, &root)? })
}

/// Exporta si hace falta. Un fallo queda en el estado de la exportación, no en la acción.
pub(crate) fn export(app: &AppHandle, agents: &Agents, project: &str, mode: ExportMode) -> Result<(), String> {
    let root = project_root(app, project)?;
    agents.attempts()?.export_tasks(project, &root, mode)?;
    Ok(())
}

/// Tareas del proyecto con su estado y el de la exportación. Solo lee.
#[tauri::command(async)]
pub fn tasks_list(app: AppHandle, agents: State<'_, Agents>, project: String) -> Result<TaskBoard, String> {
    board(&app, &agents, &project)
}

#[tauri::command(async)]
pub fn task_create(app: AppHandle, agents: State<'_, Agents>, project: String, title: String, acceptance: String) -> Result<TaskBoard, String> {
    project_root(&app, &project)?;
    agents.attempts()?.create_task(&project, &title, &acceptance)?;
    let _ = export(&app, &agents, &project, ExportMode::Auto);
    board(&app, &agents, &project)
}

#[tauri::command(async)]
pub fn task_update(app: AppHandle, agents: State<'_, Agents>, project: String, id: i64, title: String, acceptance: String) -> Result<TaskBoard, String> {
    let store = agents.attempts()?;
    if store.task(id)?.project != project {
        return Err("la tarea no es de este proyecto".into());
    }
    store.update_task(id, &title, &acceptance)?;
    let _ = export(&app, &agents, &project, ExportMode::Auto);
    board(&app, &agents, &project)
}

/// Marca el estado de la tarea a mano (`blocked` con motivo, `done`, `discarded`) o la quita
/// (`pending`). Un intento nuevo de la tarea también la quita.
#[tauri::command(async)]
pub fn task_mark(app: AppHandle, agents: State<'_, Agents>, project: String, id: i64, state: String, note: Option<String>) -> Result<TaskBoard, String> {
    let store = agents.attempts()?;
    if store.task(id)?.project != project {
        return Err("la tarea no es de este proyecto".into());
    }
    let mark = match state.as_str() {
        "pending" => None,
        s => Some(MarkState::parse(s)?),
    };
    store.mark_task(id, mark, note.as_deref(), MarkBy::User)?;
    let _ = export(&app, &agents, &project, ExportMode::Auto);
    board(&app, &agents, &project)
}

/// Asocia a una tarea el intento en curso que no tenía ninguna: se trabaja en ella en la
/// sesión abierta, sin crear otro intento.
#[tauri::command(async)]
pub fn attempt_set_task(app: AppHandle, agents: State<'_, Agents>, project: String, attempt: i64, task: String) -> Result<(), String> {
    let store = agents.attempts()?;
    if store.get(attempt)?.project != project {
        return Err("el intento no es de este proyecto".into());
    }
    let a = store.set_attempt_task(attempt, &task)?;
    agents.refresh_attempt(&project, a);
    let _ = export(&app, &agents, &project, ExportMode::Auto);
    Ok(())
}

/// Decisión del usuario sobre la exportación: `overwrite` reemplaza el archivo en conflicto
/// (y reanuda si estaba pausada); `pause` la detiene sin tocar el archivo; `resume` la reanuda.
#[tauri::command(async)]
pub fn tasks_export(app: AppHandle, agents: State<'_, Agents>, project: String, action: String) -> Result<TaskBoard, String> {
    let store = agents.attempts()?;
    let root = project_root(&app, &project)?;
    match action.as_str() {
        "overwrite" => {
            store.export_tasks(&project, &root, ExportMode::Overwrite)?;
        }
        "pause" => {
            store.pause_export(&project, &root, true)?;
        }
        "resume" => {
            store.pause_export(&project, &root, false)?;
            store.export_tasks(&project, &root, ExportMode::Auto)?;
        }
        other => return Err(format!("acción desconocida: {other}")),
    }
    board(&app, &agents, &project)
}

/// Pasada periódica: exporta los proyectos con cambios pendientes o con un error anterior.
pub fn start_export_loop(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(EXPORT_EVERY);
        let agents = app.state::<Agents>();
        if agents.attempts().is_err() {
            continue;
        }
        let Ok(projects) = crate::load_projects(&app) else { continue };
        for p in projects {
            if let Err(e) = export(&app, &agents, &p.id, ExportMode::Auto) {
                eprintln!("tareas de {}: {e}", p.id);
            }
        }
    });
}
