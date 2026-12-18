//! Check obligatorio y cierre con evidencia (SPEC-004, ADR-006).
//!
//! El check es un comando que el usuario fija por proyecto. Corre en el worktree del intento,
//! dentro de un Job Object (como los agentes), con el intento en `checking`: mientras tanto no
//! se puede abrir una sesión de agente ni lanzar otro check en ese worktree.
//!
//! Un check **pasa** solo si sale con código 0 y la huella de la revisión es la misma antes y
//! después: el check no puede cambiar lo que se revisó. Cerrar exige que el último check del
//! intento haya pasado, que su definición sea la vigente y que la huella actual siga siendo la
//! del check; el cierre se escribe en una transacción con el diff como evidencia.
//!
//! Límite conocido (SPEC-004): comparar huellas en dos momentos no ve un cambio externo que se
//! deshaga entre las dos lecturas, ni lo que cambie después del cierre.

use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use rusqlite::{params, OptionalExtension, Row};
use serde::Serialize;

use crate::attempt::{db_err, now_ms, Attempt, AttemptState, Attempts};
use crate::contained::Contained;
use crate::git;

/// Salida que se conserva por check (los últimos bytes).
pub const OUTPUT_LIMIT: usize = 256 * 1024;
/// Plazo para que el proceso salga tras cancelar o agotar el tiempo, antes de terminar el Job.
const STOP_GRACE: Duration = Duration::from_secs(2);

/// Definición del check, tal como se fija en el proyecto.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckSpec {
    pub program: String,
    pub args: Vec<String>,
    /// Relativa al worktree.
    pub cwd: Option<String>,
    pub env: BTreeMap<String, String>,
    pub timeout_secs: u64,
}

impl CheckSpec {
    /// Huella de la definición: cambiar programa, argumentos, carpeta, entorno o límite
    /// invalida los resultados anteriores.
    pub fn definition_hash(&self) -> String {
        git::sha256_hex(serde_json::to_string(self).unwrap_or_default().as_bytes())
    }

    /// Límite máximo del check: 2 h.
    pub const MAX_TIMEOUT_SECS: u64 = 7200;

    /// Reglas de una definición guardable: programa sin rodeos de shell, carpeta relativa al
    /// worktree y sin `..`, límite entre 1 s y [`Self::MAX_TIMEOUT_SECS`], variables con nombre válido.
    pub fn validate(&self) -> Result<(), String> {
        let program = self.program.trim();
        if program.is_empty() {
            return Err("falta el programa del check".into());
        }
        if program != self.program {
            return Err("el programa no puede empezar ni terminar con espacios".into());
        }
        if let Some(c) = self.cwd.as_deref().filter(|c| !c.is_empty()) {
            if !git::plain_relative(c) {
                return Err(format!("la carpeta del check debe ser relativa al worktree y sin `..`: {c}"));
            }
        }
        if self.timeout_secs == 0 || self.timeout_secs > Self::MAX_TIMEOUT_SECS {
            return Err(format!("el límite debe estar entre 1 y {} segundos", Self::MAX_TIMEOUT_SECS));
        }
        for key in self.env.keys() {
            let ok = !key.is_empty() && !key.starts_with(|c: char| c.is_ascii_digit()) && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
            if !ok {
                return Err(format!("nombre de variable no válido: `{key}`"));
            }
        }
        if self.args.iter().chain(self.env.values()).chain(std::iter::once(&self.program)).any(|s| s.contains('\0')) {
            return Err("el check no puede contener caracteres nulos".into());
        }
        Ok(())
    }

    /// El comando como se mostraría en una terminal.
    pub fn display(&self) -> String {
        let quote = |s: &str| if s.is_empty() || s.contains(char::is_whitespace) { format!("\"{s}\"") } else { s.to_string() };
        let mut parts = vec![quote(&self.program)];
        parts.extend(self.args.iter().map(|a| quote(a)));
        let cmd = parts.join(" ");
        match self.cwd.as_deref().filter(|c| !c.is_empty()) {
            Some(c) => format!("{cmd}  (en {c})"),
            None => cmd,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CheckState {
    Running,
    /// Código 0 y huella igual antes y después.
    Passed,
    /// Código distinto de 0, o el check cambió los archivos revisables.
    Failed,
    /// No se pudo lanzar (ejecutable ausente, carpeta inválida).
    NotRunnable,
    /// El usuario lo canceló.
    Cancelled,
    /// Superó el límite de tiempo o Rascal se cerró durante el check.
    Interrupted,
}

impl CheckState {
    fn as_str(self) -> &'static str {
        match self {
            CheckState::Running => "running",
            CheckState::Passed => "passed",
            CheckState::Failed => "failed",
            CheckState::NotRunnable => "notRunnable",
            CheckState::Cancelled => "cancelled",
            CheckState::Interrupted => "interrupted",
        }
    }

    fn parse(s: &str) -> CheckState {
        match s {
            "running" => CheckState::Running,
            "passed" => CheckState::Passed,
            "notRunnable" => CheckState::NotRunnable,
            "cancelled" => CheckState::Cancelled,
            "interrupted" => CheckState::Interrupted,
            _ => CheckState::Failed,
        }
    }
}

/// Una ejecución del check.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckRun {
    pub id: i64,
    pub attempt_id: i64,
    pub definition_hash: String,
    /// Comando efectivo, como se mostró al usuario.
    pub command: String,
    pub fingerprint_before: String,
    pub fingerprint_after: Option<String>,
    pub state: CheckState,
    pub exit_code: Option<i64>,
    /// Últimos [`OUTPUT_LIMIT`] bytes de stdout y stderr, sin secuencias ANSI.
    pub output: String,
    pub note: Option<String>,
    pub started_at: i64,
    pub duration_ms: Option<i64>,
}

/// Cierre aprobado de un intento.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Closure {
    pub attempt_id: i64,
    pub check_id: i64,
    pub fingerprint: String,
    pub approved_at: i64,
    /// Commit de la rama del intento con lo aprobado (`None` si se aprobó sin cambios).
    pub commit: Option<String>,
    /// Rama del checkout principal donde se integró, commit del merge y cuándo.
    pub merged_into: Option<String>,
    pub merge_commit: Option<String>,
    pub merged_at: Option<i64>,
}

