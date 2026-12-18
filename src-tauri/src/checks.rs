//! Check obligatorio del intento y cierre con evidencia (SPEC-004, ADR-006).
//!
//! La definición vive en `projects.json` (`check` del proyecto) y se lee en cada acción: la
//! UI solo pide "ejecutar el check" del intento que muestra el panel, no manda el comando.
//! El trabajo lo hace `rascal_core::check`; aquí se conecta con la vista del panel.

use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rascal_core::check::{CheckEvent, CheckRun, CheckSpec, CheckStatus, Closure};
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{AppHandle, State};

use crate::agent::Agents;

/// Límite por defecto del check.
const DEFAULT_TIMEOUT_SECS: u64 = 600;
/// Cada cuánto se manda la salida acumulada a la UI.
const FLUSH_EVERY: Duration = Duration::from_millis(150);

/// El check tal como se escribe en `projects.json`. Argumentos estructurados, sin shell.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckConfig {
    pub program: String,
    #[serde(default)]
    pub args: Vec<String>,
    /// Relativa al worktree del intento.
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default)]
    pub timeout_secs: Option<u64>,
}

impl CheckConfig {
    fn spec(&self) -> CheckSpec {
        CheckSpec {
            program: self.program.clone(),
            args: self.args.clone(),
            cwd: self.cwd.clone().filter(|c| !c.trim().is_empty()),
            env: self.env.clone(),
            timeout_secs: self.timeout_secs.unwrap_or(DEFAULT_TIMEOUT_SECS),
        }
    }
}

