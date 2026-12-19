//! Capa de intentos: un worktree y una rama por intento, con el bloqueo persistido en SQLite.
//!
//! Un intento es un agente trabajando en una tarea desde un commit base (ADR-003, SPEC-002,
//! SPEC-003). Su ciclo:
//!
//! ```text
//! creating ─▶ ready ─▶ active ─▶ stopped ─▶ active … (otra sesión en el mismo worktree)
//!    │          │        │          │
//!    ▼          └────────┼─────▶ checking ─▶ stopped ─(cierre aprobado)─▶ closed
//!  failed                ▼          │
//!                     blocked ◀─────┘ (detención sin confirmar)
//!                        └─(reconcile confirmado)─▶ stopped
//! ```
//!
//! - `checking`: corre el check obligatorio (SPEC-004, [`crate::check`]). Reserva el worktree
//!   igual que `active`: ni agente ni otro check hasta que termine.
//! - `closed`: cierre aprobado con evidencia. No admite más sesiones ni checks.
//!
//! - `active` se escribe **antes** de lanzar el agente (SPEC-002): si Rascal cae, el intento
//!   queda marcado y el registro de procesos (`ledger`) dice qué terminar.
//! - `blocked`: la detención no se confirmó. No se puede abrir otra sesión ni ejecutar checks en
//!   ese worktree hasta que `reconcile` confirme que no queda nada vivo.
//! - Rascal no integra, no hace push y no borra worktrees (SPEC-003): eso queda para el usuario.
//!
//! Esquema versionado con `PRAGMA user_version`.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;

use crate::git;

pub fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AttemptState {
    /// Fila escrita, worktree aún sin confirmar (una caída aquí se completa al reconciliar).
    Creating,
    /// Worktree listo, sin agente.
    Ready,
    /// Hay (o hubo, si Rascal cayó) un agente trabajando.
    Active,
    /// El agente se cerró y la detención está confirmada.
    Stopped,
    /// Detención sin confirmar: worktree bloqueado hasta reconciliar.
    Blocked,
    /// No se pudo crear el worktree.
    Failed,
    /// Corre el check obligatorio en el worktree.
    Checking,
    /// Cierre aprobado: check pasado sobre la huella vigente y aprobación humana.
    Closed,
}