/// Estado del check de un intento frente a sus cambios actuales.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckStatus {
    pub last: Option<CheckRun>,
    /// Huella actual de la revisión (si se pudo calcular).
    pub fingerprint: Option<String>,
    /// El último check sirve para cerrar ahora.
    pub valid: bool,
    /// Por qué no sirve, si no sirve.
    pub reason: Option<String>,
    pub closure: Option<Closure>,
}

/// Lo que pasa durante un check, para la UI.
pub enum CheckEvent<'a> {
    /// El intento quedó reservado (`checking`) y el proceso va a lanzarse.
    Started { attempt: &'a Attempt, run: &'a CheckRun },
    /// Una línea de stdout o stderr.
    Output(&'a str),
}

fn run_from_row(r: &Row) -> rusqlite::Result<CheckRun> {
    Ok(CheckRun {
        id: r.get("id")?,
        attempt_id: r.get("attempt_id")?,
        definition_hash: r.get("definition_hash")?,
        command: r.get("command")?,
        fingerprint_before: r.get("fingerprint_before")?,
        fingerprint_after: r.get("fingerprint_after")?,
        state: CheckState::parse(&r.get::<_, String>("state")?),
        exit_code: r.get("exit_code")?,
        output: r.get("output")?,
        note: r.get("note")?,
        started_at: r.get("started_at")?,
        duration_ms: r.get("duration_ms")?,
    })
}

/// Añade `line` a `out` y recorta por delante para quedarse con los últimos `OUTPUT_LIMIT` bytes.
fn push_capped(out: &mut String, line: &str) {
    out.push_str(line);
    out.push('\n');
    if out.len() > OUTPUT_LIMIT {
        let mut cut = out.len() - OUTPUT_LIMIT;
        while !out.is_char_boundary(cut) {
            cut += 1;
        }
        // Empieza en una línea entera.
        if let Some(nl) = out[cut..].find('\n') {
            cut += nl + 1;
        }
        out.replace_range(..cut, "[… salida anterior recortada …]\n");
    }
}

fn pipe_lines(pipe: impl Read + Send + 'static, tx: mpsc::Sender<String>) {
    thread::spawn(move || {
        let mut reader = BufReader::new(pipe);
        let mut buf = Vec::new();
        loop {
            buf.clear();
            match reader.read_until(b'\n', &mut buf) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    let line = crate::process::strip_ansi(String::from_utf8_lossy(&buf).trim_end_matches(['\n', '\r']));
                    if tx.send(line).is_err() {
                        break;
                    }
                }
            }
        }
    });
}

impl Attempts {
    pub fn check(&self, check_id: i64) -> Result<CheckRun, String> {
        let conn = self.conn.lock().unwrap();
        conn.query_row("SELECT * FROM checks WHERE id = ?1", [check_id], run_from_row).optional().map_err(db_err)?.ok_or_else(|| format!("el check {check_id} no existe"))
    }

    /// Último check del intento.
    pub fn last_check(&self, attempt_id: i64) -> Result<Option<CheckRun>, String> {
        let conn = self.conn.lock().unwrap();
        conn.query_row("SELECT * FROM checks WHERE attempt_id = ?1 ORDER BY id DESC LIMIT 1", [attempt_id], run_from_row).optional().map_err(db_err)
    }