/// Checks en curso, por intento, con su señal de cancelación.
#[derive(Default)]
pub struct Checks {
    running: Mutex<HashMap<i64, Arc<AtomicBool>>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Configured {
    /// La definición tal como está en `projects.json`, para el editor.
    pub config: CheckConfig,
    pub command: String,
    pub definition_hash: String,
    pub timeout_secs: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckInfo {
    pub attempt_id: i64,
    pub configured: Option<Configured>,
    pub running: bool,
    pub status: CheckStatus,
}

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CheckStream {
    Started { check_id: i64, command: String },
    Output { text: String },
}

fn project_config(app: &AppHandle, project: &str) -> Result<Option<CheckConfig>, String> {
    let projects = crate::load_projects(app)?;
    let p = projects.into_iter().find(|p| p.id == project).ok_or_else(|| format!("proyecto {project} no existe"))?;
    Ok(p.check)
}

fn project_check(app: &AppHandle, project: &str) -> Result<Option<CheckSpec>, String> {
    Ok(project_config(app, project)?.as_ref().map(CheckConfig::spec))
}

/// Guarda (o quita, con `None`) el check del proyecto. La definición se valida aquí; ejecutar
/// sigue leyéndola de `projects.json`, nunca de la UI. Cambiarla deja no vigentes los
/// resultados anteriores (cambia la huella de la definición).
#[tauri::command]
pub fn project_set_check(app: AppHandle, project: String, check: Option<CheckConfig>) -> Result<(), String> {
    let value = match check {
        Some(mut c) => {
            c.cwd = c.cwd.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
            c.spec().validate()?;
            Some(serde_json::to_value(c).map_err(|e| e.to_string())?)
        }
        None => None,
    };
    crate::set_project_key(&app, &project, "check", value)
}

fn shown(agents: &Agents, project: &str) -> Result<i64, String> {
    agents.shown_attempt(project).ok_or_else(|| "no hay intento en este proyecto".to_string())
}

/// Check configurado y estado del último check del intento que muestra el panel.
#[tauri::command(async)]
pub fn check_status(app: AppHandle, agents: State<'_, Agents>, checks: State<'_, Checks>, project: String) -> Result<CheckInfo, String> {
    let id = shown(&agents, &project)?;
    let config = project_config(&app, &project)?;
    let spec = config.as_ref().map(CheckConfig::spec);
    let def = spec.as_ref().map(CheckSpec::definition_hash);
    let status = agents.attempts()?.check_status(id, def.as_deref())?;
    Ok(CheckInfo {
        attempt_id: id,
        configured: config.zip(spec).map(|(config, s)| Configured { config, command: s.display(), definition_hash: s.definition_hash(), timeout_secs: s.timeout_secs }),
        running: checks.running.lock().unwrap().contains_key(&id),
        status,
    })
}

/// Ejecuta el check en el worktree del intento. Manda la salida por `on_output` mientras corre
/// y devuelve el resultado guardado. Tarda lo que tarde el check: corre fuera del hilo principal.
#[tauri::command(async)]
pub fn check_run(app: AppHandle, agents: State<'_, Agents>, checks: State<'_, Checks>, project: String, on_output: Channel<CheckStream>) -> Result<CheckRun, String> {
    let id = shown(&agents, &project)?;
    let spec = project_check(&app, &project)?.ok_or("el proyecto no tiene un check configurado (campo `check` en projects.json)")?;
    let store = agents.attempts()?;
    if let Some(reason) = store.export_blocker(&project)? {
        return Err(reason);
    }
    let cancel = {
        let mut running = checks.running.lock().unwrap();
        if running.contains_key(&id) {
            return Err("ya hay un check en curso en este intento".into());
        }
        let flag = Arc::new(AtomicBool::new(false));
        running.insert(id, flag.clone());
        flag
    };
    let mut pending = String::new();
    let mut last_flush = Instant::now();
    let result = store.run_check(id, &spec, &cancel, |e| match e {
        CheckEvent::Started { attempt, run } => {
            agents.refresh_attempt(&project, attempt.clone());
            let _ = on_output.send(CheckStream::Started { check_id: run.id, command: run.command.clone() });
        }
        CheckEvent::Output(line) => {
            pending.push_str(line);
            pending.push('\n');
            if last_flush.elapsed() >= FLUSH_EVERY {
                let _ = on_output.send(CheckStream::Output { text: std::mem::take(&mut pending) });
                last_flush = Instant::now();
            }
        }
    });
    if !pending.is_empty() {
        let _ = on_output.send(CheckStream::Output { text: pending });
    }
    checks.running.lock().unwrap().remove(&id);
    if let Ok(a) = store.get(id) {
        if let Ok(run) = &result {
            notify_check(&app, &project, &a.name, run);
        }
        agents.refresh_attempt(&project, a);
    }
    result
}

/// Aviso al terminar un check, salvo si lo canceló el usuario.
fn notify_check(app: &AppHandle, project: &str, attempt: &str, run: &CheckRun) {
    use crate::notify::{notify, Kind};
    use rascal_core::check::CheckState;
    let (kind, what) = match run.state {
        CheckState::Passed => (Kind::CheckPassed, "pasó: ya puedes aprobar y cerrar"),
        CheckState::Failed => (Kind::CheckFailed, "falló"),
        CheckState::NotRunnable => (Kind::CheckFailed, "no se pudo ejecutar"),
        CheckState::Interrupted => (Kind::CheckFailed, "se interrumpió (tiempo agotado)"),
        CheckState::Cancelled | CheckState::Running => return,
    };
    notify(app, project, kind, &format!("El check del intento {attempt} {what}."));
}

/// Pide cancelar el check en curso del intento que muestra el panel.
#[tauri::command]
pub fn check_cancel(agents: State<'_, Agents>, checks: State<'_, Checks>, project: String) -> Result<(), String> {
    let id = shown(&agents, &project)?;
    let running = checks.running.lock().unwrap();
    let flag = running.get(&id).ok_or("no hay un check en curso")?;
    flag.store(true, Ordering::Relaxed);
    Ok(())
}

/// Integra en la rama actual del checkout principal el commit aprobado del intento que se ve.
#[tauri::command(async)]
pub fn attempt_integrate(agents: State<'_, Agents>, project: String) -> Result<Closure, String> {
    let id = shown(&agents, &project)?;
    let store = agents.attempts()?;
    let closure = store.integrate(id)?;
    if let Ok(a) = store.get(id) {
        agents.refresh_attempt(&project, a);
    }
    Ok(closure)
}

/// Aprobación humana: cierra el intento con `check_id` como evidencia, si sigue valiendo.
#[tauri::command(async)]
pub fn attempt_close(app: AppHandle, agents: State<'_, Agents>, project: String, check_id: i64) -> Result<Closure, String> {
    let id = shown(&agents, &project)?;
    let spec = project_check(&app, &project)?.ok_or("el proyecto no tiene un check configurado")?;
    let store = agents.attempts()?;
    let closure = store.close(id, check_id, &spec.definition_hash())?;
    if let Ok(a) = store.get(id) {
        agents.refresh_attempt(&project, a);
    }
    Ok(closure)
}
