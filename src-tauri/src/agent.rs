//! Sesión de Codex por proyecto (`codex app-server`), con turnos, aprobaciones y cancelación.
//!
//! Cada sesión es un App Server en su Job Object, con un hilo que traduce los mensajes del
//! servidor a una vista (`SessionView`) que la UI pinta. La vista vive aquí: al recargar la
//! ventana, la UI pide el estado completo y sigue con los eventos.
//!
//! Detenerse solo cuenta como confirmado cuando `shutdown` lo confirma (Job vacío y ningún
//! proceso escapado vivo). Si no, queda el registro en disco y el proyecto se bloquea hasta
//! que `ledger::reconcile` confirme que no queda nada.
//!
//! Cada sesión trabaja en un intento (`rascal_core::attempt`): un worktree y una rama propios,
//! con el bloqueo escrito en SQLite antes de lanzar Codex. El id del hilo se guarda en el
//! intento, así "Reanudar" funciona también después de reiniciar Rascal.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::Duration;

use rascal_core::attempt::{Attempt, AttemptState, Attempts, NewAttempt};
use rascal_core::codex::{AppServer, AppServerSpec, ApprovalRequest, Decision, Incoming};
use rascal_core::git::{FilePair, Review};
use serde::Serialize;
use serde_json::Value;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

/// Mensajes que se conservan por sesión.
const MAX_ITEMS: usize = 500;
/// Salida de un comando que se conserva (caracteres).
const MAX_OUTPUT: usize = 64 * 1024;
const SHUTDOWN_GRACE: Duration = Duration::from_secs(3);

