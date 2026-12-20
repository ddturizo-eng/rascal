//! Herramientas de tareas para Claude (servidor MCP `rascal`, ver `rascal_core::host`).
//!
//! Claude ve las tareas del proyecto, las crea y edita, cambia su estado a mano (bloqueada con
//! motivo, hecha, descartada o sin marca) y prepara intentos de una tarea (worktree y rama
//! listos para abrir). Lo irreversible no es herramienta: aprobar, cerrar con evidencia e
//! integrar los decide el usuario en Rascal.
//!
//! Cada cambio exporta el roadmap como si lo hubiera hecho el usuario desde el panel Tareas.

use std::fmt::Write as _;

use rascal_core::attempt::NewAttempt;
use rascal_core::host::{HostTools, ToolDef};
use rascal_core::task::{ExportMode, MarkBy, MarkState, Task};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::agent::{project_root, Agents};

pub struct TaskTools {
    app: AppHandle,
    project: String,
    /// Intento en el que corre la sesión.
    attempt: i64,
}

impl TaskTools {
    pub fn new(app: AppHandle, project: String, attempt: i64) -> Self {
        TaskTools { app, project, attempt }
    }

    fn agents(&self) -> tauri::State<'_, Agents> {
        self.app.state::<Agents>()
    }

    fn task(&self, args: &Value) -> Result<Task, String> {
        let key = arg(args, "key")?.trim().to_ascii_uppercase();
        self.agents().attempts()?.task_by_key(&self.project, &key)?.ok_or_else(|| format!("no hay ninguna tarea {key} en este proyecto: usa tasks_list"))
    }

    fn exported(&self) {
        let _ = crate::tasks::export(&self.app, &self.agents(), &self.project, ExportMode::Auto);
    }
}

fn arg<'a>(args: &'a Value, key: &str) -> Result<&'a str, String> {
    args.get(key).and_then(Value::as_str).filter(|s| !s.trim().is_empty()).ok_or_else(|| format!("falta `{key}`"))
}

fn opt<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(Value::as_str).filter(|s| !s.trim().is_empty())
}

/// Una línea por tarea: clave, estado, título, marca e intentos.
fn line(t: &Task) -> String {
    let mut s = format!("{} [{}] {}", t.key, t.state.as_str(), t.title);
    if let Some(m) = &t.mark {
        let by = if m.by == MarkBy::Claude { "Claude" } else { "el usuario" };
        let _ = write!(s, " (marcada por {by}{})", m.note.as_deref().map(|n| format!(": {n}")).unwrap_or_default());
    }
    if !t.attempts.is_empty() {
        let names: Vec<String> = t.attempts.iter().map(|a| format!("{} {:?}", a.name, a.state).to_lowercase()).collect();
        let _ = write!(s, " · intentos: {}", names.join(", "));
    }
    s
}

fn detail(t: &Task) -> String {
    let mut s = format!("{}\nTítulo: {}\nEstado: {} ({})\nCriterio de aceptación:\n{}\n", t.key, t.title, t.state.label(), t.state.as_str(), t.acceptance);
    if let Some(m) = &t.mark {
        let by = if m.by == MarkBy::Claude { "Claude" } else { "el usuario" };
        let _ = writeln!(s, "Marcada a mano por {by}{}", m.note.as_deref().map(|n| format!(": {n}")).unwrap_or_default());
    }
    for a in &t.attempts {
        let _ = writeln!(s, "Intento {} ({}): {:?}{}", a.name, a.agent, a.state, a.note.as_deref().map(|n| format!(" — {n}")).unwrap_or_default());
    }
    if let Some(c) = &t.closed_by {
        let _ = writeln!(s, "Cerrada con evidencia por el intento {c}.");
    }
    s
}

impl HostTools for TaskTools {
    fn tools(&self) -> Vec<ToolDef> {
        let key = json!({ "type": "string", "description": "Clave de la tarea, por ejemplo RAS-3" });
        vec![
            ToolDef {
                name: "tasks_list",
                description: "Lista las tareas del proyecto en Rascal con su clave, estado, título e intentos. Por defecto solo las abiertas. Estados: pending, ready (intento preparado), running, review (cambios por revisar), blocked, done, discarded, closed (cerrada con evidencia).",
                input_schema: json!({ "type": "object", "properties": { "all": { "type": "boolean", "description": "Incluir cerradas, hechas y descartadas" } } }),
                read_only: true,
            },
            ToolDef {
                name: "task_get",
                description: "Detalle de una tarea: criterio de aceptación completo, marca e intentos.",
                input_schema: json!({ "type": "object", "properties": { "key": key }, "required": ["key"] }),
                read_only: true,
            },
            ToolDef {
                name: "task_create",
                description: "Crea una tarea en el proyecto. El criterio de aceptación debe poder comprobarse (un test, un comando, algo visible). Devuelve la clave.",
                input_schema: json!({ "type": "object", "properties": {
                    "title": { "type": "string", "description": "Título corto, en imperativo" },
                    "acceptance": { "type": "string", "description": "Criterio de aceptación comprobable" },
                }, "required": ["title", "acceptance"] }),
                read_only: false,
            },
            ToolDef {
                name: "task_update",
                description: "Cambia el título o el criterio de una tarea abierta.",
                input_schema: json!({ "type": "object", "properties": {
                    "key": key, "title": { "type": "string" }, "acceptance": { "type": "string" },
                }, "required": ["key"] }),
                read_only: false,
            },
            ToolDef {
                name: "task_set_state",
                description: "Marca el estado de una tarea: review cuando terminaste el trabajo y comprobaste su criterio de aceptación (note con la evidencia: qué comprobaste y cómo; si tu intento no tenía tarea, queda ligado a esta), blocked (note con el motivo), done (hecha fuera de Rascal, sin intento), discarded, o pending para quitar la marca y volver al estado que dan sus intentos. Para la tarea en la que trabajas usa review, nunca done: el cierre con evidencia lo hace el usuario. Una tarea cerrada no se puede marcar.",
                input_schema: json!({ "type": "object", "properties": {
                    "key": key,
                    "state": { "type": "string", "enum": ["review", "pending", "blocked", "done", "discarded"] },
                    "note": { "type": "string", "description": "Evidencia (review) o motivo (blocked); obligatoria en ambos" },
                }, "required": ["key", "state"] }),
                read_only: false,
            },
            ToolDef {
                name: "task_start",
                description: "Prepara un intento nuevo de la tarea: una rama y un worktree propios, listos para que el usuario abra la sesión desde Rascal. No abre otro agente ni toca tu intento actual.",
                input_schema: json!({ "type": "object", "properties": {
                    "key": key,
                    "base": { "type": "string", "description": "Rama o commit de partida; por defecto el HEAD del proyecto" },
                }, "required": ["key"] }),
                read_only: false,
            },
        ]
    }