impl AttemptState {
    fn as_str(self) -> &'static str {
        match self {
            AttemptState::Creating => "creating",
            AttemptState::Ready => "ready",
            AttemptState::Active => "active",
            AttemptState::Stopped => "stopped",
            AttemptState::Blocked => "blocked",
            AttemptState::Failed => "failed",
            AttemptState::Checking => "checking",
            AttemptState::Closed => "closed",
        }
    }

    pub(crate) fn parse(s: &str) -> AttemptState {
        match s {
            "creating" => AttemptState::Creating,
            "ready" => AttemptState::Ready,
            "active" => AttemptState::Active,
            "stopped" => AttemptState::Stopped,
            "blocked" => AttemptState::Blocked,
            "checking" => AttemptState::Checking,
            "closed" => AttemptState::Closed,
            _ => AttemptState::Failed,
        }
    }

    /// El worktree está reservado: no se puede abrir otra sesión ni ejecutar checks.
    pub fn locked(self) -> bool {
        matches!(self, AttemptState::Active | AttemptState::Blocked | AttemptState::Checking)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Attempt {
    pub id: i64,
    pub project: String,
    /// `AVE-124-2` o `intento-3`: nombre de la rama (`rascal/<name>`) y de la carpeta.
    pub name: String,
    pub task: Option<String>,
    /// `codex` o `claude`.
    pub agent: String,
    pub repo: PathBuf,
    /// Referencia que eligió el usuario y commit exacto al que apuntaba.
    pub base_ref: String,
    pub base_commit: String,
    pub branch: String,
    pub worktree: PathBuf,
    pub state: AttemptState,
    /// Id de hilo (Codex) o de sesión (Claude) para reanudar la conversación. Opaco.
    pub session_ref: Option<String>,
    /// Último motivo: error de creación, bloqueo o recuperación.
    pub note: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// Datos para crear un intento.
#[derive(Debug, Clone)]
pub struct NewAttempt {
    pub project: String,
    pub repo: PathBuf,
    pub task: Option<String>,
    pub agent: String,
    /// Rama, tag o commit desde el que se parte. Por defecto `HEAD`.
    pub base_ref: String,
}

/// Resultado de reconciliar un intento.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reconciled {
    pub id: i64,
    pub name: String,
    pub state: AttemptState,
    pub note: Option<String>,
}

const SCHEMA: &[&str] = &[
    // v1
    "CREATE TABLE attempts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project TEXT NOT NULL,
        name TEXT NOT NULL,
        task TEXT,
        agent TEXT NOT NULL,
        repo TEXT NOT NULL,
        base_ref TEXT NOT NULL,
        base_commit TEXT NOT NULL,
        branch TEXT NOT NULL,
        worktree TEXT NOT NULL,
        state TEXT NOT NULL,
        session_ref TEXT,
        note TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE (project, name)
    );
    CREATE INDEX attempts_project ON attempts(project, id);",
    // v2: check obligatorio y cierre con evidencia (SPEC-004).
    "CREATE TABLE checks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        attempt_id INTEGER NOT NULL REFERENCES attempts(id),
        definition_hash TEXT NOT NULL,
        command TEXT NOT NULL,
        fingerprint_before TEXT NOT NULL,
        fingerprint_after TEXT,
        state TEXT NOT NULL,
        exit_code INTEGER,
        output TEXT NOT NULL DEFAULT '',
        note TEXT,
        started_at INTEGER NOT NULL,
        duration_ms INTEGER
    );
    CREATE INDEX checks_attempt ON checks(attempt_id, id);
    CREATE TABLE closures (
        attempt_id INTEGER PRIMARY KEY REFERENCES attempts(id),
        check_id INTEGER NOT NULL REFERENCES checks(id),
        fingerprint TEXT NOT NULL,
        diff TEXT NOT NULL,
        files TEXT NOT NULL,
        approved_at INTEGER NOT NULL
    );",
    // v3: tareas y exportación del roadmap en Markdown (SPEC-001). Un intento pertenece a la
    // tarea cuya clave coincide con `attempts.task` en el mismo proyecto.
    "CREATE TABLE tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project TEXT NOT NULL,
        key TEXT NOT NULL,
        title TEXT NOT NULL,
        acceptance TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE (project, key)
    );
    CREATE INDEX attempts_task ON attempts(project, task);
    CREATE TABLE task_exports (
        project TEXT PRIMARY KEY,
        path TEXT NOT NULL,
        state TEXT NOT NULL,
        last_hash TEXT,
        pending_hash TEXT,
        error TEXT,
        updated_at INTEGER NOT NULL
    );",
    // v4: integración (decisión 3 de VISION). Al aprobar, el intento queda en un commit de su
    // rama; integrarlo es un paso aparte que el usuario lanza con un clic.
    "ALTER TABLE closures ADD COLUMN commit_sha TEXT;
    ALTER TABLE closures ADD COLUMN merged_into TEXT;
    ALTER TABLE closures ADD COLUMN merge_sha TEXT;
    ALTER TABLE closures ADD COLUMN merged_at INTEGER;",
    // v5: estado marcado a mano en una tarea (bloqueada, hecha fuera de Rascal, descartada),
    // por el usuario o por Claude. Se suma al derivado de los intentos (ver `task`).
    "ALTER TABLE tasks ADD COLUMN mark TEXT;
    ALTER TABLE tasks ADD COLUMN mark_note TEXT;
    ALTER TABLE tasks ADD COLUMN mark_by TEXT;
    ALTER TABLE tasks ADD COLUMN mark_at INTEGER;",
];

pub struct Attempts {
    pub(crate) conn: Mutex<Connection>,
    /// Carpeta de los registros de procesos: `<datos>/attempts/<id>.json`.
    ledgers: PathBuf,
    /// Carpeta raíz de los worktrees: `<raíz>/<proyecto>/<nombre>`.
    worktrees: PathBuf,
    /// Serializa las exportaciones del roadmap (SPEC-001, [`crate::task`]).
    pub(crate) export_lock: Mutex<()>,
}