#[derive(Clone, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum AgentState {
    /// Sin sesión abierta.
    Closed,
    Starting,
    Idle,
    Running { turn: String },
    Stopping,
    #[serde(rename_all = "camelCase")]
    Stopped { confirmed: bool, strays: u32 },
    Failed { error: String },
    /// Quedan procesos de una sesión anterior sin confirmar: no se puede iniciar otra.
    Blocked { reason: String },
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemView {
    pub id: String,
    /// `user`, `agent`, `command`, `fileChange` o `notice`.
    pub kind: String,
    pub status: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalView {
    pub request_id: String,
    /// `command` o `fileChange`.
    pub kind: String,
    pub command: Option<String>,
    pub cwd: Option<String>,
    pub reason: Option<String>,
    /// Solo las decisiones que el servidor ofrece y que Rascal sabe enviar.
    pub decisions: Vec<String>,
    /// El comando correrá fuera del sandbox. Rascal lo rastrea porque escapa del Job.
    pub outside_sandbox: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionView {
    pub project: String,
    /// Crece con cada cambio; la UI descarta eventos con `rev` menor o igual al de la vista.
    pub rev: u64,
    pub state: AgentState,
    pub items: Vec<ItemView>,
    pub approvals: Vec<ApprovalView>,
    /// Uso de la ventana de 5 h de la suscripción, si Codex lo informó.
    pub usage_percent: Option<f64>,
    /// Hay una conversación cerrada que se puede reanudar.
    pub can_resume: bool,
    /// Intento en el que trabaja (o trabajó) la sesión: worktree, rama y estado.
    pub attempt: Option<Attempt>,
}

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AgentEvent {
    /// Vista completa de la sesión (cambios de estado, aprobaciones, mensajes nuevos).
    Session { view: SessionView },
    /// Texto que se añade a un mensaje o a la salida de un comando.
    #[serde(rename_all = "camelCase")]
    Delta { project: String, rev: u64, item_id: String, delta: String },
}

struct Session {
    view: SessionView,
    server: Option<Arc<AppServer>>,
    thread: Option<String>,
    pending: HashMap<String, ApprovalRequest>,
}

/// Cómo abrir la sesión.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    /// Mismo intento y misma conversación, si existe.
    Resume,
    /// Mismo intento (mismo worktree), conversación nueva.
    NewThread,
    /// Intento nuevo: worktree y rama nuevos desde la base.
    NewAttempt,
}

#[derive(Default)]
pub struct Agents {
    sessions: Mutex<HashMap<String, Session>>,
    sink: Arc<Mutex<Option<Channel<AgentEvent>>>>,
    attempts: OnceLock<Arc<Attempts>>,
}

impl Agents {
    fn emit(&self, e: AgentEvent) {
        if let Some(ch) = self.sink.lock().unwrap().as_ref() {
            let _ = ch.send(e);
        }
    }

    /// Cambia la vista de `project` y manda la vista completa.
    fn update(&self, project: &str, f: impl FnOnce(&mut Session)) {
        let view = {
            let mut sessions = self.sessions.lock().unwrap();
            let s = sessions.entry(project.to_string()).or_insert_with(|| Session::new(project));
            f(s);
            s.view.rev += 1;
            s.view.clone()
        };
        self.emit(AgentEvent::Session { view });
    }

    /// Añade texto a un elemento sin mandar la vista completa.
    fn delta(&self, project: &str, item_id: &str, delta: &str) {
        let rev = {
            let mut sessions = self.sessions.lock().unwrap();
            let Some(s) = sessions.get_mut(project) else { return };
            let Some(item) = s.view.items.iter_mut().find(|i| i.id == item_id) else { return };
            append_capped(&mut item.text, delta);
            s.view.rev += 1;
            s.view.rev
        };
        self.emit(AgentEvent::Delta { project: project.into(), rev, item_id: item_id.into(), delta: delta.into() });
    }

    pub(crate) fn attempts(&self) -> Result<Arc<Attempts>, String> {
        self.attempts.get().cloned().ok_or_else(|| "el registro de intentos no está disponible".to_string())
    }

    /// Pone el intento en la vista y recalcula si hay conversación para reanudar.
    fn show_attempt(&self, project: &str, attempt: Attempt) {
        self.update(project, |s| set_attempt(s, attempt));
    }

    /// Id del intento que muestra el panel del proyecto.
    pub(crate) fn shown_attempt(&self, project: &str) -> Option<i64> {
        self.sessions.lock().unwrap().get(project).and_then(|s| s.view.attempt.as_ref().map(|a| a.id))
    }

    /// Actualiza el intento en la vista solo si sigue siendo el que se muestra.
    pub(crate) fn refresh_attempt(&self, project: &str, attempt: Attempt) {
        if self.shown_attempt(project) == Some(attempt.id) {
            self.show_attempt(project, attempt);
        }
    }

    fn server(&self, project: &str) -> Result<(Arc<AppServer>, String), String> {
        let sessions = self.sessions.lock().unwrap();
        let s = sessions.get(project).ok_or("no hay sesión")?;
        match (&s.server, &s.thread) {
            (Some(srv), Some(thread)) => Ok((srv.clone(), thread.clone())),
            _ => Err("la sesión no está activa".into()),
        }
    }

    /// Cierra el servidor y anota si la detención quedó confirmada.
    fn stop(&self, project: &str) {
        let (server, turn) = {
            let mut sessions = self.sessions.lock().unwrap();
            let Some(s) = sessions.get_mut(project) else { return };
            let turn = match &s.view.state {
                AgentState::Running { turn } => Some(turn.clone()),
                _ => None,
            };
            (s.server.take().map(|srv| (srv, s.thread.clone())), turn)
        };
        let Some((server, thread)) = server else { return };
        self.update(project, |s| s.view.state = AgentState::Stopping);
        // `turn/interrupt` no detiene los comandos (S1, spike 4): se pide igual para que Codex
        // cierre el turno, y después se cierra el servidor y se confirma.
        if let (Some(thread), Some(turn)) = (thread, turn) {
            let _ = server.request_timeout("turn/interrupt", serde_json::json!({ "threadId": thread, "turnId": turn }), Duration::from_secs(3));
        }
        let result = server.shutdown(SHUTDOWN_GRACE);
        let attempt_id = self.sessions.lock().unwrap().get(project).and_then(|s| s.view.attempt.as_ref().map(|a| a.id));
        let attempt = match (self.attempts(), attempt_id) {
            (Ok(store), Some(id)) => store.end_session(id, result.confirmed).ok(),
            _ => None,
        };
        self.update(project, |s| {
            s.thread = None;
            if let Some(a) = attempt {
                set_attempt(s, a);
            }
            s.pending.clear();
            s.view.approvals.clear();
            // El servidor ya no dirá cómo terminaron: lo que seguía en curso quedó detenido.
            for item in s.view.items.iter_mut().filter(|i| i.status == "inProgress") {
                item.status = if result.confirmed { "stopped".into() } else { "unconfirmed".into() };
            }
            s.view.state = AgentState::Stopped { confirmed: result.confirmed, strays: result.strays };
            if !result.confirmed {
                s.push(notice("No se pudo confirmar que no quede ningún proceso. El intento queda bloqueado hasta confirmarlo."));
            }
        });
    }
}

impl Session {
    fn new(project: &str) -> Self {
        Session {
            view: SessionView {
                project: project.into(),
                rev: 0,
                state: AgentState::Closed,
                items: Vec::new(),
                approvals: Vec::new(),
                usage_percent: None,
                can_resume: false,
                attempt: None,
            },
            server: None,
            thread: None,
            pending: HashMap::new(),
        }
    }

    fn push(&mut self, item: ItemView) {
        if self.view.items.len() >= MAX_ITEMS {
            self.view.items.remove(0);
        }
        self.view.items.push(item);
    }

    fn upsert(&mut self, item: ItemView) {
        match self.view.items.iter_mut().find(|i| i.id == item.id) {
            // El texto final de Codex reemplaza al acumulado por deltas, salvo que venga vacío.
            Some(cur) => {
                let text = if item.text.is_empty() { std::mem::take(&mut cur.text) } else { item.text };
                *cur = ItemView { text, ..item };
            }
            None => self.push(item),
        }
    }
}

fn set_attempt(s: &mut Session, a: Attempt) {
    s.view.can_resume = a.session_ref.is_some() && !a.state.locked() && s.server.is_none();
    s.view.attempt = Some(a);
}

fn notice(text: &str) -> ItemView {
    ItemView {
        id: format!("notice-{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos()),
        kind: "notice".into(),
        status: "completed".into(),
        text: text.into(),
        command: None,
        exit_code: None,
    }
}

fn append_capped(s: &mut String, delta: &str) {
    s.push_str(delta);
    if s.len() > MAX_OUTPUT {
        let mut cut = s.len() - MAX_OUTPUT;
        while !s.is_char_boundary(cut) {
            cut += 1;
        }
        s.drain(..cut);
    }
}

/// Traduce un `item` de Codex. `None` para los que no se muestran (razonamiento, por ejemplo).
fn item_view(item: &Value) -> Option<ItemView> {
    let s = |k: &str| item.get(k).and_then(Value::as_str).map(str::to_string);
    let id = s("id")?;
    let status = s("status").unwrap_or_else(|| if item.get("completedAtMs").is_some_and(|v| !v.is_null()) { "completed".into() } else { "inProgress".into() });
    let (kind, text, command) = match item.get("type").and_then(Value::as_str)? {
        "agentMessage" => ("agent", s("text").unwrap_or_default(), None),
        "userMessage" => {
            let text = item
                .get("content")
                .and_then(Value::as_array)
                .map(|c| c.iter().filter_map(|p| p.get("text").and_then(Value::as_str)).collect::<Vec<_>>().join("\n"))
                .unwrap_or_default();
            ("user", text, None)
        }
        "commandExecution" => {
            // Se muestra el comando que pidió el modelo, no la línea completa de pwsh.
            let shown = item
                .pointer("/commandActions/0/command")
                .and_then(Value::as_str)
                .map(str::to_string)
                .or_else(|| s("command"));
            ("command", s("aggregatedOutput").unwrap_or_default(), shown)
        }
        "fileChange" => {
            let paths = item
                .get("changes")
                .and_then(Value::as_array)
                .map(|c| c.iter().filter_map(|ch| ch.get("path").and_then(Value::as_str)).collect::<Vec<_>>().join("\n"))
                .unwrap_or_default();
            ("fileChange", paths, None)
        }
        _ => return None,
    };
    Some(ItemView { id, kind: kind.into(), status, text, command, exit_code: item.get("exitCode").and_then(Value::as_i64) })
}

fn approval_view(req: &ApprovalRequest, request_id: &str) -> ApprovalView {
    let decisions = ["accept", "decline", "cancel"].into_iter().filter(|d| req.available.iter().any(|a| a == d)).map(str::to_string).collect();
    let command = req.method == rascal_core::codex::COMMAND_APPROVAL;
    ApprovalView {
        request_id: request_id.into(),
        kind: if command { "command".into() } else { "fileChange".into() },
        command: req.command.clone(),
        cwd: req.cwd.clone(),
        reason: req.reason.clone(),
        decisions,
        // Con `on-request`, los comandos del sandbox no piden permiso: los que lo piden son
        // los que correrán fuera de él.
        outside_sandbox: command,
    }
}

/// Lee los mensajes del servidor hasta que se cierre.
fn pump(app: AppHandle, project: String, server: Arc<AppServer>) {
    let agents = app.state::<Agents>();
    loop {
        let Some(msg) = server.recv(Duration::from_millis(500)) else {
            // Sin mensajes: si la sesión ya no usa este servidor, se termina el hilo.
            let current = agents.sessions.lock().unwrap().get(&project).and_then(|s| s.server.clone());
            if current.is_none_or(|c| !Arc::ptr_eq(&c, &server)) {
                return;
            }
            continue;
        };
        if let Some(req) = ApprovalRequest::from_incoming(&msg) {
            let request_id = req.id.to_string();
            agents.update(&project, |s| {
                s.view.approvals.push(approval_view(&req, &request_id));
                s.pending.insert(request_id.clone(), req);
            });
            continue;
        }
        match msg {
            Incoming::Notification { method, params } => on_notification(&agents, &project, &method, &params),
            Incoming::Request { id, method, .. } => {
                // Solicitudes que Rascal no maneja todavía: se rechazan para no colgar el turno.
                let _ = server.respond(&id, serde_json::json!({ "decision": "cancel" }));
                agents.update(&project, |s| s.push(notice(&format!("Solicitud no soportada: {method}"))));
            }
            Incoming::Stderr { .. } => {}
            Incoming::Closed => {
                let ours = agents.sessions.lock().unwrap().get(&project).and_then(|s| s.server.clone()).is_some_and(|c| Arc::ptr_eq(&c, &server));
                if ours {
                    agents.update(&project, |s| s.push(notice("El App Server se cerró.")));
                    agents.stop(&project);
                }
                return;
            }
        }
    }
}

fn on_notification(agents: &Agents, project: &str, method: &str, params: &Value) {
    match method {
        "item/started" | "item/completed" => {
            if let Some(item) = params.get("item").and_then(item_view) {
                agents.update(project, |s| s.upsert(item));
            }
        }
        "item/agentMessage/delta" | "item/commandExecution/outputDelta" => {
            let id = params.get("itemId").and_then(Value::as_str).unwrap_or_default();
            let delta = params.get("delta").and_then(Value::as_str).unwrap_or_default();
            agents.delta(project, id, delta);
        }
        "serverRequest/resolved" => {
            let id = params.get("requestId").map(Value::to_string).unwrap_or_default();
            agents.update(project, |s| {
                s.pending.remove(&id);
                s.view.approvals.retain(|a| a.request_id != id);
            });
        }
        "turn/started" => {
            if let Some(turn) = params.pointer("/turn/id").and_then(Value::as_str) {
                let turn = turn.to_string();
                agents.update(project, |s| s.view.state = AgentState::Running { turn });
            }
        }
        "turn/completed" => {
            let status = params.pointer("/turn/status").and_then(Value::as_str).unwrap_or("").to_string();
            let error = params.pointer("/turn/error/message").and_then(Value::as_str).map(str::to_string);
            agents.update(project, |s| {
                if matches!(s.view.state, AgentState::Running { .. }) {
                    s.view.state = AgentState::Idle;
                }
                s.pending.clear();
                s.view.approvals.clear();
                match (status.as_str(), error) {
                    (_, Some(e)) => s.push(notice(&format!("El turno falló: {e}"))),
                    ("interrupted", None) => s.push(notice("Turno cancelado.")),
                    _ => {}
                }
            });
        }
        "account/rateLimits/updated" => {
            if let Some(p) = params.pointer("/rateLimits/primary/usedPercent").and_then(Value::as_f64) {
                agents.update(project, |s| s.view.usage_percent = Some(p));
            }
        }
        "error" => {
            let text = params.pointer("/error/message").and_then(Value::as_str).unwrap_or("error de Codex").to_string();
            agents.update(project, |s| s.push(notice(&text)));
        }
        _ => {}
    }
}

/// Carpeta de los registros por proyecto de la versión anterior (antes de los intentos).
fn legacy_ledger_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("agents"))
}

