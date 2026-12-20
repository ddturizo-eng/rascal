//! Tareas del proyecto y su roadmap en Markdown (SPEC-001).
//!
//! Una tarea tiene una clave estable (`RAS-3`), un título y un criterio de aceptación. Sus
//! intentos son los del mismo proyecto cuyo campo `task` es esa clave. El estado de la tarea
//! **se deriva** de sus intentos, así que no puede desincronizarse de ellos:
//!
//! ```text
//! pendiente ─▶ en ejecución ─▶ en revisión ─▶ cerrada
//!                  │  ▲             │
//!                  ▼  └─(reintento)─┤
//!               bloqueada ◀─────────┘
//! ```
//!
//! - Sin intentos: `pending`. Con un intento cerrado: `closed` (y no admite más intentos).
//! - Si no, manda el último intento: `creating`/`ready` → `ready` (preparado, sin agente aún);
//!   `active`/`checking` → `running`; `stopped` → `review` (hay cambios que revisar o un check
//!   que pasar); `blocked`/`failed` → `blocked`. El reintento explícito es un intento nuevo.
//!
//! ## Marca a mano
//!
//! El usuario o Claude pueden marcar una tarea como bloqueada (con motivo), en revisión (con la
//! evidencia de que se cumple el criterio: lo usa Claude al terminar), hecha fuera de Rascal o
//! descartada ([`TaskMark`]). La marca manda sobre el estado derivado salvo sobre
//! `closed`: un cierre con evidencia no se tapa. Crear un intento de la tarea quita la marca.
//!
//! ## Exportación
//!
//! `docs/rascal-tasks.md` en el checkout principal, con clave, título y estado: nada de logs,
//! credenciales ni evidencias. El contenido es determinista (sin fechas), y la exportación
//! está pendiente siempre que su hash difiera del último escrito: un cambio visible no se
//! puede perder aunque Rascal caiga, porque la próxima pasada lo vuelve a generar desde el
//! estado vigente.
//!
//! Escritura segura: se anota el hash que se va a escribir (`pending_hash`), se escribe un
//! temporal en la misma carpeta y se renombra encima; después se confirma (`last_hash`). Un
//! archivo cuyo hash no es ni el último ni el pendiente es ajeno o se editó fuera: no se toca,
//! y la exportación queda en `conflict` hasta que el usuario decide (sobrescribir o pausar).

use std::path::{Path, PathBuf};

use rusqlite::{params, OptionalExtension};
use serde::Serialize;

use crate::attempt::{db_err, now_ms, AttemptState, Attempts};
use crate::git::sha256_hex;

/// Ruta del roadmap exportado, relativa a la raíz del proyecto.
pub const EXPORT_PATH: &str = "docs/rascal-tasks.md";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TaskState {
    Pending,
    /// Tiene un intento preparado (worktree y rama) sin agente todavía.
    Ready,
    Running,
    Review,
    Closed,
    Blocked,
    /// Marcada hecha a mano, sin cierre con evidencia en Rascal.
    Done,
    Discarded,
}

impl TaskState {
    pub fn label(self) -> &'static str {
        match self {
            TaskState::Pending => "Pendiente",
            TaskState::Ready => "Preparada",
            TaskState::Running => "En ejecución",
            TaskState::Review => "En revisión",
            TaskState::Closed => "Cerrada",
            TaskState::Blocked => "Bloqueada",
            TaskState::Done => "Hecha",
            TaskState::Discarded => "Descartada",
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            TaskState::Pending => "pending",
            TaskState::Ready => "ready",
            TaskState::Running => "running",
            TaskState::Review => "review",
            TaskState::Closed => "closed",
            TaskState::Blocked => "blocked",
            TaskState::Done => "done",
            TaskState::Discarded => "discarded",
        }
    }

    /// Sigue abierta: hay trabajo por hacer o por revisar.
    pub fn open(self) -> bool {
        !matches!(self, TaskState::Closed | TaskState::Done | TaskState::Discarded)
    }

    fn derive(attempts: &[TaskAttempt], mark: Option<&TaskMark>) -> TaskState {
        if attempts.iter().any(|a| a.state == AttemptState::Closed) {
            return TaskState::Closed;
        }
        if let Some(m) = mark {
            return m.state.into();
        }
        match attempts.last().map(|a| a.state) {
            None => TaskState::Pending,
            Some(AttemptState::Creating | AttemptState::Ready) => TaskState::Ready,
            Some(AttemptState::Active | AttemptState::Checking) => TaskState::Running,
            Some(AttemptState::Stopped) => TaskState::Review,
            Some(AttemptState::Blocked | AttemptState::Failed) => TaskState::Blocked,
            Some(AttemptState::Closed) => TaskState::Closed,
        }
    }
}