fn slug(s: &str) -> String {
    let s: String = s.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' { c } else { '-' }).collect();
    let s = s.trim_matches(|c| c == '-' || c == '.').to_string();
    if s.is_empty() {
        "x".into()
    } else {
        s
    }
}

/// Raíz por defecto de los worktrees: `%USERPROFILE%\.rascal\worktrees`. No en `%LOCALAPPDATA%`
/// ni en `%APPDATA%`: un paquete MSIX virtualiza esas carpetas y el sandbox de Codex, que corre
/// fuera del paquete, no las ve (spike 4, hallazgo 6); y `%APPDATA%` puede sincronizarse.
/// `RASCAL_WORKTREES` la cambia (pruebas de extremo a extremo).
pub fn default_worktrees_root() -> PathBuf {
    if let Some(dir) = std::env::var_os("RASCAL_WORKTREES").filter(|d| !d.is_empty()) {
        return PathBuf::from(dir);
    }
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from).unwrap_or_else(std::env::temp_dir);
    home.join(".rascal").join("worktrees")
}

fn attempt_from_row(r: &Row) -> rusqlite::Result<Attempt> {
    Ok(Attempt {
        id: r.get("id")?,
        project: r.get("project")?,
        name: r.get("name")?,
        task: r.get("task")?,
        agent: r.get("agent")?,
        repo: PathBuf::from(r.get::<_, String>("repo")?),
        base_ref: r.get("base_ref")?,
        base_commit: r.get("base_commit")?,
        branch: r.get("branch")?,
        worktree: PathBuf::from(r.get::<_, String>("worktree")?),
        state: AttemptState::parse(&r.get::<_, String>("state")?),
        session_ref: r.get("session_ref")?,
        note: r.get("note")?,
        created_at: r.get("created_at")?,
        updated_at: r.get("updated_at")?,
    })
}

pub(crate) fn db_err(e: rusqlite::Error) -> String {
    format!("base de datos: {e}")
}