/// Al arrancar Rascal: abre el registro de intentos, reconcilia lo que dejó la ejecución
/// anterior y muestra el último intento de cada proyecto.
pub fn init(app: &AppHandle) {
    let agents = app.state::<Agents>();
    // Registros de la versión anterior, uno por proyecto: se terminan y se borran.
    #[cfg(windows)]
    if let Ok(entries) = legacy_ledger_dir(app).and_then(|d| std::fs::read_dir(d).map_err(|e| e.to_string())) {
        for entry in entries.flatten() {
            if entry.path().extension().and_then(|e| e.to_str()) == Some("json") {
                let _ = rascal_core::ledger::reconcile(&entry.path());
            }
        }
    }
    let _ = legacy_ledger_dir;
    let store = match app.path().app_data_dir() {
        Ok(dir) => Attempts::open(&dir.join("rascal.sqlite"), dir.join("attempts"), rascal_core::attempt::default_worktrees_root()),
        Err(e) => Err(e.to_string()),
    };
    let store = match store {
        Ok(s) => Arc::new(s),
        Err(e) => {
            eprintln!("intentos: {e}");
            return;
        }
    };
    let _ = agents.attempts.set(store.clone());
    for r in store.reconcile_all() {
        eprintln!("intento {} reconciliado: {:?} {}", r.name, r.state, r.note.unwrap_or_default());
    }
    let Ok(projects) = crate::load_projects(app) else { return };
    for p in projects {
        if let Some(latest) = store.list(&p.id).ok().and_then(|l| l.into_iter().next()) {
            let blocked = latest.state == AttemptState::Blocked;
            let reason = latest.note.clone().unwrap_or_default();
            agents.update(&p.id, |s| {
                set_attempt(s, latest);
                if blocked {
                    s.view.state = AgentState::Blocked { reason };
                }
            });
        }
    }
}