    fn call(&self, name: &str, args: &Value) -> Result<String, String> {
        let store = self.agents().attempts()?;
        match name {
            "tasks_list" => {
                let all = args.get("all").and_then(Value::as_bool).unwrap_or(false);
                let tasks = store.tasks(&self.project)?;
                let shown: Vec<&Task> = tasks.iter().filter(|t| all || t.state.open()).collect();
                if shown.is_empty() {
                    let hidden = tasks.len();
                    return Ok(if hidden > 0 { format!("No hay tareas abiertas ({hidden} cerradas, hechas o descartadas: usa all=true).") } else { "El proyecto no tiene tareas.".into() });
                }
                Ok(shown.iter().map(|t| line(t)).collect::<Vec<_>>().join("\n"))
            }
            "task_get" => Ok(detail(&self.task(args)?)),
            "task_create" => {
                let t = store.create_task(&self.project, arg(args, "title")?, arg(args, "acceptance")?)?;
                self.exported();
                Ok(format!("Creada {}: {}", t.key, t.title))
            }
            "task_update" => {
                let t = self.task(args)?;
                let title = opt(args, "title").unwrap_or(&t.title);
                let acceptance = opt(args, "acceptance").unwrap_or(&t.acceptance);
                let t = store.update_task(t.id, title, acceptance)?;
                self.exported();
                Ok(format!("Actualizada.\n{}", detail(&t)))
            }
            "task_set_state" => {
                let t = self.task(args)?;
                let mark = match arg(args, "state")? {
                    "pending" => None,
                    s => Some(MarkState::parse(s)?),
                };
                if mark == Some(MarkState::Review) {
                    if opt(args, "note").map(str::trim).unwrap_or_default().is_empty() {
                        return Err("para pasar una tarea a revisión hace falta la evidencia en note".into());
                    }
                    // Se trabajó en la sesión sin ligar el intento: se liga ahora (antes de marcar,
                    // porque ligar quita la marca), así la revisión tiene un intento que cerrar.
                    let a = store.get(self.attempt)?;
                    if a.task.is_none() {
                        store.set_attempt_task(self.attempt, &t.key)?;
                    }
                }
                let t = store.mark_task(t.id, mark, opt(args, "note"), MarkBy::Claude)?;
                self.exported();
                Ok(format!("{} queda {}.", t.key, t.state.label().to_lowercase()))
            }
            "task_start" => {
                let t = self.task(args)?;
                if let Some(reason) = store.export_blocker(&self.project)? {
                    return Err(reason);
                }
                let repo = project_root(&self.app, &self.project)?;
                let a = store.create(NewAttempt {
                    project: self.project.clone(),
                    repo,
                    task: Some(t.key.clone()),
                    agent: "claude".into(),
                    base_ref: opt(args, "base").unwrap_or_default().to_string(),
                })?;
                self.exported();
                Ok(format!(
                    "Intento {} preparado para {} en la rama {} desde {} ({}). El usuario lo abre desde Rascal (Tareas o la lista de intentos).",
                    a.name,
                    t.key,
                    a.branch,
                    a.base_ref,
                    &a.base_commit[..7.min(a.base_commit.len())]
                ))
            }
            other => Err(format!("herramienta desconocida: {other}")),
        }
    }

    fn instructions(&self) -> Option<String> {
        let store = self.agents().attempts().ok()?;
        let a = store.get(self.attempt).ok()?;
        let task = match a.task.as_deref().and_then(|k| store.task_by_key(&self.project, k).ok().flatten()) {
            Some(t) => format!(", que es de la tarea {}: {}", t.key, t.title),
            None => ", sin tarea asociada".into(),
        };
        Some(format!(
            "Trabajas dentro de Rascal, en el intento {} (rama {}){task}. Las tareas del proyecto se gestionan con las herramientas mcp__rascal__ (tasks_list, task_get, task_create, task_update, task_set_state, task_start): úsalas cuando el usuario hable de tareas, pendientes o roadmap, y no edites docs/rascal-tasks.md, lo genera Rascal. Cuando termines el trabajo de una tarea y compruebes su criterio de aceptación, márcala con task_set_state state=review y la evidencia en note (qué comprobaste y cómo); no la dejes pendiente ni la marques done. Aprobar, cerrar con evidencia e integrar lo decide el usuario en Rascal.",
            a.name, a.branch
        ))
    }
}