    pub fn closure(&self, attempt_id: i64) -> Result<Option<Closure>, String> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT attempt_id, check_id, fingerprint, approved_at, commit_sha, merged_into, merge_sha, merged_at FROM closures WHERE attempt_id = ?1",
            [attempt_id],
            |r| {
                Ok(Closure {
                    attempt_id: r.get(0)?,
                    check_id: r.get(1)?,
                    fingerprint: r.get(2)?,
                    approved_at: r.get(3)?,
                    commit: r.get(4)?,
                    merged_into: r.get(5)?,
                    merge_commit: r.get(6)?,
                    merged_at: r.get(7)?,
                })
            },
        )
        .optional()
        .map_err(db_err)
    }

    /// Marca como interrumpidos los checks que seguían `running` (Rascal cayó durante el check).
    pub(crate) fn interrupt_checks(&self, attempt_id: i64, note: &str) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute("UPDATE checks SET state = 'interrupted', note = ?2 WHERE attempt_id = ?1 AND state = 'running'", params![attempt_id, note]).map_err(db_err)?;
        Ok(())
    }

    fn finish_check(&self, run: &CheckRun) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE checks SET fingerprint_after = ?2, state = ?3, exit_code = ?4, output = ?5, note = ?6, duration_ms = ?7 WHERE id = ?1",
            params![run.id, run.fingerprint_after, run.state.as_str(), run.exit_code, run.output, run.note, run.duration_ms],
        )
        .map_err(db_err)?;
        Ok(())
    }

    /// Ejecuta el check en el worktree del intento y guarda el resultado. Bloquea hasta que
    /// termine, se cancele (`cancel`) o agote el tiempo. Un fallo al lanzar no es un `Err`:
    /// queda como check `notRunnable`. `Err` es no poder empezar (intento ocupado, sin
    /// worktree, Git falló al revisar).
    pub fn run_check(&self, id: i64, spec: &CheckSpec, cancel: &AtomicBool, mut on_event: impl FnMut(CheckEvent)) -> Result<CheckRun, String> {
        if let Some(c) = spec.cwd.as_deref().filter(|c| !c.is_empty()) {
            if !git::plain_relative(c) {
                return Err(format!("la carpeta del check debe ser relativa al worktree y sin `..`: {c}"));
            }
        }
        let prev = self.get(id)?.state;
        let attempt = self.transition(id, &[AttemptState::Ready, AttemptState::Stopped], AttemptState::Checking, None)?;
        // Desde aquí el intento está reservado: toda salida debe devolverlo a su estado.
        let restore = |confirmed: bool| {
            if confirmed {
                let _ = self.set(id, prev, None);
            } else {
                let _ = self.set(id, AttemptState::Blocked, Some("quedan procesos del check que no se pudieron terminar"));
            }
        };
        let before = match git::review(&attempt.worktree, &attempt.base_commit) {
            Ok(r) => r.fingerprint,
            Err(e) => {
                restore(true);
                return Err(format!("no se pudo revisar el worktree antes del check: {e}"));
            }
        };
        let started_at = now_ms();
        let command = spec.display();
        let check_id = {
            let conn = self.conn.lock().unwrap();
            let r = conn.execute(
                "INSERT INTO checks (attempt_id, definition_hash, command, fingerprint_before, state, started_at) VALUES (?1, ?2, ?3, ?4, 'running', ?5)",
                params![id, spec.definition_hash(), command, before, started_at],
            );
            match r {
                Ok(_) => conn.last_insert_rowid(),
                Err(e) => {
                    drop(conn);
                    restore(true);
                    return Err(db_err(e));
                }
            }
        };
        let mut run = CheckRun {
            id: check_id,
            attempt_id: id,
            definition_hash: spec.definition_hash(),
            command,
            fingerprint_before: before.clone(),
            fingerprint_after: None,
            state: CheckState::Running,
            exit_code: None,
            output: String::new(),
            note: None,
            started_at,
            duration_ms: None,
        };
        on_event(CheckEvent::Started { attempt: &attempt, run: &run });

        let cwd: PathBuf = match spec.cwd.as_deref().filter(|c| !c.is_empty()) {
            Some(c) => attempt.worktree.join(c),
            None => attempt.worktree.clone(),
        };
        let mut cmd = Command::new(&spec.program);
        cmd.args(&spec.args).current_dir(&cwd).envs(&spec.env);
        let started = Instant::now();
        let (proc, stdout, stderr) = match Contained::spawn(cmd, Some(self.ledger_path(id))) {
            Ok(p) => p,
            Err(e) => {
                run.state = CheckState::NotRunnable;
                let hint = if cfg!(windows) && !spec.program.contains('.') { " En Windows, un script necesita su extensión (p. ej. `pnpm.cmd`)." } else { "" };
                run.note = Some(format!("{e}.{hint}"));
                run.duration_ms = Some(started.elapsed().as_millis() as i64);
                let _ = self.finish_check(&run);
                restore(true);
                return Ok(run);
            }
        };
        proc.close_stdin();
        let (tx, rx) = mpsc::channel();
        pipe_lines(stdout, tx.clone());
        pipe_lines(stderr, tx);

        let timeout = Duration::from_secs(spec.timeout_secs.max(1));
        let mut drain = |run: &mut CheckRun, wait: Duration| -> bool {
            // Devuelve `false` cuando ya no queda ningún lector.
            let deadline = Instant::now() + wait;
            loop {
                match rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                    Ok(line) => {
                        on_event(CheckEvent::Output(&line));
                        push_capped(&mut run.output, &line);
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => return true,
                    Err(mpsc::RecvTimeoutError::Disconnected) => return false,
                }
            }
        };
        let exit = loop {
            if let Some(code) = proc.try_wait() {
                break Some(code);
            }
            if cancel.load(Ordering::Relaxed) {
                run.state = CheckState::Cancelled;
                run.note = Some("Cancelado por el usuario.".into());
                break None;
            }
            if started.elapsed() > timeout {
                run.state = CheckState::Interrupted;
                run.note = Some(format!("Superó el límite de {} s.", timeout.as_secs()));
                break None;
            }
            drain(&mut run, Duration::from_millis(50));
        };
        // Termina lo que el check haya dejado vivo (servidores, hijos) y confirma.
        let stop = proc.shutdown(if exit.is_some() { Duration::ZERO } else { STOP_GRACE });
        // Con el grupo vacío, las tuberías se cierran y los lectores terminan.
        if stop.confirmed {
            let deadline = Instant::now() + Duration::from_secs(2);
            while Instant::now() < deadline && drain(&mut run, Duration::from_millis(100)) {}
        } else {
            drain(&mut run, Duration::from_millis(100));
        }
        run.duration_ms = Some(started.elapsed().as_millis() as i64);
        run.exit_code = exit.flatten().map(i64::from);

        let after = git::review(&attempt.worktree, &attempt.base_commit).map(|r| r.fingerprint);
        run.fingerprint_after = after.as_ref().ok().cloned();
        if run.state == CheckState::Running {
            run.state = CheckState::Failed;
            match (&after, run.exit_code) {
                (Err(e), _) => run.note = Some(format!("No se pudo revisar el worktree después del check: {e}")),
                (Ok(fp), Some(0)) if *fp == before => run.state = CheckState::Passed,
                (Ok(_), Some(0)) => run.note = Some("El check cambió los archivos revisables: la huella no coincide con la de antes.".into()),
                (Ok(_), Some(code)) => run.note = Some(format!("Salió con código {code}.")),
                (Ok(_), None) => run.note = Some("Terminó sin código de salida.".into()),
            }
        }
        if !stop.confirmed {
            let extra = "No se pudo confirmar que no quede ningún proceso del check: el intento queda bloqueado.";
            run.note = Some(match run.note.take() {
                Some(n) => format!("{n} {extra}"),
                None => extra.into(),
            });
            if run.state == CheckState::Passed {
                run.state = CheckState::Failed;
            }
        }
        self.finish_check(&run)?;
        restore(stop.confirmed);
        Ok(run)
    }

    /// Estado del check del intento frente a sus cambios actuales y la definición vigente.
    pub fn check_status(&self, id: i64, definition_hash: Option<&str>) -> Result<CheckStatus, String> {
        let a = self.get(id)?;
        let last = self.last_check(id)?;
        let closure = self.closure(id)?;
        let fingerprint = if matches!(a.state, AttemptState::Creating | AttemptState::Failed) {
            None
        } else {
            git::review(&a.worktree, &a.base_commit).ok().map(|r| r.fingerprint)
        };
        let reason = if closure.is_some() {
            Some("El intento ya está cerrado.".to_string())
        } else {
            match (&last, definition_hash) {
                (_, None) => Some("El proyecto no tiene un check configurado.".into()),
                (None, _) => Some("Todavía no se ejecutó el check.".into()),
                (Some(r), _) if r.state == CheckState::Running => Some("El check está en curso.".into()),
                (Some(r), _) if r.state != CheckState::Passed => Some("El último check no pasó.".into()),
                (Some(r), Some(def)) if r.definition_hash != def => Some("La definición del check cambió desde la última ejecución.".into()),
                (Some(r), _) if fingerprint.is_none() || r.fingerprint_after != fingerprint => Some("Los cambios ya no son los que pasó el check.".into()),
                _ if a.state == AttemptState::Active => Some("Hay una sesión de agente abierta en el intento.".into()),
                _ if a.state.locked() => Some(format!("El intento está {:?}.", a.state)),
                _ => None,
            }
        };
        Ok(CheckStatus { last, fingerprint, valid: reason.is_none(), reason, closure })
    }

    /// Cierra el intento con el check `check_id` como evidencia (aprobación humana). Vuelve a
    /// calcular la huella y escribe el cierre, con el diff y los archivos, en una transacción.
    pub fn close(&self, id: i64, check_id: i64, definition_hash: &str) -> Result<Closure, String> {
        let a = self.get(id)?;
        if a.state == AttemptState::Closed || self.closure(id)?.is_some() {
            return Err("el intento ya está cerrado".into());
        }
        if !matches!(a.state, AttemptState::Ready | AttemptState::Stopped) {
            return Err(format!("el intento no se puede cerrar en estado {:?}: cierra la sesión o espera al check", a.state));
        }
        let run = self.check(check_id)?;
        if run.attempt_id != id {
            return Err("el check no es de este intento".into());
        }
        if self.last_check(id)?.map(|r| r.id) != Some(check_id) {
            return Err("hay un check más reciente: cierra con el último".into());
        }
        if run.state != CheckState::Passed {
            return Err("el check no pasó".into());
        }
        if run.definition_hash != definition_hash {
            return Err("la definición del check cambió: vuelve a ejecutarlo".into());
        }
        let review = git::review(&a.worktree, &a.base_commit)?;
        if run.fingerprint_after.as_deref() != Some(review.fingerprint.as_str()) {
            return Err("los cambios cambiaron desde el check: vuelve a ejecutarlo".into());
        }
        let files = serde_json::to_string(&review.files).map_err(|e| e.to_string())?;
        let approved_at = now_ms();
        // Lo aprobado queda en un commit de la rama del intento, con exactamente los archivos y
        // bytes que pasó el check. Si algo no cuadra o la base de datos falla, se deshace.
        let head_before = git::git(&a.worktree, &["rev-parse", "HEAD"])?.trim().to_string();
        let commit = if review.files.is_empty() { None } else { Some(self.commit_reviewed(&a, &review, check_id)?) };
        let undo = || {
            if commit.is_some() {
                let _ = git::git(&a.worktree, &["reset", "-q", "--mixed", &head_before]);
            }
        };
        let result = self.record_closure(&a, check_id, &review, &files, approved_at, commit.as_deref());
        if result.is_err() {
            undo();
        }
        result
    }

    /// Commit de lo revisado en la rama del intento. Comprueba después que el commit tiene las
    /// mismas rutas y contenidos que la revisión y que no queda nada fuera.
    fn commit_reviewed(&self, a: &Attempt, review: &git::Review, check_id: i64) -> Result<String, String> {
        let title = match a.task.as_deref() {
            Some(key) => {
                let conn = self.conn.lock().unwrap();
                let title: Option<String> =
                    conn.query_row("SELECT title FROM tasks WHERE project = ?1 AND key = ?2", params![a.project, key], |r| r.get(0)).optional().map_err(db_err)?;
                format!("{key}: {}", title.unwrap_or_else(|| a.name.clone()))
            }
            None => format!("Intento {}", a.name),
        };
        let message = format!(
            "{title}\n\nIntento {} aprobado en Rascal con el check #{check_id} (huella {}).\n\nRascal-Attempt: {}\nRascal-Check: {check_id}",
            a.name,
            &review.fingerprint[..12],
            a.name
        );
        let head_before = git::git(&a.worktree, &["rev-parse", "HEAD"])?.trim().to_string();
        let sha = git::commit_all(&a.worktree, &message)?;
        let reviewed: Vec<(String, Option<String>)> = review.files.iter().map(|f| (f.path.clone(), f.sha256.clone())).collect();
        let committed = git::committed_files(&a.worktree, &a.base_commit, &sha);
        let leftover = git::git(&a.worktree, &["status", "--porcelain"]).map(|s| !s.trim().is_empty());
        if committed.as_ref().ok() != Some(&reviewed) || leftover != Ok(false) {
            let _ = git::git(&a.worktree, &["reset", "-q", "--mixed", &head_before]);
            return Err("el commit no coincide con lo revisado (¿cambió algo durante la aprobación?): se deshizo; vuelve a ejecutar el check".into());
        }
        Ok(sha)
    }

    fn record_closure(&self, a: &Attempt, check_id: i64, review: &git::Review, files: &str, approved_at: i64, commit: Option<&str>) -> Result<Closure, String> {
        let id = a.id;
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction().map_err(db_err)?;
        let n = tx
            .execute(
                "UPDATE attempts SET state = 'closed', note = NULL, updated_at = ?2 WHERE id = ?1 AND state IN ('ready', 'stopped')",
                params![id, approved_at],
            )
            .map_err(db_err)?;
        if n == 0 {
            return Err("el intento cambió de estado mientras se cerraba".into());
        }
        let latest: Option<i64> = tx.query_row("SELECT MAX(id) FROM checks WHERE attempt_id = ?1", [id], |r| r.get(0)).map_err(db_err)?;
        if latest != Some(check_id) {
            return Err("hay un check más reciente: cierra con el último".into());
        }
        // Una tarea se cierra una sola vez, aunque tenga intentos en paralelo (SPEC-001).
        if let Some(task) = a.task.as_deref() {
            let other: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM tasks t JOIN attempts o ON o.project = t.project AND o.task = t.key
                     WHERE t.project = ?1 AND t.key = ?2 AND o.state = 'closed' AND o.id != ?3)",
                    params![a.project, task, id],
                    |r| r.get(0),
                )
                .map_err(db_err)?;
            if other {
                return Err(format!("la tarea {task} ya se cerró con otro intento"));
            }
        }
        tx.execute(
            "INSERT INTO closures (attempt_id, check_id, fingerprint, diff, files, approved_at, commit_sha) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![id, check_id, review.fingerprint, review.diff, files, approved_at, commit],
        )
        .map_err(|e| match e {
            rusqlite::Error::SqliteFailure(f, _) if f.code == rusqlite::ErrorCode::ConstraintViolation => "el intento ya está cerrado".to_string(),
            e => db_err(e),
        })?;
        tx.commit().map_err(db_err)?;
        Ok(Closure {
            attempt_id: id,
            check_id,
            fingerprint: review.fingerprint.clone(),
            approved_at,
            commit: commit.map(String::from),
            merged_into: None,
            merge_commit: None,
            merged_at: None,
        })
    }

    /// Integra el commit aprobado del intento en la rama actual del checkout principal
    /// ([`git::merge_branch`]). Solo intentos cerrados con commit y sin integrar.
    pub fn integrate(&self, id: i64) -> Result<Closure, String> {
        let a = self.get(id)?;
        let c = self.closure(id)?.ok_or("el intento no está aprobado: apruébalo y ciérralo antes de integrar")?;
        let commit = c.commit.clone().ok_or("el intento se aprobó sin cambios: no hay nada que integrar")?;
        if let Some(into) = &c.merged_into {
            return Err(format!("el intento ya está integrado en {into}"));
        }
        // La rama no debe haberse movido desde la aprobación: se integra lo aprobado, no otra cosa.
        let tip = git::resolve_commit(&a.repo, &a.branch)?;
        if tip != commit {
            return Err(format!("la rama {} cambió desde la aprobación: no se integra", a.branch));
        }
        let target = git::current_branch(&a.repo)?;
        let title = git::git(&a.repo, &["log", "-1", "--format=%s", &commit])?.trim().to_string();
        let merge = git::merge_branch(&a.repo, &a.branch, &format!("Integra {}: {title}\n\nRascal-Attempt: {}", a.name, a.name))?;
        let at = now_ms();
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE closures SET merged_into = ?2, merge_sha = ?3, merged_at = ?4 WHERE attempt_id = ?1 AND merged_at IS NULL",
            params![id, target, merge, at],
        )
        .map_err(db_err)?;
        drop(conn);
        self.closure(id)?.ok_or_else(|| "el cierre desapareció".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_rejects_unsafe_definitions() {
        let ok = CheckSpec { program: "pnpm".into(), args: vec!["test".into()], cwd: Some("ui".into()), env: BTreeMap::from([("CI".into(), "1".into())]), timeout_secs: 600 };
        assert!(ok.validate().is_ok());
        let bad = |f: &dyn Fn(&mut CheckSpec)| {
            let mut s = ok.clone();
            f(&mut s);
            s.validate().is_err()
        };
        assert!(bad(&|s| s.program = "  ".into()));
        assert!(bad(&|s| s.program = " pnpm".into()));
        assert!(bad(&|s| s.cwd = Some("../fuera".into())));
        assert!(bad(&|s| s.cwd = Some("C:\\Windows".into())));
        assert!(bad(&|s| s.timeout_secs = 0));
        assert!(bad(&|s| s.timeout_secs = CheckSpec::MAX_TIMEOUT_SECS + 1));
        assert!(bad(&|s| s.env = BTreeMap::from([("A=B".into(), "x".into())])));
        assert!(bad(&|s| s.env = BTreeMap::from([("1A".into(), "x".into())])));
        assert!(bad(&|s| s.args = vec!["a\0b".into()]));
        assert!(!bad(&|s| s.cwd = Some(String::new())));
    }
    use crate::attempt::NewAttempt;
    use crate::git::tests::temp_repo;
    use std::fs;
    use std::sync::Arc;

    fn setup(name: &str) -> (Attempts, Attempt) {
        let repo = temp_repo(name);
        let data = repo.with_extension("data");
        let _ = fs::remove_dir_all(&data);
        let store = Attempts::open(&data.join("rascal.sqlite"), data.join("attempts"), data.join("worktrees")).unwrap();
        let a = store.create(NewAttempt { project: "demo".into(), repo, task: Some("CHK".into()), agent: "codex".into(), base_ref: String::new() }).unwrap();
        fs::write(a.worktree.join("a.txt"), "cambio\n").unwrap();
        (store, a)
    }

    fn spec(program: &str, args: &[&str]) -> CheckSpec {
        CheckSpec { program: program.into(), args: args.iter().map(|s| s.to_string()).collect(), cwd: None, env: BTreeMap::new(), timeout_secs: 30 }
    }

    /// Un comando que tarda: el check lo debe cortar.
    fn slow() -> CheckSpec {
        if cfg!(windows) {
            spec("ping", &["-n", "30", "127.0.0.1"])
        } else {
            spec("sleep", &["30"])
        }
    }

    fn run(store: &Attempts, id: i64, spec: &CheckSpec) -> CheckRun {
        let mut lines = Vec::new();
        let r = store
            .run_check(id, spec, &AtomicBool::new(false), |e| {
                if let CheckEvent::Output(l) = e {
                    lines.push(l.to_string());
                }
            })
            .unwrap();
        assert_eq!(store.get(id).unwrap().state, AttemptState::Ready, "el intento vuelve a su estado");
        r
    }

    #[test]
    fn passing_check_allows_closing_once_with_current_fingerprint() {
        let (store, a) = setup("chk-pass");
        let ok = spec("git", &["--version"]);
        let r = run(&store, a.id, &ok);
        assert_eq!(r.state, CheckState::Passed, "{:?}", r.note);
        assert_eq!(r.exit_code, Some(0));
        assert!(r.output.contains("git version"));
        assert_eq!(r.fingerprint_after.as_deref(), Some(r.fingerprint_before.as_str()));

        let st = store.check_status(a.id, Some(&ok.definition_hash())).unwrap();
        assert!(st.valid, "{:?}", st.reason);

        // Definición distinta: el resultado anterior no vale.
        let other = spec("git", &["--version", "--build-options"]);
        assert!(!store.check_status(a.id, Some(&other.definition_hash())).unwrap().valid);
        assert!(store.close(a.id, r.id, &other.definition_hash()).unwrap_err().contains("definición"));

        let c = store.close(a.id, r.id, &ok.definition_hash()).unwrap();
        assert_eq!(c.fingerprint, r.fingerprint_after.clone().unwrap());
        assert_eq!(store.get(a.id).unwrap().state, AttemptState::Closed);
        assert!(store.close(a.id, r.id, &ok.definition_hash()).unwrap_err().contains("cerrado"), "aprobación duplicada");
        assert!(store.begin_session(a.id).unwrap_err().contains("cerrado"));
        assert!(store.run_check(a.id, &ok, &AtomicBool::new(false), |_| {}).unwrap_err().contains("cerrado"));
    }

    #[test]
    fn change_after_check_or_newer_check_blocks_closing() {
        let (store, a) = setup("chk-after");
        let ok = spec("git", &["--version"]);
        let r = run(&store, a.id, &ok);
        fs::write(a.worktree.join("a.txt"), "otro cambio\n").unwrap();
        let st = store.check_status(a.id, Some(&ok.definition_hash())).unwrap();
        assert!(!st.valid && st.reason.unwrap().contains("ya no son"));
        assert!(store.close(a.id, r.id, &ok.definition_hash()).unwrap_err().contains("cambiaron"));

        let r2 = run(&store, a.id, &ok);
        assert!(store.close(a.id, r.id, &ok.definition_hash()).unwrap_err().contains("más reciente"));
        store.close(a.id, r2.id, &ok.definition_hash()).unwrap();
    }

    #[test]
    fn a_task_closes_once_even_with_parallel_attempts() {
        let (store, _) = setup("chk-task");
        let t = store.create_task("demo", "Saludo", "a.txt cambia").unwrap();
        let mk = || {
            let a = store.create(NewAttempt { project: "demo".into(), repo: repo_of(&store, &t.key), task: Some(t.key.clone()), agent: "claude".into(), base_ref: String::new() }).unwrap();
            fs::write(a.worktree.join("a.txt"), "cambio\n").unwrap();
            a
        };
        let (a, b) = (mk(), mk());
        let ok = spec("git", &["--version"]);
        let (ra, rb) = (run(&store, a.id, &ok), run(&store, b.id, &ok));
        store.close(a.id, ra.id, &ok.definition_hash()).unwrap();
        assert!(store.close(b.id, rb.id, &ok.definition_hash()).unwrap_err().contains("otro intento"));
        assert_eq!(store.get(b.id).unwrap().state, AttemptState::Ready, "la transacción se deshace");
        assert_eq!(store.task(t.id).unwrap().state, crate::task::TaskState::Closed);
    }

    #[test]
    fn approving_commits_the_reviewed_state_and_integrating_merges_it_once() {
        let (store, a) = setup("chk-merge");
        fs::write(a.worktree.join("nuevo.txt"), "hola\n").unwrap();
        let ok = spec("git", &["--version"]);
        let r = run(&store, a.id, &ok);
        let c = store.close(a.id, r.id, &ok.definition_hash()).unwrap();
        let sha = c.commit.clone().expect("commit de lo aprobado");
        assert_eq!(crate::git::resolve_commit(&a.repo, &a.branch).unwrap(), sha);
        let msg = crate::git::git(&a.repo, &["log", "-1", "--format=%B", &sha]).unwrap();
        assert!(msg.starts_with("CHK: ") && msg.contains(&format!("Rascal-Check: {}", r.id)), "{msg}");
        let files = crate::git::git(&a.repo, &["show", "--name-only", "--format=", &sha]).unwrap();
        assert_eq!(files.lines().collect::<Vec<_>>(), ["a.txt", "nuevo.txt"]);
        assert!(crate::git::git(&a.worktree, &["status", "--porcelain"]).unwrap().trim().is_empty());

        let m = store.integrate(a.id).unwrap();
        assert_eq!(m.merged_into.as_deref(), Some("main"));
        assert_eq!(fs::read_to_string(a.repo.join("nuevo.txt")).unwrap(), "hola\n");
        assert_eq!(store.closure(a.id).unwrap().unwrap().merge_commit, m.merge_commit);
        assert!(store.integrate(a.id).unwrap_err().contains("ya está integrado"));
    }

    #[test]
    fn integration_refuses_unapproved_or_moved_attempts() {
        let (store, a) = setup("chk-moved");
        assert!(store.integrate(a.id).unwrap_err().contains("no está aprobado"));
        let ok = spec("git", &["--version"]);
        let r = run(&store, a.id, &ok);
        store.close(a.id, r.id, &ok.definition_hash()).unwrap();
        // Alguien añade un commit a la rama después de aprobar: no se integra.
        fs::write(a.worktree.join("extra.txt"), "x\n").unwrap();
        crate::git::commit_all(&a.worktree, "extra").unwrap();
        assert!(store.integrate(a.id).unwrap_err().contains("cambió desde la aprobación"));
    }

    /// Repo del primer intento del proyecto `demo` (el de `setup`).
    fn repo_of(store: &Attempts, _key: &str) -> std::path::PathBuf {
        store.list("demo").unwrap().last().unwrap().repo.clone()
    }

    #[test]
    fn check_that_changes_files_fails_and_nonzero_fails() {
        let (store, a) = setup("chk-fail");
        // `git config --file` escribe en `a.txt` (rastreado): cambia lo revisado durante el check.
        let r = run(&store, a.id, &spec("git", &["config", "--file", "a.txt", "x.y", "z"]));
        assert_eq!(r.state, CheckState::Failed);
        assert_eq!(r.exit_code, Some(0));
        assert!(r.note.unwrap().contains("huella"));
        assert_ne!(r.fingerprint_after.as_deref(), Some(r.fingerprint_before.as_str()));

        let r = run(&store, a.id, &spec("git", &["no-existe-este-comando"]));
        assert_eq!(r.state, CheckState::Failed);
        assert_ne!(r.exit_code, Some(0));
        assert!(!r.output.is_empty(), "la salida de error se conserva");
        assert!(store.close(a.id, r.id, &spec("git", &["no-existe-este-comando"]).definition_hash()).unwrap_err().contains("no pasó"));
    }

    #[test]
    fn missing_program_timeout_and_cancel() {
        let (store, a) = setup("chk-stop");
        let r = run(&store, a.id, &spec("rascal-no-existe-check", &[]));
        assert_eq!(r.state, CheckState::NotRunnable);
        assert!(r.note.is_some());

        let mut s = slow();
        s.timeout_secs = 1;
        let r = run(&store, a.id, &s);
        assert_eq!(r.state, CheckState::Interrupted);
        assert!(r.duration_ms.unwrap() < 10_000);

        let cancel = Arc::new(AtomicBool::new(false));
        let c2 = cancel.clone();
        let t = thread::spawn(move || {
            thread::sleep(Duration::from_millis(500));
            c2.store(true, Ordering::Relaxed);
        });
        let r = store.run_check(a.id, &slow(), &cancel, |_| {}).unwrap();
        t.join().unwrap();
        assert_eq!(r.state, CheckState::Cancelled);
        assert_eq!(store.get(a.id).unwrap().state, AttemptState::Ready);
        assert!(!store.check_status(a.id, Some(&slow().definition_hash())).unwrap().valid);
    }

    #[test]
    fn check_needs_a_free_worktree_and_crash_is_reconciled() {
        let (store, a) = setup("chk-lock");
        store.begin_session(a.id).unwrap();
        let ok = spec("git", &["--version"]);
        assert!(store.run_check(a.id, &ok, &AtomicBool::new(false), |_| {}).unwrap_err().contains("agente"));
        store.end_session(a.id, true).unwrap();

        // Rascal cae a mitad del check: queda `checking` con un check `running`.
        store.transition(a.id, &[AttemptState::Stopped], AttemptState::Checking, None).unwrap();
        {
            let conn = store.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO checks (attempt_id, definition_hash, command, fingerprint_before, state, started_at) VALUES (?1, 'h', 'c', 'f', 'running', 0)",
                [a.id],
            )
            .unwrap();
        }
        assert!(store.begin_session(a.id).unwrap_err().contains("check en curso"));
        let r = store.reconcile_all();
        assert_eq!(r.len(), 1);
        assert_eq!(store.get(a.id).unwrap().state, AttemptState::Stopped);
        assert_eq!(store.last_check(a.id).unwrap().unwrap().state, CheckState::Interrupted);
    }

    #[test]
    fn output_keeps_the_tail() {
        let mut out = String::new();
        for i in 0..20_000 {
            push_capped(&mut out, &format!("línea {i} con algo de texto para llenar"));
        }
        assert!(out.len() <= OUTPUT_LIMIT + 64);
        assert!(out.starts_with("[… salida anterior recortada …]\n"));
        assert!(out.trim_end().ends_with("línea 19999 con algo de texto para llenar"));
    }
}