impl Attempts {
    /// Abre (o crea) la base en `db` y aplica las migraciones pendientes.
    pub fn open(db: &Path, ledgers: impl Into<PathBuf>, worktrees: impl Into<PathBuf>) -> Result<Self, String> {
        if let Some(dir) = db.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("no se pudo crear {}: {e}", dir.display()))?;
        }
        let mut conn = Connection::open(db).map_err(db_err)?;
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;").map_err(db_err)?;
        let version: usize = conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0)).map_err(db_err)? as usize;
        if version > SCHEMA.len() {
            return Err(format!("la base de datos es de una versión más nueva de Rascal (esquema {version})"));
        }
        for (i, sql) in SCHEMA.iter().enumerate().skip(version) {
            let tx = conn.transaction().map_err(db_err)?;
            tx.execute_batch(sql).map_err(db_err)?;
            tx.pragma_update(None, "user_version", (i + 1) as i64).map_err(db_err)?;
            tx.commit().map_err(db_err)?;
        }
        Ok(Attempts { conn: Mutex::new(conn), ledgers: ledgers.into(), worktrees: worktrees.into(), export_lock: Mutex::new(()) })
    }

    pub fn ledger_path(&self, id: i64) -> PathBuf {
        self.ledgers.join(format!("{id}.json"))
    }

    pub fn get(&self, id: i64) -> Result<Attempt, String> {
        let conn = self.conn.lock().unwrap();
        conn.query_row("SELECT * FROM attempts WHERE id = ?1", [id], attempt_from_row).optional().map_err(db_err)?.ok_or_else(|| format!("el intento {id} no existe"))
    }

    /// Intentos del proyecto, del más reciente al más antiguo.
    pub fn list(&self, project: &str) -> Result<Vec<Attempt>, String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT * FROM attempts WHERE project = ?1 ORDER BY id DESC").map_err(db_err)?;
        let rows = stmt.query_map([project], attempt_from_row).map_err(db_err)?;
        rows.collect::<Result<_, _>>().map_err(db_err)
    }

    fn with_state(&self, state: &[AttemptState]) -> Result<Vec<Attempt>, String> {
        let conn = self.conn.lock().unwrap();
        let list = state.iter().map(|s| format!("'{}'", s.as_str())).collect::<Vec<_>>().join(",");
        let mut stmt = conn.prepare(&format!("SELECT * FROM attempts WHERE state IN ({list}) ORDER BY id")).map_err(db_err)?;
        let rows = stmt.query_map([], attempt_from_row).map_err(db_err)?;
        rows.collect::<Result<_, _>>().map_err(db_err)
    }

    pub(crate) fn set(&self, id: i64, state: AttemptState, note: Option<&str>) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute("UPDATE attempts SET state = ?2, note = ?3, updated_at = ?4 WHERE id = ?1", params![id, state.as_str(), note, now_ms()]).map_err(db_err)?;
        Ok(())
    }

    /// Cambia el estado solo si el actual es uno de `from`. Devuelve el intento actualizado.
    pub(crate) fn transition(&self, id: i64, from: &[AttemptState], to: AttemptState, note: Option<&str>) -> Result<Attempt, String> {
        {
            let conn = self.conn.lock().unwrap();
            let list = from.iter().map(|s| format!("'{}'", s.as_str())).collect::<Vec<_>>().join(",");
            let n = conn
                .execute(&format!("UPDATE attempts SET state = ?2, note = ?3, updated_at = ?4 WHERE id = ?1 AND state IN ({list})"), params![id, to.as_str(), note, now_ms()])
                .map_err(db_err)?;
            if n == 0 {
                drop(conn);
                let current = self.get(id)?;
                return Err(match current.state {
                    AttemptState::Active => "el intento ya tiene un agente trabajando".to_string(),
                    AttemptState::Blocked => format!("el intento está bloqueado: {}", current.note.as_deref().unwrap_or("detención sin confirmar")),
                    AttemptState::Checking => "hay un check en curso en el intento".to_string(),
                    AttemptState::Closed => "el intento ya está cerrado".to_string(),
                    s => format!("el intento está en estado {s:?} y no admite esta acción"),
                });
            }
        }
        self.get(id)
    }

    /// Crea el intento: escribe la fila, crea el worktree y lo deja `ready`. Si Git falla,
    /// el intento queda `failed` con el motivo. El nombre es `<tarea>-<n>` o `intento-<n>`.
    pub fn create(&self, new: NewAttempt) -> Result<Attempt, String> {
        let root = git::repo_root(&new.repo)?;
        let base_ref = if new.base_ref.trim().is_empty() { "HEAD".to_string() } else { new.base_ref.trim().to_string() };
        let base_commit = git::resolve_commit(&root, &base_ref)?;
        if let Some(task) = new.task.as_deref() {
            self.guard_new_attempt(&new.project, task)?;
            // Volver a trabajar en la tarea quita lo marcado a mano (bloqueada, hecha, descartada).
            self.conn.lock().unwrap().execute("UPDATE tasks SET mark = NULL, mark_note = NULL, mark_by = NULL, mark_at = NULL WHERE project = ?1 AND key = ?2", params![new.project, task]).map_err(db_err)?;
        }
        let prefix = slug(new.task.as_deref().unwrap_or("intento"));
        let id = {
            let mut conn = self.conn.lock().unwrap();
            let tx = conn.transaction().map_err(db_err)?;
            let pattern = format!("{prefix}-%");
            let n: i64 = tx.query_row("SELECT COUNT(*) FROM attempts WHERE project = ?1 AND name LIKE ?2", params![new.project, pattern], |r| r.get(0)).map_err(db_err)?;
            let mut n = n + 1;
            let name = loop {
                let candidate = format!("{prefix}-{n}");
                let taken: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM attempts WHERE project = ?1 AND name = ?2)", params![new.project, candidate], |r| r.get(0)).map_err(db_err)?;
                if !taken {
                    break candidate;
                }
                n += 1;
            };
            let branch = format!("rascal/{name}");
            let worktree = self.worktrees.join(slug(&new.project)).join(&name);
            let now = now_ms();
            tx.execute(
                "INSERT INTO attempts (project, name, task, agent, repo, base_ref, base_commit, branch, worktree, state, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'creating', ?10, ?10)",
                params![new.project, name, new.task, new.agent, root.to_string_lossy(), base_ref, base_commit, branch, worktree.to_string_lossy(), now],
            )
            .map_err(db_err)?;
            let id = tx.last_insert_rowid();
            tx.commit().map_err(db_err)?;
            id
        };
        self.finish_creation(id)
    }

    /// Crea (o reutiliza) el worktree de un intento en `creating` y lo pasa a `ready` o `failed`.
    fn finish_creation(&self, id: i64) -> Result<Attempt, String> {
        let a = self.get(id)?;
        match git::ensure_worktree(&a.repo, &a.worktree, &a.branch, &a.base_commit) {
            Ok(_) => self.transition(id, &[AttemptState::Creating], AttemptState::Ready, None),
            Err(e) => {
                self.set(id, AttemptState::Failed, Some(&e))?;
                Err(e)
            }
        }
    }

    /// Reserva el worktree para una sesión de agente. Se llama **antes** de lanzarlo.
    pub fn begin_session(&self, id: i64) -> Result<Attempt, String> {
        let a = self.transition(id, &[AttemptState::Ready, AttemptState::Stopped], AttemptState::Active, None)?;
        if !a.worktree.is_dir() {
            self.set(id, AttemptState::Blocked, Some("la carpeta del worktree no existe"))?;
            return Err(format!("la carpeta del worktree no existe: {}", a.worktree.display()));
        }
        Ok(a)
    }

    /// Guarda el id de hilo o sesión del agente para reanudar la conversación.
    pub fn set_session_ref(&self, id: i64, session_ref: Option<&str>) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute("UPDATE attempts SET session_ref = ?2, updated_at = ?3 WHERE id = ?1", params![id, session_ref, now_ms()]).map_err(db_err)?;
        Ok(())
    }

    /// Cierre de la sesión: `stopped` si la detención se confirmó; si no, `blocked`.
    pub fn end_session(&self, id: i64, confirmed: bool) -> Result<Attempt, String> {
        if confirmed {
            self.transition(id, &[AttemptState::Active], AttemptState::Stopped, None)
        } else {
            self.transition(id, &[AttemptState::Active, AttemptState::Blocked], AttemptState::Blocked, Some("quedan procesos de la sesión que no se pudieron terminar"))
        }
    }

    /// Reconcilia un intento `active` o `blocked` sin sesión viva (tras reiniciar Rascal o para
    /// desbloquear): termina lo que diga su registro de procesos y lo pasa a `stopped` solo si
    /// no queda nada vivo. Un `creating` se completa o pasa a `failed`.
    pub fn reconcile(&self, id: i64) -> Result<Reconciled, String> {
        let a = self.get(id)?;
        let (state, note) = match a.state {
            AttemptState::Creating => match self.finish_creation(id) {
                Ok(_) => (AttemptState::Ready, Some("Creación completada tras una interrupción.".to_string())),
                Err(e) => (AttemptState::Failed, Some(e)),
            },
            AttemptState::Active | AttemptState::Blocked | AttemptState::Checking => {
                if a.state == AttemptState::Checking {
                    self.interrupt_checks(id, "Rascal se cerró durante el check.")?;
                }
                let confirmed = self.reconcile_ledger(id);
                match confirmed {
                    Ok(true) => {
                        let note = "Sesión anterior recuperada: no quedan procesos.";
                        self.set(id, AttemptState::Stopped, Some(note))?;
                        (AttemptState::Stopped, Some(note.to_string()))
                    }
                    Ok(false) => {
                        let note = "Quedan procesos de una sesión anterior que no se pudieron terminar.";
                        self.set(id, AttemptState::Blocked, Some(note))?;
                        (AttemptState::Blocked, Some(note.to_string()))
                    }
                    Err(e) => {
                        let note = format!("No se pudo leer el registro de procesos: {e}");
                        self.set(id, AttemptState::Blocked, Some(&note))?;
                        (AttemptState::Blocked, Some(note))
                    }
                }
            }
            s => (s, a.note.clone()),
        };
        let a = self.get(id)?;
        Ok(Reconciled { id, name: a.name, state, note })
    }

    #[cfg(windows)]
    fn reconcile_ledger(&self, id: i64) -> Result<bool, String> {
        crate::ledger::reconcile(&self.ledger_path(id)).map(|r| r.confirmed)
    }

    /// Fuera de Windows no hay registro de procesos todavía: no queda nada que reconciliar.
    #[cfg(not(windows))]
    fn reconcile_ledger(&self, _id: i64) -> Result<bool, String> {
        Ok(true)
    }

    /// Al arrancar Rascal: ninguna sesión ni check está vivo, así que todo `active`,
    /// `blocked`, `checking` o `creating` viene de la ejecución anterior.
    pub fn reconcile_all(&self) -> Vec<Reconciled> {
        let pending = self.with_state(&[AttemptState::Creating, AttemptState::Active, AttemptState::Blocked, AttemptState::Checking]).unwrap_or_default();
        pending.into_iter().filter_map(|a| self.reconcile(a.id).ok()).collect()
    }

    /// Diff y huella del worktree frente a su commit base.
    pub fn review(&self, id: i64) -> Result<git::Review, String> {
        let a = self.get(id)?;
        if matches!(a.state, AttemptState::Creating | AttemptState::Failed) {
            return Err("el intento no tiene un worktree disponible".into());
        }
        git::review(&a.worktree, &a.base_commit)
    }

    /// Las dos versiones de un archivo del intento (base y worktree), para el visor de diff.
    pub fn file_pair(&self, id: i64, path: &str) -> Result<git::FilePair, String> {
        let a = self.get(id)?;
        if matches!(a.state, AttemptState::Creating | AttemptState::Failed) {
            return Err("el intento no tiene un worktree disponible".into());
        }
        git::file_pair(&a.worktree, &a.base_commit, path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::tests::temp_repo;

    fn store(name: &str) -> (Attempts, PathBuf) {
        let repo = temp_repo(name);
        let data = repo.with_extension("data");
        let _ = std::fs::remove_dir_all(&data);
        let s = Attempts::open(&data.join("rascal.sqlite"), data.join("attempts"), data.join("worktrees")).unwrap();
        (s, repo)
    }

    fn new(repo: &Path, task: Option<&str>) -> NewAttempt {
        NewAttempt { project: "demo".into(), repo: repo.to_path_buf(), task: task.map(str::to_string), agent: "codex".into(), base_ref: String::new() }
    }

    #[test]
    fn create_names_branches_and_worktrees() {
        let (s, repo) = store("create");
        let a = s.create(new(&repo, Some("AVE-124"))).unwrap();
        assert_eq!((a.name.as_str(), a.branch.as_str(), a.state), ("AVE-124-1", "rascal/AVE-124-1", AttemptState::Ready));
        assert!(a.worktree.join("a.txt").is_file());
        assert_eq!(a.base_ref, "HEAD");
        assert_eq!(a.base_commit, git::resolve_commit(&repo, "HEAD").unwrap());
        let b = s.create(new(&repo, Some("AVE-124"))).unwrap();
        assert_eq!(b.name, "AVE-124-2");
        let c = s.create(new(&repo, None)).unwrap();
        assert_eq!(c.name, "intento-1");
        assert_eq!(s.list("demo").unwrap().iter().map(|a| a.id).collect::<Vec<_>>(), [c.id, b.id, a.id]);
    }

    #[test]
    fn invalid_base_fails_before_writing() {
        let (s, repo) = store("badbase");
        let mut n = new(&repo, None);
        n.base_ref = "no-existe".into();
        assert!(s.create(n).is_err());
        assert!(s.list("demo").unwrap().is_empty());
    }

    #[test]
    fn session_lock_lifecycle() {
        let (s, repo) = store("lock");
        let a = s.create(new(&repo, None)).unwrap();
        s.begin_session(a.id).unwrap();
        assert!(s.begin_session(a.id).unwrap_err().contains("ya tiene un agente"), "una sola sesión por intento");
        s.set_session_ref(a.id, Some("thread-1")).unwrap();
        let b = s.end_session(a.id, false).unwrap();
        assert_eq!(b.state, AttemptState::Blocked);
        assert!(b.state.locked());
        assert!(s.begin_session(a.id).unwrap_err().contains("bloqueado"));
        // Sin registro de procesos en disco: nada que terminar, se desbloquea.
        let r = s.reconcile(a.id).unwrap();
        assert_eq!(r.state, AttemptState::Stopped);
        let c = s.begin_session(a.id).unwrap();
        assert_eq!(c.session_ref.as_deref(), Some("thread-1"), "el hilo se conserva para reanudar");
        assert_eq!(s.end_session(a.id, true).unwrap().state, AttemptState::Stopped);
    }

    #[cfg(windows)]
    #[test]
    fn reconcile_kills_what_the_ledger_lists() {
        use crate::job::{creation_time, process_alive, ProcId};
        let (s, repo) = store("ledger");
        let a = s.create(new(&repo, None)).unwrap();
        s.begin_session(a.id).unwrap();
        // Un proceso "escapado" de una sesión anterior, anotado en el registro.
        let mut child = std::process::Command::new("node").args(["-e", "setTimeout(()=>{},60000)"]).spawn().expect("node en PATH");
        let pid = child.id();
        let id = ProcId { pid, created: creation_time(pid).unwrap() };
        let gone = ProcId { pid: u32::MAX - 1, created: 1 };
        crate::ledger::write(&s.ledger_path(a.id), &crate::ledger::Record::new(gone, [id])).unwrap();
        let done = s.reconcile_all();
        assert_eq!(done.len(), 1);
        assert_eq!(done[0].state, AttemptState::Stopped, "{done:?}");
        assert!(!process_alive(pid));
        let _ = child.wait();
        assert_eq!(crate::ledger::read(&s.ledger_path(a.id)).unwrap(), None);
    }

    #[test]
    fn crash_during_creation_is_completed_on_reconcile() {
        let (s, repo) = store("crash");
        let a = s.create(new(&repo, None)).unwrap();
        // Simula una caída entre la fila y el worktree: otra fila en `creating`.
        {
            let conn = s.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO attempts (project, name, agent, repo, base_ref, base_commit, branch, worktree, state, created_at, updated_at)
                 VALUES ('demo', 'intento-9', 'codex', ?1, 'HEAD', ?2, 'rascal/intento-9', ?3, 'creating', 0, 0)",
                params![a.repo.to_string_lossy(), a.base_commit, a.worktree.with_file_name("intento-9").to_string_lossy()],
            )
            .unwrap();
        }
        let done = s.reconcile_all();
        assert_eq!(done.iter().map(|r| r.state).collect::<Vec<_>>(), [AttemptState::Ready]);
    }

    #[test]
    fn review_through_the_store() {
        let (s, repo) = store("review");
        let a = s.create(new(&repo, None)).unwrap();
        std::fs::write(a.worktree.join("a.txt"), "cambio\n").unwrap();
        let r = s.review(a.id).unwrap();
        assert_eq!(r.files.len(), 1);
        assert_eq!(r.base, a.base_commit);
    }

    #[test]
    fn reopening_keeps_data_and_schema_version() {
        let (s, repo) = store("reopen");
        let a = s.create(new(&repo, None)).unwrap();
        drop(s);
        let data = repo.with_extension("data");
        let s = Attempts::open(&data.join("rascal.sqlite"), data.join("attempts"), data.join("worktrees")).unwrap();
        assert_eq!(s.get(a.id).unwrap().name, a.name);
    }
}