pub fn stop_all(app: &AppHandle) {
    let agents = app.state::<Agents>();
    let projects: Vec<String> = agents.sessions.lock().unwrap().keys().cloned().collect();
    for p in projects {
        agents.stop(&p);
    }
}

#[tauri::command]
pub fn agent_subscribe(agents: State<'_, Agents>, on_event: Channel<AgentEvent>) {
    *agents.sink.lock().unwrap() = Some(on_event);
}

#[tauri::command]
pub fn agent_list(agents: State<'_, Agents>) -> Vec<SessionView> {
    agents.sessions.lock().unwrap().values().map(|s| s.view.clone()).collect()
}

/// Abre la sesión. `mode`: `resume` (mismo intento y conversación), `newThread` (mismo
/// intento, conversación nueva) o `newAttempt` (worktree y rama nuevos desde `base`).
/// `attempt` elige el intento con `resume` y `newThread`; sin él, el que muestra el panel.
/// Tarda unos segundos: corre fuera del hilo principal.
#[tauri::command(async)]
pub fn agent_start(app: AppHandle, agents: State<'_, Agents>, project: String, mode: String, attempt: Option<i64>, task: Option<String>, base: Option<String>) -> Result<(), String> {
    let mode = match mode.as_str() {
        "resume" => Mode::Resume,
        "newThread" => Mode::NewThread,
        "newAttempt" => Mode::NewAttempt,
        other => return Err(format!("modo desconocido: {other}")),
    };
    if mode != Mode::Resume {
        agents.update(&project, |s| s.view.items.clear());
    }
    open_session(&app, &agents, &project, mode, attempt, task, base)
}