/// Estado que se marca a mano.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum MarkState {
    Blocked,
    /// Claude comprobó el criterio de aceptación: falta que el usuario revise y cierre.
    Review,
    Done,
    Discarded,
}

impl MarkState {
    pub fn parse(s: &str) -> Result<MarkState, String> {
        match s {
            "blocked" => Ok(MarkState::Blocked),
            "review" => Ok(MarkState::Review),
            "done" => Ok(MarkState::Done),
            "discarded" => Ok(MarkState::Discarded),
            other => Err(format!("estado desconocido: {other} (blocked, review, done, discarded o pending para quitar la marca)")),
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            MarkState::Blocked => "blocked",
            MarkState::Review => "review",
            MarkState::Done => "done",
            MarkState::Discarded => "discarded",
        }
    }
}

impl From<MarkState> for TaskState {
    fn from(m: MarkState) -> TaskState {
        match m {
            MarkState::Blocked => TaskState::Blocked,
            MarkState::Review => TaskState::Review,
            MarkState::Done => TaskState::Done,
            MarkState::Discarded => TaskState::Discarded,
        }
    }
}

/// Quién marcó la tarea.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum MarkBy {
    User,
    Claude,
}

impl MarkBy {
    fn as_str(self) -> &'static str {
        match self {
            MarkBy::User => "user",
            MarkBy::Claude => "claude",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskMark {
    pub state: MarkState,
    /// Motivo (obligatorio al bloquear).
    pub note: Option<String>,
    pub by: MarkBy,
    pub at: i64,
}

/// Intento de una tarea, resumido.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskAttempt {
    pub id: i64,
    pub name: String,
    pub agent: String,
    pub state: AttemptState,
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: i64,
    pub project: String,
    /// Clave estable: `RAS-3`. Es el prefijo de las ramas de sus intentos.
    pub key: String,
    pub title: String,
    pub acceptance: String,
    pub state: TaskState,
    /// Del más antiguo al más reciente.
    pub attempts: Vec<TaskAttempt>,
    /// Intento cuyo cierre cerró la tarea (su evidencia está en `closures` y `checks`).
    pub closed_by: Option<String>,
    /// Estado marcado a mano, si lo hay (también cuando un cierre con evidencia lo tapa).
    pub mark: Option<TaskMark>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ExportState {
    /// El archivo refleja el estado vigente.
    Ok,
    /// Hay cambios sin escribir todavía.
    Pending,
    /// El destino es ajeno a Rascal o se editó fuera: espera una decisión del usuario.
    Conflict,
    /// La última escritura falló (ruta inaccesible, archivo ocupado…). Se reintenta sola.
    Error,
    /// El usuario pausó la exportación.
    Paused,
}

impl ExportState {
    fn as_str(self) -> &'static str {
        match self {
            ExportState::Ok => "ok",
            ExportState::Pending => "pending",
            ExportState::Conflict => "conflict",
            ExportState::Error => "error",
            ExportState::Paused => "paused",
        }
    }

    fn parse(s: &str) -> ExportState {
        match s {
            "ok" => ExportState::Ok,
            "conflict" => ExportState::Conflict,
            "error" => ExportState::Error,
            "paused" => ExportState::Paused,
            _ => ExportState::Pending,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportStatus {
    pub path: PathBuf,
    pub state: ExportState,
    pub error: Option<String>,
}

/// Cómo exportar.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExportMode {
    /// Pasada normal: no escribe si hay conflicto o pausa.
    Auto,
    /// El usuario aceptó reemplazar el archivo en conflicto (y reanuda si estaba en pausa).
    Overwrite,
}

/// `id, project, key, title, acceptance, created_at, updated_at`, y la marca.
type TaskRow = (i64, String, String, String, String, i64, i64, Option<TaskMark>);

struct ExportRecord {
    state: ExportState,
    last_hash: Option<String>,
    pending_hash: Option<String>,
    error: Option<String>,
}

/// Prefijo de las claves: hasta tres letras o cifras del id del proyecto, en mayúsculas.
fn key_prefix(project: &str) -> String {
    let p: String = project.chars().filter(|c| c.is_ascii_alphanumeric()).take(3).collect::<String>().to_ascii_uppercase();
    if p.is_empty() {
        "T".into()
    } else {
        p
    }
}

/// Texto de una celda de tabla Markdown en una sola línea.
fn cell(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ").replace('\\', "\\\\").replace('|', "\\|")
}

fn render(project: &str, tasks: &[Task]) -> String {
    let mut out = format!(
        "<!-- Generado por Rascal para el proyecto «{}». No lo edites: Rascal lo reescribe. -->\n\n# Tareas\n\n| ID | Título | Estado |\n|---|---|---|\n",
        cell(project)
    );
    for t in tasks {
        out.push_str(&format!("| {} | {} | {} |\n", cell(&t.key), cell(&t.title), t.state.label()));
    }
    out
}

impl Attempts {
    fn task_attempts(&self, project: &str, key: &str) -> Result<Vec<TaskAttempt>, String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT id, name, agent, state, note FROM attempts WHERE project = ?1 AND task = ?2 ORDER BY id").map_err(db_err)?;
        let rows = stmt
            .query_map(params![project, key], |r| {
                Ok(TaskAttempt { id: r.get(0)?, name: r.get(1)?, agent: r.get(2)?, state: AttemptState::parse(&r.get::<_, String>(3)?), note: r.get(4)? })
            })
            .map_err(db_err)?;
        rows.collect::<Result<_, _>>().map_err(db_err)
    }

    fn task_from_row(&self, row: TaskRow) -> Result<Task, String> {
        let (id, project, key, title, acceptance, created_at, updated_at, mark) = row;
        let attempts = self.task_attempts(&project, &key)?;
        let state = TaskState::derive(&attempts, mark.as_ref());
        let closed_by = attempts.iter().find(|a| a.state == AttemptState::Closed).map(|a| a.name.clone());
        Ok(Task { id, project, key, title, acceptance, state, attempts, closed_by, mark, created_at, updated_at })
    }

    fn task_rows(&self, sql: &str, p: impl rusqlite::Params) -> Result<Vec<TaskRow>, String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(sql).map_err(db_err)?;
        let rows = stmt
            .query_map(p, |r| {
                let mark = match r.get::<_, Option<String>>(7)?.as_deref().map(MarkState::parse) {
                    Some(Ok(state)) => Some(TaskMark {
                        state,
                        note: r.get(8)?,
                        by: if r.get::<_, Option<String>>(9)?.as_deref() == Some("claude") { MarkBy::Claude } else { MarkBy::User },
                        at: r.get::<_, Option<i64>>(10)?.unwrap_or_default(),
                    }),
                    _ => None,
                };
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, mark))
            })
            .map_err(db_err)?;
        rows.collect::<Result<_, _>>().map_err(db_err)
    }

    const TASK_COLS: &'static str = "id, project, key, title, acceptance, created_at, updated_at, mark, mark_note, mark_by, mark_at";

    /// Tareas del proyecto, en orden de creación.
    pub fn tasks(&self, project: &str) -> Result<Vec<Task>, String> {
        let rows = self.task_rows(&format!("SELECT {} FROM tasks WHERE project = ?1 ORDER BY id", Self::TASK_COLS), [project])?;
        rows.into_iter().map(|r| self.task_from_row(r)).collect()
    }

    pub fn task(&self, id: i64) -> Result<Task, String> {
        let row = self.task_rows(&format!("SELECT {} FROM tasks WHERE id = ?1", Self::TASK_COLS), [id])?.into_iter().next().ok_or_else(|| format!("la tarea {id} no existe"))?;
        self.task_from_row(row)
    }

    pub fn task_by_key(&self, project: &str, key: &str) -> Result<Option<Task>, String> {
        match self.task_rows(&format!("SELECT {} FROM tasks WHERE project = ?1 AND key = ?2", Self::TASK_COLS), params![project, key])?.into_iter().next() {
            Some(r) => self.task_from_row(r).map(Some),
            None => Ok(None),
        }
    }

    /// Crea una tarea con la siguiente clave libre del proyecto.
    pub fn create_task(&self, project: &str, title: &str, acceptance: &str) -> Result<Task, String> {
        let (title, acceptance) = (title.trim(), acceptance.trim());
        if title.is_empty() {
            return Err("la tarea necesita un título".into());
        }
        if acceptance.is_empty() {
            return Err("la tarea necesita un criterio de aceptación".into());
        }
        let prefix = key_prefix(project);
        let id = {
            let mut conn = self.conn.lock().unwrap();
            let tx = conn.transaction().map_err(db_err)?;
            let n: i64 = tx.query_row("SELECT COUNT(*) FROM tasks WHERE project = ?1", [project], |r| r.get(0)).map_err(db_err)?;
            let mut n = n + 1;
            let key = loop {
                let candidate = format!("{prefix}-{n}");
                let taken: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM tasks WHERE project = ?1 AND key = ?2)", params![project, candidate], |r| r.get(0)).map_err(db_err)?;
                if !taken {
                    break candidate;
                }
                n += 1;
            };
            let now = now_ms();
            tx.execute(
                "INSERT INTO tasks (project, key, title, acceptance, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
                params![project, key, title, acceptance, now],
            )
            .map_err(db_err)?;
            let id = tx.last_insert_rowid();
            tx.commit().map_err(db_err)?;
            id
        };
        self.task(id)
    }

    /// Cambia título y criterio. Una tarea cerrada no se edita: su cierre se aprobó con ellos.
    pub fn update_task(&self, id: i64, title: &str, acceptance: &str) -> Result<Task, String> {
        let (title, acceptance) = (title.trim(), acceptance.trim());
        if title.is_empty() || acceptance.is_empty() {
            return Err("la tarea necesita título y criterio de aceptación".into());
        }
        if self.task(id)?.state == TaskState::Closed {
            return Err("la tarea está cerrada".into());
        }
        let conn = self.conn.lock().unwrap();
        conn.execute("UPDATE tasks SET title = ?2, acceptance = ?3, updated_at = ?4 WHERE id = ?1", params![id, title, acceptance, now_ms()]).map_err(db_err)?;
        drop(conn);
        self.task(id)
    }

    /// Marca la tarea a mano (`Some`) o quita la marca (`None`). Bloquear pide un motivo. Una
    /// tarea cerrada con evidencia no se marca: su cierre ya dice cómo terminó.
    pub fn mark_task(&self, id: i64, mark: Option<MarkState>, note: Option<&str>, by: MarkBy) -> Result<Task, String> {
        let task = self.task(id)?;
        if task.state == TaskState::Closed {
            return Err(format!("la tarea {} está cerrada con evidencia", task.key));
        }
        let note = note.map(str::trim).filter(|n| !n.is_empty());
        if mark == Some(MarkState::Blocked) && note.is_none() {
            return Err("para bloquear una tarea hace falta el motivo".into());
        }
        if mark == Some(MarkState::Review) && note.is_none() {
            return Err("para pasar una tarea a revisión hace falta la evidencia: qué se comprobó del criterio".into());
        }
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE tasks SET mark = ?2, mark_note = ?3, mark_by = ?4, mark_at = ?5, updated_at = ?5 WHERE id = ?1",
            params![id, mark.map(MarkState::as_str), mark.and(note), mark.map(|_| by.as_str()), now_ms()],
        )
        .map_err(db_err)?;
        drop(conn);
        self.task(id)
    }

    /// Asocia a una tarea un intento que no tenía ninguna (se trabaja en ella en la sesión en
    /// curso). Quita la marca a mano, como empezar un intento de la tarea.
    pub fn set_attempt_task(&self, attempt: i64, key: &str) -> Result<crate::attempt::Attempt, String> {
        let a = self.get(attempt)?;
        if let Some(t) = &a.task {
            return Err(format!("el intento {} ya es de la tarea {t}", a.name));
        }
        if matches!(a.state, AttemptState::Closed | AttemptState::Failed) {
            return Err(format!("el intento {} está cerrado", a.name));
        }
        if self.task_by_key(&a.project, key)?.is_none() {
            return Err(format!("no hay ninguna tarea {key} en este proyecto"));
        }
        self.guard_new_attempt(&a.project, key)?;
        let conn = self.conn.lock().unwrap();
        conn.execute("UPDATE attempts SET task = ?2, updated_at = ?3 WHERE id = ?1 AND task IS NULL", params![attempt, key, now_ms()]).map_err(db_err)?;
        conn.execute("UPDATE tasks SET mark = NULL, mark_note = NULL, mark_by = NULL, mark_at = NULL WHERE project = ?1 AND key = ?2", params![a.project, key]).map_err(db_err)?;
        drop(conn);
        self.get(attempt)
    }

    /// Una tarea cerrada no admite más intentos.
    pub(crate) fn guard_new_attempt(&self, project: &str, key: &str) -> Result<(), String> {
        match self.task_by_key(project, key)? {
            Some(t) if t.state == TaskState::Closed => Err(format!("la tarea {key} ya está cerrada")),
            _ => Ok(()),
        }
    }

    /// Markdown del roadmap con el estado vigente.
    pub fn render_tasks(&self, project: &str) -> Result<String, String> {
        Ok(render(project, &self.tasks(project)?))
    }

    fn export_record(&self, project: &str) -> Result<Option<ExportRecord>, String> {
        let conn = self.conn.lock().unwrap();
        conn.query_row("SELECT state, last_hash, pending_hash, error FROM task_exports WHERE project = ?1", [project], |r| {
            Ok(ExportRecord { state: ExportState::parse(&r.get::<_, String>(0)?), last_hash: r.get(1)?, pending_hash: r.get(2)?, error: r.get(3)? })
        })
        .optional()
        .map_err(db_err)
    }

    fn save_export(&self, project: &str, path: &Path, state: ExportState, last: Option<&str>, pending: Option<&str>, error: Option<&str>) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO task_exports (project, path, state, last_hash, pending_hash, error, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(project) DO UPDATE SET path = ?2, state = ?3, last_hash = ?4, pending_hash = ?5, error = ?6, updated_at = ?7",
            params![project, path.to_string_lossy(), state.as_str(), last, pending, error, now_ms()],
        )
        .map_err(db_err)?;
        Ok(())
    }

    /// Estado de la exportación sin escribir nada. `None` si el proyecto nunca tuvo tareas.
    pub fn export_status(&self, project: &str, root: &Path) -> Result<Option<ExportStatus>, String> {
        let path = root.join(EXPORT_PATH);
        let rec = self.export_record(project)?;
        let Some(rec) = rec else {
            return Ok(if self.tasks(project)?.is_empty() { None } else { Some(ExportStatus { path, state: ExportState::Pending, error: None }) });
        };
        let state = match rec.state {
            ExportState::Ok if rec.last_hash.as_deref() != Some(&sha256_hex(self.render_tasks(project)?.as_bytes())) => ExportState::Pending,
            s => s,
        };
        Ok(Some(ExportStatus { path, state, error: rec.error }))
    }

    /// Si la exportación está en conflicto, el motivo: lanzar un agente o un check sobre el
    /// proyecto requiere antes una decisión explícita (sobrescribir o pausar).
    pub fn export_blocker(&self, project: &str) -> Result<Option<String>, String> {
        Ok(match self.export_record(project)? {
            Some(r) if r.state == ExportState::Conflict => Some(format!(
                "la exportación de tareas está en conflicto ({}): sobrescríbela o pausa la exportación desde el panel Tareas",
                r.error.unwrap_or_else(|| EXPORT_PATH.into())
            )),
            _ => None,
        })
    }

    /// Pausa la exportación (el archivo queda como esté) o la reanuda.
    pub fn pause_export(&self, project: &str, root: &Path, paused: bool) -> Result<Option<ExportStatus>, String> {
        let rec = self.export_record(project)?;
        let (last, pending) = rec.as_ref().map(|r| (r.last_hash.clone(), r.pending_hash.clone())).unwrap_or_default();
        let path = root.join(EXPORT_PATH);
        if paused {
            self.save_export(project, &path, ExportState::Paused, last.as_deref(), pending.as_deref(), None)?;
        } else if rec.is_some_and(|r| r.state == ExportState::Paused) {
            // Al reanudar, la siguiente pasada vuelve a comprobar el archivo.
            self.save_export(project, &path, ExportState::Pending, last.as_deref(), pending.as_deref(), None)?;
        }
        self.export_status(project, root)
    }

    /// Escribe el roadmap si hace falta. Serializada por proyecto (toda la exportación ocurre
    /// con `export_lock`), y nunca reemplaza un archivo ajeno o editado fuera en modo `Auto`.
    pub fn export_tasks(&self, project: &str, root: &Path, mode: ExportMode) -> Result<Option<ExportStatus>, String> {
        let _guard = self.export_lock.lock().unwrap();
        let path = root.join(EXPORT_PATH);
        let rec = self.export_record(project)?;
        let tasks = self.tasks(project)?;
        if rec.is_none() && tasks.is_empty() {
            return Ok(None);
        }
        let (last, pending) = rec.as_ref().map(|r| (r.last_hash.clone(), r.pending_hash.clone())).unwrap_or_default();
        if mode == ExportMode::Auto && rec.as_ref().is_some_and(|r| matches!(r.state, ExportState::Conflict | ExportState::Paused)) {
            return self.export_status(project, root);
        }
        let content = render(project, &tasks);
        let hash = sha256_hex(content.as_bytes());
        // Nada nuevo que escribir: no se toca el disco (la pasada periódica cae casi siempre aquí).
        if mode == ExportMode::Auto && rec.as_ref().is_some_and(|r| r.state == ExportState::Ok && r.last_hash.as_deref() == Some(hash.as_str())) {
            return Ok(Some(ExportStatus { path, state: ExportState::Ok, error: None }));
        }
        let fail = |state: ExportState, msg: String| -> Result<Option<ExportStatus>, String> {
            self.save_export(project, &path, state, last.as_deref(), pending.as_deref(), Some(&msg))?;
            self.export_status(project, root)
        };
        // Lo que hay en el destino.
        match std::fs::read(&path) {
            Ok(existing) => {
                let current = sha256_hex(&existing);
                if current == hash {
                    self.save_export(project, &path, ExportState::Ok, Some(&hash), None, None)?;
                    return self.export_status(project, root);
                }
                let ours = last.as_deref() == Some(current.as_str()) || pending.as_deref() == Some(current.as_str());
                if !ours && mode == ExportMode::Auto {
                    let why = if rec.as_ref().and_then(|r| r.last_hash.as_ref()).is_some() || String::from_utf8_lossy(&existing).starts_with("<!-- Generado por Rascal") {
                        format!("{EXPORT_PATH} se editó fuera de Rascal")
                    } else {
                        format!("{EXPORT_PATH} ya existe y no es de Rascal")
                    };
                    return fail(ExportState::Conflict, why);
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return fail(ExportState::Error, format!("no se pudo leer {}: {e}", path.display())),
        }
        // Intención primero: si Rascal cae tras renombrar, el archivo se reconoce como propio.
        self.save_export(project, &path, ExportState::Pending, last.as_deref(), Some(&hash), rec.as_ref().and_then(|r| r.error.as_deref()))?;
        let dir = path.parent().unwrap_or(root);
        let tmp = dir.join(".rascal-tasks.md.tmp");
        let written = std::fs::create_dir_all(dir).and_then(|_| std::fs::write(&tmp, &content)).and_then(|_| std::fs::rename(&tmp, &path));
        if let Err(e) = written {
            let _ = std::fs::remove_file(&tmp);
            return fail(ExportState::Error, format!("no se pudo escribir {}: {e}", path.display()));
        }
        self.save_export(project, &path, ExportState::Ok, Some(&hash), None, None)?;
        self.export_status(project, root)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::attempt::NewAttempt;
    use crate::git::tests::temp_repo;

    fn store(name: &str) -> (Attempts, PathBuf) {
        let repo = temp_repo(&format!("task-{name}"));
        let data = repo.with_extension("data");
        let _ = std::fs::remove_dir_all(&data);
        let s = Attempts::open(&data.join("rascal.sqlite"), data.join("attempts"), data.join("worktrees")).unwrap();
        (s, repo)
    }

    fn attempt(s: &Attempts, repo: &Path, project: &str, key: &str) -> Result<crate::attempt::Attempt, String> {
        s.create(NewAttempt { project: project.into(), repo: repo.to_path_buf(), task: Some(key.into()), agent: "claude".into(), base_ref: String::new() })
    }

    #[test]
    fn keys_are_stable_and_per_project() {
        let (s, _) = store("keys");
        let a = s.create_task("rascal", "Tablero", "Se ve el tablero").unwrap();
        let b = s.create_task("rascal", "Exportar", "Existe el archivo").unwrap();
        let c = s.create_task("averyn", "Login", "Entra").unwrap();
        assert_eq!((a.key.as_str(), b.key.as_str(), c.key.as_str()), ("RAS-1", "RAS-2", "AVE-1"));
        assert_eq!(s.tasks("rascal").unwrap().iter().map(|t| t.key.as_str()).collect::<Vec<_>>(), ["RAS-1", "RAS-2"]);
        assert!(s.create_task("rascal", " ", "x").is_err());
        assert!(s.create_task("rascal", "x", "").is_err());
        let a = s.update_task(a.id, "Tablero de tareas", "Se ve").unwrap();
        assert_eq!((a.key.as_str(), a.title.as_str()), ("RAS-1", "Tablero de tareas"));
    }

    #[test]
    fn state_follows_attempts_and_closed_tasks_refuse_new_attempts() {
        let (s, repo) = store("state");
        let t = s.create_task("demo", "Saludo", "saludo.txt dice hola").unwrap();
        assert_eq!(t.state, TaskState::Pending);
        let a = attempt(&s, &repo, "demo", &t.key).unwrap();
        assert_eq!(a.name, "DEM-1-1");
        assert_eq!(s.task(t.id).unwrap().state, TaskState::Ready);
        s.begin_session(a.id).unwrap();
        assert_eq!(s.task(t.id).unwrap().state, TaskState::Running);
        s.end_session(a.id, false).unwrap();
        assert_eq!(s.task(t.id).unwrap().state, TaskState::Blocked);
        s.reconcile(a.id).unwrap();
        assert_eq!(s.task(t.id).unwrap().state, TaskState::Review);
        // Cierre a mano (el flujo con check está probado en `check`).
        s.conn.lock().unwrap().execute("UPDATE attempts SET state = 'closed' WHERE id = ?1", [a.id]).unwrap();
        let t = s.task(t.id).unwrap();
        assert_eq!((t.state, t.closed_by.as_deref()), (TaskState::Closed, Some("DEM-1-1")));
        assert!(attempt(&s, &repo, "demo", &t.key).unwrap_err().contains("cerrada"));
        assert!(s.update_task(t.id, "otro", "otro").is_err());
        // Las tareas de otro proyecto con la misma clave no se mezclan.
        let other = s.create_task("demo2", "x", "y").unwrap();
        assert_eq!(s.task(other.id).unwrap().state, TaskState::Pending);
    }

    #[test]
    fn marks_override_derived_state_but_not_a_closure() {
        let (s, repo) = store("mark");
        let t = s.create_task("demo", "Saludo", "saludo.txt dice hola").unwrap();
        assert!(s.mark_task(t.id, Some(MarkState::Blocked), Some("  "), MarkBy::Claude).unwrap_err().contains("motivo"));
        let b = s.mark_task(t.id, Some(MarkState::Blocked), Some("falta la API"), MarkBy::Claude).unwrap();
        assert_eq!(b.state, TaskState::Blocked);
        assert_eq!(b.mark.as_ref().map(|m| (m.by, m.note.as_deref())), Some((MarkBy::Claude, Some("falta la API"))));
        let d = s.mark_task(t.id, Some(MarkState::Discarded), None, MarkBy::User).unwrap();
        assert!(!d.state.open());
        assert_eq!(s.mark_task(t.id, None, Some("ignorada"), MarkBy::User).unwrap().state, TaskState::Pending);
        // Empezar un intento quita la marca.
        s.mark_task(t.id, Some(MarkState::Done), None, MarkBy::User).unwrap();
        let a = attempt(&s, &repo, "demo", &t.key).unwrap();
        let t2 = s.task(t.id).unwrap();
        assert_eq!((t2.state, t2.mark.is_none()), (TaskState::Ready, true));
        // Un cierre con evidencia no se marca ni se tapa.
        s.conn.lock().unwrap().execute("UPDATE attempts SET state = 'closed' WHERE id = ?1", [a.id]).unwrap();
        assert!(s.mark_task(t.id, Some(MarkState::Discarded), None, MarkBy::User).unwrap_err().contains("cerrada"));
        assert_eq!(s.task(t.id).unwrap().state, TaskState::Closed);
    }

    #[test]
    fn a_running_attempt_can_take_a_task_once() {
        let (s, repo) = store("link");
        let t = s.create_task("demo", "Saludo", "saludo.txt dice hola").unwrap();
        s.mark_task(t.id, Some(MarkState::Blocked), Some("espera"), MarkBy::User).unwrap();
        let a = s.create(NewAttempt { project: "demo".into(), repo: repo.clone(), task: None, agent: "claude".into(), base_ref: String::new() }).unwrap();
        s.begin_session(a.id).unwrap();
        assert!(s.set_attempt_task(a.id, "DEM-9").unwrap_err().contains("no hay"));
        let linked = s.set_attempt_task(a.id, &t.key).unwrap();
        assert_eq!(linked.task.as_deref(), Some(t.key.as_str()));
        let t = s.task(t.id).unwrap();
        assert_eq!((t.state, t.mark.is_none()), (TaskState::Running, true));
        let other = s.create_task("demo", "Otra", "x").unwrap();
        assert!(s.set_attempt_task(a.id, &other.key).unwrap_err().contains("ya es de la tarea"));
        // Claude termina: con la sesión abierta la tarea no se queda «en ejecución», pasa a
        // revisión con su evidencia, que es obligatoria.
        assert!(s.mark_task(t.id, Some(MarkState::Review), None, MarkBy::Claude).unwrap_err().contains("evidencia"));
        let r = s.mark_task(t.id, Some(MarkState::Review), Some("cargo test pasa"), MarkBy::Claude).unwrap();
        assert_eq!((r.state, r.state.open()), (TaskState::Review, true));
        // El cierre con evidencia sigue mandando.
        s.conn.lock().unwrap().execute("UPDATE attempts SET state = 'closed' WHERE id = ?1", [a.id]).unwrap();
        assert_eq!(s.task(t.id).unwrap().state, TaskState::Closed);
    }

    #[test]
    fn export_writes_converges_and_respects_foreign_files() {
        let (s, repo) = store("export");
        let path = repo.join(EXPORT_PATH);
        assert_eq!(s.export_tasks("demo", &repo, ExportMode::Auto).unwrap(), None, "sin tareas no se crea nada");
        assert!(!path.exists());

        let t = s.create_task("demo", "Pipe | y\nsalto", "ok").unwrap();
        assert_eq!(s.export_status("demo", &repo).unwrap().unwrap().state, ExportState::Pending);
        let st = s.export_tasks("demo", &repo, ExportMode::Auto).unwrap().unwrap();
        assert_eq!(st.state, ExportState::Ok);
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("| DEM-1 | Pipe \\| y salto | Pendiente |"), "{text}");
        assert!(!repo.join("docs/.rascal-tasks.md.tmp").exists());

        // Un cambio visible deja la exportación pendiente y la siguiente pasada converge.
        attempt(&s, &repo, "demo", &t.key).unwrap();
        assert_eq!(s.export_status("demo", &repo).unwrap().unwrap().state, ExportState::Pending);
        s.export_tasks("demo", &repo, ExportMode::Auto).unwrap();
        assert!(std::fs::read_to_string(&path).unwrap().contains("Preparada"));

        // Edición externa: no se sobrescribe y bloquea agentes y checks hasta decidir.
        std::fs::write(&path, "mis notas\n").unwrap();
        s.create_task("demo", "Otra", "ok").unwrap();
        let st = s.export_tasks("demo", &repo, ExportMode::Auto).unwrap().unwrap();
        assert_eq!(st.state, ExportState::Conflict);
        assert!(st.error.unwrap().contains("se editó fuera"));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "mis notas\n");
        assert!(s.export_blocker("demo").unwrap().is_some());
        // En conflicto, las pasadas automáticas no reintentan.
        assert_eq!(s.export_tasks("demo", &repo, ExportMode::Auto).unwrap().unwrap().state, ExportState::Conflict);
        // Pausar libera el bloqueo sin tocar el archivo; sobrescribir lo reemplaza.
        assert_eq!(s.pause_export("demo", &repo, true).unwrap().unwrap().state, ExportState::Paused);
        assert!(s.export_blocker("demo").unwrap().is_none());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "mis notas\n");
        assert_eq!(s.export_tasks("demo", &repo, ExportMode::Overwrite).unwrap().unwrap().state, ExportState::Ok);
        assert!(std::fs::read_to_string(&path).unwrap().contains("DEM-2"));
    }

    #[test]
    fn preexisting_foreign_file_is_not_overwritten() {
        let (s, repo) = store("foreign");
        let path = repo.join(EXPORT_PATH);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "# Roadmap mío\n").unwrap();
        s.create_task("demo", "x", "y").unwrap();
        let st = s.export_tasks("demo", &repo, ExportMode::Auto).unwrap().unwrap();
        assert_eq!(st.state, ExportState::Conflict);
        assert!(st.error.unwrap().contains("no es de Rascal"));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "# Roadmap mío\n");
    }

    #[test]
    fn crash_between_write_and_confirmation_converges() {
        let (s, repo) = store("crash");
        let path = repo.join(EXPORT_PATH);
        s.create_task("demo", "x", "y").unwrap();
        s.export_tasks("demo", &repo, ExportMode::Auto).unwrap();
        s.create_task("demo", "z", "w").unwrap();
        // Simula la caída: el archivo nuevo quedó escrito y solo la intención llegó a la base.
        let content = s.render_tasks("demo").unwrap();
        let hash = sha256_hex(content.as_bytes());
        std::fs::write(&path, &content).unwrap();
        let last = s.export_record("demo").unwrap().unwrap().last_hash;
        s.save_export("demo", &path, ExportState::Pending, last.as_deref(), Some(&hash), None).unwrap();
        // Otro cambio antes de la siguiente pasada: el archivo se reconoce como propio.
        s.create_task("demo", "v", "u").unwrap();
        assert_eq!(s.export_tasks("demo", &repo, ExportMode::Auto).unwrap().unwrap().state, ExportState::Ok);
        assert!(std::fs::read_to_string(&path).unwrap().contains("DEM-3"));
    }

    #[test]
    fn unwritable_destination_keeps_the_previous_file() {
        let (s, repo) = store("busy");
        let path = repo.join(EXPORT_PATH);
        s.create_task("demo", "x", "y").unwrap();
        s.export_tasks("demo", &repo, ExportMode::Auto).unwrap();
        let before = std::fs::read_to_string(&path).unwrap();
        // `docs/.rascal-tasks.md.tmp` como carpeta: la escritura del temporal falla.
        std::fs::create_dir_all(repo.join("docs/.rascal-tasks.md.tmp")).unwrap();
        s.create_task("demo", "z", "w").unwrap();
        let st = s.export_tasks("demo", &repo, ExportMode::Auto).unwrap().unwrap();
        assert_eq!(st.state, ExportState::Error, "{st:?}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), before);
        assert!(s.export_blocker("demo").unwrap().is_none(), "un error de escritura no bloquea agentes");
        // Al quitar el obstáculo, la siguiente pasada converge.
        std::fs::remove_dir_all(repo.join("docs/.rascal-tasks.md.tmp")).unwrap();
        assert_eq!(s.export_tasks("demo", &repo, ExportMode::Auto).unwrap().unwrap().state, ExportState::Ok);
        assert!(std::fs::read_to_string(&path).unwrap().contains("DEM-2"));
    }
}