fn project_root(app: &AppHandle, project: &str) -> Result<PathBuf, String> {
    let projects = crate::load_projects(app)?;
    Ok(PathBuf::from(&projects.iter().find(|p| p.id == project).ok_or_else(|| format!("proyecto {project} no existe"))?.root))
}

/// Elige el intento (`attempt`, si no el que muestra el panel, si no el último del proyecto,
/// o uno nuevo), lo reserva y abre el App Server en su worktree. Con `Mode::Resume`, reanuda
/// el hilo guardado; si no se puede, abre uno nuevo y lo avisa.
fn open_session(app: &AppHandle, agents: &Agents, project: &str, mode: Mode, attempt: Option<i64>, task: Option<String>, base: Option<String>) -> Result<(), String> {
    let project = project.to_string();
    let shown = {
        let mut sessions = agents.sessions.lock().unwrap();
        let s = sessions.entry(project.clone()).or_insert_with(|| Session::new(&project));
        if matches!(s.view.state, AgentState::Starting | AgentState::Stopping) || s.server.is_some() {
            return Err("la sesión ya está activa".into());
        }
        s.view.attempt.as_ref().map(|a| a.id)
    };
    let store = agents.attempts()?;
    agents.update(&project, |s| s.view.state = AgentState::Starting);
    let fail = |error: String| {
        agents.update(&project, |s| s.view.state = AgentState::Failed { error: error.clone() });
        Err(error)
    };

    // 1. El intento: el pedido, el que muestra el panel, el último del proyecto, o uno nuevo.
    let usable = |a: &Attempt| !matches!(a.state, AttemptState::Failed | AttemptState::Creating | AttemptState::Closed);
    let chosen = match attempt.or(shown) {
        Some(id) if mode != Mode::NewAttempt => match store.get(id) {
            Ok(a) if a.project != project => return fail(format!("el intento {} no es de este proyecto", a.name)),
            Ok(a) if usable(&a) => Some(a),
            // No abrir en silencio otro intento que el que se ve.
            Ok(a) if a.state == AttemptState::Closed => return fail(format!("el intento {} está cerrado: crea uno nuevo", a.name)),
            // Pedido explícito de un intento que no sirve: error. Si solo era el mostrado, el último.
            Ok(a) if attempt.is_some() => return fail(format!("el intento {} no se puede abrir (estado {:?})", a.name, a.state)),
            Err(e) if attempt.is_some() => return fail(e),
            _ => None,
        },
        _ => None,
    };
    let latest = match chosen {
        Some(a) => Some(a),
        None => store.list(&project)?.into_iter().find(usable),
    };
    let attempt = match (mode, latest) {
        (Mode::NewAttempt, _) | (_, None) => {
            let repo = match project_root(app, &project) {
                Ok(r) => r,
                Err(e) => return fail(e),
            };
            let new = NewAttempt { project: project.clone(), repo, task: task.filter(|t| !t.trim().is_empty()), agent: "codex".into(), base_ref: base.unwrap_or_default() };
            match store.create(new) {
                Ok(a) => {
                    agents.update(&project, |s| s.push(notice(&format!("Intento {} creado en la rama {} desde {} ({}).", a.name, a.branch, a.base_ref, &a.base_commit[..7]))));
                    a
                }
                Err(e) => return fail(format!("no se pudo crear el intento: {e}")),
            }
        }
        (_, Some(a)) => a,
    };

    // 2. Desbloquear si una sesión anterior quedó sin confirmar.
    if attempt.state == AttemptState::Blocked {
        let r = store.reconcile(attempt.id)?;
        if r.state == AttemptState::Blocked {
            let reason = r.note.unwrap_or_else(|| "detención sin confirmar".into());
            agents.update(&project, |s| s.view.state = AgentState::Blocked { reason: reason.clone() });
            if let Ok(a) = store.get(attempt.id) {
                agents.show_attempt(&project, a);
            }
            return Err(reason);
        }
    }

    // 3. Reservar el worktree antes de lanzar nada (SPEC-002).
    let attempt = match store.begin_session(attempt.id) {
        Ok(a) => a,
        Err(e) => {
            if let Ok(a) = store.get(attempt.id) {
                agents.show_attempt(&project, a);
            }
            return fail(e);
        }
    };
    agents.show_attempt(&project, attempt.clone());
    let cwd = attempt.worktree.clone();

    let mut spec = AppServerSpec::new(&cwd);
    spec.ledger = Some(store.ledger_path(attempt.id));
    let server = match AppServer::spawn(&spec) {
        Ok(s) => Arc::new(s),
        Err(e) => {
            if let Ok(a) = store.end_session(attempt.id, true) {
                agents.show_attempt(&project, a);
            }
            return fail(format!("no se pudo iniciar Codex: {e}"));
        }
    };
    let resume = if mode == Mode::Resume { attempt.session_ref.clone() } else { None };
    let mut resumed = None;
    let ready = (|| -> Result<String, String> {
        server.initialize("rascal")?;
        match server.account_type()?.as_deref() {
            Some("chatgpt") => {}
            other => return Err(format!("Codex no usa la cuenta de ChatGPT (cuenta: {other:?}). Inicia sesión con `codex login`.")),
        }
        if cfg!(windows) {
            let ready = server.sandbox_readiness()?;
            if ready != "ready" {
                return Err(format!("el sandbox de Windows no está listo: {ready}"));
            }
        }
        if let Some(id) = &resume {
            match server.thread_resume(id, &cwd) {
                Ok(t) => {
                    resumed = Some(true);
                    return Ok(t);
                }
                Err(e) => {
                    resumed = Some(false);
                    eprintln!("thread/resume {id}: {e}");
                }
            }
        }
        // Hilo guardado (no efímero) para poder reanudarlo tras cancelar o reiniciar.
        server.thread_start_with(&cwd, false)
    })();
    let thread = match ready {
        Ok(t) => t,
        Err(e) => {
            let s = server.shutdown(SHUTDOWN_GRACE);
            if let Ok(a) = store.end_session(attempt.id, s.confirmed) {
                agents.show_attempt(&project, a);
            }
            return fail(e);
        }
    };
    let _ = store.set_session_ref(attempt.id, Some(&thread));
    let attempt = store.get(attempt.id).unwrap_or(attempt);
    agents.update(&project, |s| {
        s.server = Some(server.clone());
        s.thread = Some(thread);
        set_attempt(s, attempt.clone());
        s.view.state = AgentState::Idle;
        s.push(notice(&match resumed {
            Some(true) => format!("Codex reanudó la conversación del intento {}: conserva el contexto.", attempt.name),
            Some(false) => "No se pudo reanudar la conversación: Codex empieza sin el contexto anterior.".to_string(),
            None => format!("Sesión de Codex abierta en el intento {} ({}).", attempt.name, attempt.worktree.display()),
        }));
    });
    let app2 = app.clone();
    thread::spawn(move || pump(app2, project, server));
    Ok(())
}

#[tauri::command(async)]
pub fn agent_send(agents: State<'_, Agents>, project: String, text: String) -> Result<(), String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("mensaje vacío".into());
    }
    if agents.sessions.lock().unwrap().get(&project).is_some_and(|s| matches!(s.view.state, AgentState::Running { .. })) {
        return Err("hay un turno en curso".into());
    }
    let (server, thread) = agents.server(&project)?;
    let cwd = agents.sessions.lock().unwrap().get(&project).and_then(|s| s.view.attempt.as_ref().map(|a| a.worktree.clone())).ok_or("la sesión no tiene intento")?;
    let turn = server.turn_start(&thread, &cwd, text)?;
    agents.update(&project, |s| {
        if !matches!(s.view.state, AgentState::Running { .. }) {
            s.view.state = AgentState::Running { turn };
        }
    });
    Ok(())
}

#[tauri::command(async)]
pub fn agent_decide(agents: State<'_, Agents>, project: String, request_id: String, decision: String) -> Result<(), String> {
    let decision = match decision.as_str() {
        "accept" => Decision::Accept,
        "decline" => Decision::Decline,
        "cancel" => Decision::Cancel,
        other => return Err(format!("decisión desconocida: {other}")),
    };
    let (server, _) = agents.server(&project)?;
    let req = agents.sessions.lock().unwrap().get(&project).and_then(|s| s.pending.get(&request_id).cloned()).ok_or("la solicitud ya no está pendiente")?;
    server.decide(&req, decision)?;
    agents.update(&project, |s| {
        s.pending.remove(&request_id);
        s.view.approvals.retain(|a| a.request_id != request_id);
        if decision == Decision::Accept && req.method == rascal_core::codex::COMMAND_APPROVAL {
            s.push(notice("Comando aprobado fuera del sandbox. Rascal lo rastrea para poder detenerlo."));
        }
    });
    Ok(())
}

/// Cancela el turno: cierra el servidor y confirma que no quede nada (S1/S2, spike 4).
/// Después abre otro servidor que reanuda el mismo hilo, así Codex conserva el contexto.
#[tauri::command(async)]
pub fn agent_cancel(app: AppHandle, agents: State<'_, Agents>, project: String) -> Result<(), String> {
    agents.stop(&project);
    let confirmed = agents.sessions.lock().unwrap().get(&project).is_some_and(|s| matches!(s.view.state, AgentState::Stopped { confirmed: true, .. }));
    if !confirmed {
        return Err("no se pudo confirmar la detención".into());
    }
    open_session(&app, &agents, &project, Mode::Resume, None, None, None)
}

#[tauri::command(async)]
pub fn agent_stop(agents: State<'_, Agents>, project: String) {
    agents.stop(&project);
}

/// Intentos del proyecto, del más reciente al más antiguo.
#[tauri::command]
pub fn attempt_list(agents: State<'_, Agents>, project: String) -> Result<Vec<Attempt>, String> {
    agents.attempts()?.list(&project)
}

/// Muestra otro intento del proyecto en el panel, sin abrir sesión. Solo sin sesión activa:
/// el intento abierto tiene el worktree reservado y la conversación en curso.
#[tauri::command]
pub fn attempt_select(agents: State<'_, Agents>, project: String, id: i64) -> Result<(), String> {
    let attempt = agents.attempts()?.get(id)?;
    if attempt.project != project {
        return Err(format!("el intento {} no es de este proyecto", attempt.name));
    }
    {
        let sessions = agents.sessions.lock().unwrap();
        if let Some(s) = sessions.get(&project) {
            if s.server.is_some() || matches!(s.view.state, AgentState::Starting | AgentState::Stopping) {
                return Err("cierra la sesión antes de cambiar de intento".into());
            }
            if s.view.attempt.as_ref().is_some_and(|a| a.id == id) {
                return Ok(());
            }
            if s.view.attempt.as_ref().is_some_and(|a| a.state == AttemptState::Checking) {
                return Err("espera a que termine el check antes de cambiar de intento".into());
            }
        }
    }
    let state = match attempt.state {
        AttemptState::Blocked => AgentState::Blocked { reason: attempt.note.clone().unwrap_or_else(|| "detención sin confirmar".into()) },
        _ => AgentState::Closed,
    };
    agents.update(&project, |s| {
        s.view.items.clear();
        s.view.approvals.clear();
        s.pending.clear();
        s.view.state = state;
        set_attempt(s, attempt);
    });
    Ok(())
}

/// Cambios del intento de la sesión frente a su commit base, con la huella del estado revisable.
#[tauri::command(async)]
pub fn attempt_review(agents: State<'_, Agents>, project: String) -> Result<Review, String> {
    let id = agents.sessions.lock().unwrap().get(&project).and_then(|s| s.view.attempt.as_ref().map(|a| a.id)).ok_or("no hay intento en este proyecto")?;
    agents.attempts()?.review(id)
}

/// Base y versión actual de un archivo del intento que muestra el panel, para el visor de diff.
#[tauri::command(async)]
pub fn attempt_file(agents: State<'_, Agents>, project: String, path: String) -> Result<FilePair, String> {
    let id = agents.sessions.lock().unwrap().get(&project).and_then(|s| s.view.attempt.as_ref().map(|a| a.id)).ok_or("no hay intento en este proyecto")?;
    agents.attempts()?.file_pair(id, &path)
}
