//! Sesión de agente por proyecto (Codex o Claude Code), con turnos, aprobaciones y cancelación.
//!
//! Cada sesión es un proceso del agente en su Job Object, detrás del contrato común
//! (`rascal_core::adapter`), con un hilo que traduce sus eventos a una vista (`SessionView`)
//! que la UI pinta. La vista vive aquí: al recargar la
//! ventana, la UI pide el estado completo y sigue con los eventos.
//!
//! Detenerse solo cuenta como confirmado cuando `shutdown` lo confirma (Job vacío y ningún
//! proceso escapado vivo). Si no, queda el registro en disco y el proyecto se bloquea hasta
//! que `ledger::reconcile` confirme que no queda nada.
//!
//! Cada sesión trabaja en un intento (`rascal_core::attempt`): un worktree y una rama propios,
//! con el bloqueo escrito en SQLite antes de lanzar el agente. El agente es el del intento
//! (se elige al crearlo) y su referencia de sesión se guarda en él, así "Reanudar" funciona
//! también después de reiniciar Rascal.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::Duration;

use rascal_core::opencode::OpenCodeOptions;
use rascal_core::adapter::{self, Account, AgentItem, AgentKind, AgentSession, ApprovalPrompt, CancelOutcome, ClaudeMode, ClaudeOptions, Decision, Limits, ModelChoice, OpenSpec, TurnStats};
use rascal_core::attempt::{Attempt, AttemptState, Attempts, NewAttempt};
use rascal_core::git::{FilePair, Review};
use serde::Serialize;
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

/// Elemento de la conversación, como lo traduce el adaptador del agente.
pub type ItemView = AgentItem;
/// Solicitud de permiso, como la traduce el adaptador del agente.
pub type ApprovalView = ApprovalPrompt;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionView {
    pub project: String,
    /// Crece con cada cambio; la UI descarta eventos con `rev` menor o igual al de la vista.
    pub rev: u64,
    pub state: AgentState,
    pub items: Vec<ItemView>,
    pub approvals: Vec<ApprovalView>,
    /// Límites de la suscripción (5 h y semanal), si el agente los informó.
    pub limits: Option<Limits>,
    /// Cifras del último turno terminado.
    pub last_turn: Option<TurnStats>,
    /// Suma de `cost_usd` de los turnos de esta sesión (precio de lista, no se cobra con suscripción).
    pub session_cost_usd: f64,
    /// Hay una conversación cerrada que se puede reanudar.
    pub can_resume: bool,
    /// Intento en el que trabaja (o trabajó) la sesión: worktree, rama y estado.
    pub attempt: Option<Attempt>,
    /// Modo de permisos de la sesión abierta (solo Claude).
    pub mode: Option<ClaudeMode>,
    /// Modelo elegido en la sesión abierta. `None`: el de la cuenta.
    pub model: Option<String>,
    /// Modelos que ofrece el agente de la sesión abierta.
    pub models: Vec<ModelChoice>,
    /// Esfuerzo elegido en la sesión abierta. `None`: el de la configuración.
    pub effort: Option<String>,
    /// Última llamada al modelo de la conversación (milisegundos Unix): del turno terminado o,
    /// para una conversación que se puede reanudar, de su transcript. La caché del prompt
    /// caduca a la hora: pasado ese tiempo, seguir la conversación reescribe todo su contexto.
    pub last_activity_ms: Option<u64>,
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
    server: Option<Arc<dyn AgentSession>>,
    /// Ya se avisó en esta sesión de que los comandos aprobados corren fuera del sandbox.
    sandbox_noted: bool,
    /// Conversación cuyo transcript ya se leyó para `last_turn` y `last_activity_ms`.
    probed: Option<String>,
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

    /// Hay una sesión de agente abierta (o abriéndose o cerrándose) en el proyecto.
    pub(crate) fn session_open(&self, project: &str) -> bool {
        self.sessions.lock().unwrap().get(project).is_some_and(|s| s.server.is_some() || matches!(s.view.state, AgentState::Starting | AgentState::Stopping))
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

    fn server(&self, project: &str) -> Result<Arc<dyn AgentSession>, String> {
        let sessions = self.sessions.lock().unwrap();
        let s = sessions.get(project).ok_or("no hay sesión")?;
        s.server.clone().ok_or_else(|| "la sesión no está activa".into())
    }

    /// Cierra el servidor y anota si la detención quedó confirmada.
    fn stop(&self, project: &str) {
        let (server, running) = {
            let mut sessions = self.sessions.lock().unwrap();
            let Some(s) = sessions.get_mut(project) else { return };
            let running = matches!(s.view.state, AgentState::Running { .. });
            (s.server.take(), running)
        };
        let Some(server) = server else { return };
        self.update(project, |s| s.view.state = AgentState::Stopping);
        // Se pide al agente que cierre el turno; después se cierra el proceso y se confirma.
        // Ni `turn/interrupt` de Codex ni `interrupt` de Claude garantizan que los comandos
        // hayan terminado: lo garantiza el cierre confirmado.
        if running {
            let _ = server.cancel();
        }
        let result = server.shutdown(SHUTDOWN_GRACE);
        let attempt_id = self.sessions.lock().unwrap().get(project).and_then(|s| s.view.attempt.as_ref().map(|a| a.id));
        let attempt = match (self.attempts(), attempt_id) {
            (Ok(store), Some(id)) => store.end_session(id, result.confirmed).ok(),
            _ => None,
        };
        self.update(project, |s| {
            if let Some(a) = attempt {
                set_attempt(s, a);
            }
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
                limits: None,
                last_turn: None,
                session_cost_usd: 0.0,
                can_resume: false,
                attempt: None,
                mode: None,
                model: None,
                models: Vec::new(),
                effort: None,
                last_activity_ms: None,
            },
            server: None,
            sandbox_noted: false,
            probed: None,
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
    // Sin sesión abierta, el contexto y la última actividad salen del transcript de la CLI: así
    // la UI sabe, antes de reanudar, si la conversación está fría y cuánto pesa.
    if s.server.is_none() && a.agent == "claude" && s.probed != a.session_ref {
        probe_transcript(s, a.session_ref.as_deref());
    }
    s.view.attempt = Some(a);
}

/// Contexto y última actividad de la conversación `session_ref` según su transcript.
fn probe_transcript(s: &mut Session, session_ref: Option<&str>) {
    s.probed = session_ref.map(String::from);
    let call = session_ref.and_then(rascal_core::claude::transcript_last_call);
    s.view.last_activity_ms = call.map(|c| c.at_ms);
    s.view.last_turn = call.map(|c| TurnStats { context_tokens: Some(c.context_tokens), ..TurnStats::default() });
}

fn notice(text: &str) -> ItemView {
    let id = format!("notice-{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos());
    AgentItem::new(id, "notice", "completed", text)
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

/// Carpeta de los registros por proyecto de la versión anterior (antes de los intentos).
fn legacy_ledger_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(crate::data_dir(app)?.join("agents"))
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
    let store = match crate::data_dir(app) {
        Ok(dir) => Attempts::open(&dir.join("rascal.sqlite"), dir.join("attempts"), rascal_core::attempt::default_worktrees_root()),
        Err(e) => Err(e),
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
/// `agent` (`claude`, por defecto, o `codex`) solo cuenta con `newAttempt`: los demás usan el
/// del intento.
/// Tarda unos segundos: corre fuera del hilo principal.
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn agent_start(app: AppHandle, agents: State<'_, Agents>, project: String, mode: String, attempt: Option<i64>, agent: Option<String>, task: Option<String>, base: Option<String>) -> Result<(), String> {
    let agent = AgentKind::parse(agent.as_deref().unwrap_or("claude"))?;
    let mode = match mode.as_str() {
        "resume" => Mode::Resume,
        "newThread" => Mode::NewThread,
        "newAttempt" => Mode::NewAttempt,
        other => return Err(format!("modo desconocido: {other}")),
    };
    open_session(&app, &agents, &project, mode, attempt, NewOptions { agent, task, base })
}

/// Datos para un intento nuevo (`Mode::NewAttempt`, o si el proyecto no tiene ninguno).
struct NewOptions {
    agent: AgentKind,
    task: Option<String>,
    base: Option<String>,
}

impl NewOptions {
    fn none() -> Self {
        NewOptions { agent: AgentKind::Claude, task: None, base: None }
    }
}

pub(crate) fn project_root(app: &AppHandle, project: &str) -> Result<PathBuf, String> {
    let projects = crate::load_projects(app)?;
    Ok(PathBuf::from(&projects.iter().find(|p| p.id == project).ok_or_else(|| format!("proyecto {project} no existe"))?.root))
}

/// Elige el intento (`attempt`, si no el que muestra el panel, si no el último del proyecto,
/// o uno nuevo), lo reserva y abre su agente en el worktree. Con `Mode::Resume`, reanuda la
/// conversación guardada; si no se puede, abre una nueva y lo avisa.
fn open_session(app: &AppHandle, agents: &Agents, project: &str, mode: Mode, attempt: Option<i64>, new: NewOptions) -> Result<(), String> {
    let NewOptions { agent, task, base } = new;
    let project = project.to_string();
    let shown = {
        let mut sessions = agents.sessions.lock().unwrap();
        let s = sessions.entry(project.clone()).or_insert_with(|| Session::new(&project));
        if matches!(s.view.state, AgentState::Starting | AgentState::Stopping) || s.server.is_some() {
            return Err("la sesión ya está activa".into());
        }
        (s.view.attempt.as_ref().map(|a| a.id), s.view.state.clone())
    };
    let (shown, before) = shown;
    let store = agents.attempts()?;
    agents.update(&project, |s| s.view.state = AgentState::Starting);
    let fail = |error: String| {
        agents.update(&project, |s| s.view.state = AgentState::Failed { error: error.clone() });
        Err(error)
    };
    // Rechazos antes de tocar nada: la sesión vuelve a como estaba y el motivo llega como
    // error de la acción, no como estado «Error» que se queda en la cabecera.
    let refuse = |error: String| {
        agents.update(&project, |s| s.view.state = before.clone());
        Err(error)
    };
    // Un roadmap exportado en conflicto pide una decisión antes de lanzar agentes (SPEC-001).
    match store.export_blocker(&project) {
        Ok(Some(reason)) | Err(reason) => return refuse(reason),
        Ok(None) => {}
    }

    // 1. El intento: el pedido, el que muestra el panel, el último del proyecto, o uno nuevo.
    let usable = |a: &Attempt| !matches!(a.state, AttemptState::Failed | AttemptState::Creating | AttemptState::Closed);
    let chosen = match attempt.or(shown) {
        Some(id) if mode != Mode::NewAttempt => match store.get(id) {
            Ok(a) if a.project != project => return refuse(format!("el intento {} no es de este proyecto", a.name)),
            Ok(a) if usable(&a) => Some(a),
            // No abrir en silencio otro intento que el que se ve.
            Ok(a) if a.state == AttemptState::Closed => return refuse(format!("el intento {} está cerrado: crea uno nuevo", a.name)),
            // Pedido explícito de un intento que no sirve: error. Si solo era el mostrado, el último.
            Ok(a) if attempt.is_some() => return refuse(format!("el intento {} no se puede abrir (estado {:?})", a.name, a.state)),
            Err(e) if attempt.is_some() => return refuse(e),
            _ => None,
        },
        _ => None,
    };
    let latest = match chosen {
        Some(a) => Some(a),
        None => store.list(&project)?.into_iter().find(usable),
    };
    // Conversación nueva: se limpia la vista solo ahora, cuando ya no hay rechazo posible
    // (si la sesión estaba abierta, el usuario no pierde lo que veía).
    if mode != Mode::Resume {
        agents.update(&project, |s| s.view.items.clear());
    }
    let attempt = match (mode, latest) {
        (Mode::NewAttempt, _) | (_, None) => {
            let repo = match project_root(app, &project) {
                Ok(r) => r,
                Err(e) => return fail(e),
            };
            let new = NewAttempt { project: project.clone(), repo, task: task.filter(|t| !t.trim().is_empty()), agent: agent.as_str().into(), base_ref: base.unwrap_or_default() };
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
    let kind = match AgentKind::parse(&attempt.agent) {
        Ok(k) => k,
        Err(e) => {
            if let Ok(a) = store.end_session(attempt.id, true) {
                agents.show_attempt(&project, a);
            }
            return fail(e);
        }
    };
    let claude = claude_options(app, &project);
    let opencode = opencode_options(app, &project);
    let spec = OpenSpec {
        cwd: attempt.worktree.clone(),
        ledger: Some(store.ledger_path(attempt.id)),
        resume: if mode == Mode::Resume { attempt.session_ref.clone() } else { None },
        claude: claude.clone(),
        opencode: opencode.clone(),
        // Claude ve y gestiona las tareas del proyecto (servidor MCP de Rascal).
        tools: (kind == AgentKind::Claude).then(|| rascal_core::host::Tools(Arc::new(crate::task_tools::TaskTools::new(app.clone(), project.clone(), attempt.id)))),
    };
    let opened = match adapter::open(kind, &spec) {
        Ok(o) => o,
        Err(e) => {
            // `open` ya cerró el proceso si llegó a lanzarlo; si no pudo confirmarlo, lo dice el
            // error y el registro sigue en disco: `reconcile` decide al volver a abrir.
            let confirmed = !std::fs::exists(store.ledger_path(attempt.id)).unwrap_or(false);
            if let Ok(a) = store.end_session(attempt.id, confirmed) {
                agents.show_attempt(&project, a);
            }
            return fail(e);
        }
    };
    let server: Arc<dyn AgentSession> = Arc::from(opened.session);
    // Codex tiene el id del hilo al abrir; Claude lo anuncia en el primer turno.
    if let Some(r) = server.session_ref() {
        let _ = store.set_session_ref(attempt.id, Some(&r));
    }
    let attempt = store.get(attempt.id).unwrap_or(attempt);
    let label = kind.label();
    agents.update(&project, |s| {
        s.server = Some(server.clone());
        set_attempt(s, attempt.clone());
        s.view.state = AgentState::Idle;
        // El uso es de la suscripción del agente: no se mezcla el de otro.
        s.view.limits = None;
        s.view.session_cost_usd = 0.0;
        // Reanudada, la conversación conserva su contexto y su antigüedad; si no, empieza en cero.
        let resumed_ref = if opened.resumed == Some(true) && kind == AgentKind::Claude { attempt.session_ref.clone() } else { None };
        probe_transcript(s, resumed_ref.as_deref());
        s.sandbox_noted = false;
        let claude_session = kind == AgentKind::Claude;
        let opencode_session = kind == AgentKind::OpenCode;
        s.view.mode = if claude_session { Some(claude.permission_mode) } else if opencode_session { Some(opencode.mode()) } else { None };
        s.view.model = if claude_session { claude.model.clone() } else if opencode_session { opencode.model.clone() } else { None };
        s.view.models = server.models();
        s.view.effort = if claude_session { claude.effort.clone() } else if opencode_session { opencode.effort.clone() } else { None };
        s.push(notice(&match opened.resumed {
            Some(true) => format!("{label} reanudó la conversación del intento {}: conserva el contexto.", attempt.name),
            Some(false) => format!("No se pudo reanudar la conversación: {label} empieza sin el contexto anterior."),
            // La ruta del worktree está en la fila del intento (al pasar el ratón y en VS Code).
            None => format!("Sesión de {label} abierta en el intento {}.", attempt.name),
        }));
        if kind == AgentKind::Claude {
            s.push(notice(&format!("Claude Code con {}.", claude.describe())));
            if cfg!(windows) {
                s.push(notice("Claude Code no tiene sandbox en Windows: cada comando que apruebes corre con tus permisos. Rascal lo contiene en un Job Object para poder detenerlo."));
            }
        }
        if kind == AgentKind::OpenCode {
            let model = opencode.model.as_deref().unwrap_or("el modelo de tu configuración de OpenCode");
            s.push(notice(&format!("OpenCode con {model}, en {}: {}. No tiene sandbox: Rascal contiene sus procesos en un Job Object.", mode_label(opencode.mode()), opencode_scope(opencode.mode()))));
        }
    });
    let app2 = app.clone();
    let attempt_id = attempt.id;
    thread::spawn(move || pump(app2, project, attempt_id, server));
    Ok(())
}

/// Texto del aviso de una aprobación: lo mismo que dice la tarjeta del panel, más el detalle.
fn approval_text(label: &str, a: &adapter::ApprovalPrompt) -> String {
    let what = match a.kind.as_str() {
        "command" => format!("{label} pide ejecutar un comando"),
        "fileChange" => format!("{label} pide cambiar un archivo"),
        _ => format!("{label} pide usar {}", a.tool.as_deref().unwrap_or("una herramienta")),
    };
    // Un archivo se nombra relativo a la carpeta del intento: la ruta completa no cabe en el aviso.
    let file = a.command.as_deref().filter(|_| a.kind == "fileChange").map(|p| {
        let path = std::path::Path::new(p);
        a.cwd.as_deref().and_then(|c| path.strip_prefix(c).ok()).or_else(|| path.file_name().map(std::path::Path::new)).unwrap_or(path).to_string_lossy().into_owned()
    });
    match file.as_deref().or(a.command.as_deref()).or(a.reason.as_deref()).map(str::trim).filter(|t| !t.is_empty()) {
        Some(detail) => {
            let short: String = detail.chars().take(120).collect();
            format!("{what}: {short}")
        }
        None => format!("{what}."),
    }
}

fn images_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(crate::data_dir(app)?.join("images"))
}

/// Guarda en disco las imágenes de un resultado de herramienta (por su SHA-256, así una captura
/// repetida no se duplica) y deja en el elemento solo la ruta: la vista de la sesión viaja entera
/// a la UI en cada cambio y no debe arrastrar megas de base64.
fn store_images(app: &AppHandle, item: &mut AgentItem) {
    use base64::Engine as _;
    if item.images.iter().all(|i| i.data.is_empty()) {
        return;
    }
    let Ok(dir) = images_dir(app) else { return };
    let _ = std::fs::create_dir_all(&dir);
    item.images.retain_mut(|img| {
        if img.data.is_empty() {
            return img.path.is_some();
        }
        let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(img.data.as_bytes()) else { return false };
        let ext = match img.media_type.as_str() {
            "image/jpeg" => "jpg",
            "image/gif" => "gif",
            "image/webp" => "webp",
            _ => "png",
        };
        let path = dir.join(format!("{}.{ext}", &rascal_core::git::sha256_hex(&bytes)[..32]));
        if !path.exists() && std::fs::write(&path, &bytes).is_err() {
            return false;
        }
        img.data.clear();
        img.path = Some(path.to_string_lossy().into_owned());
        true
    });
}

/// Bytes de una imagen guardada por [`store_images`]. Solo sirve las de esa carpeta.
#[tauri::command]
pub fn agent_image(app: AppHandle, path: String) -> Result<tauri::ipc::Response, String> {
    let dir = std::fs::canonicalize(images_dir(&app)?).map_err(|e| e.to_string())?;
    let real = std::fs::canonicalize(&path).map_err(|_| "no existe esa imagen".to_string())?;
    if !real.starts_with(&dir) {
        return Err("esa ruta no es una imagen de la sesión".into());
    }
    std::fs::read(real).map(tauri::ipc::Response::new).map_err(|e| e.to_string())
}

/// Lee los eventos del agente hasta que se cierre o la sesión deje de usarlo.
fn pump(app: AppHandle, project: String, attempt_id: i64, server: Arc<dyn AgentSession>) {
    use crate::notify::{notify, Kind};
    let agents = app.state::<Agents>();
    let label = server.kind().label();
    let ours = |agents: &Agents| agents.sessions.lock().unwrap().get(&project).and_then(|s| s.server.clone()).is_some_and(|c| Arc::ptr_eq(&c, &server));
    loop {
        let Some(ev) = server.next_event(Duration::from_millis(500)) else {
            if !ours(&agents) {
                return;
            }
            continue;
        };
        match ev {
            adapter::AgentEvent::Item(mut item) => {
                store_images(&app, &mut item);
                agents.update(&project, |s| s.upsert(item))
            }
            adapter::AgentEvent::Delta { item_id, delta } => agents.delta(&project, &item_id, &delta),
            adapter::AgentEvent::Approval(a) => {
                notify(&app, &project, Kind::Approval, &approval_text(label, &a));
                agents.update(&project, |s| s.view.approvals.push(a));
            }
            adapter::AgentEvent::ApprovalResolved { request_id } => agents.update(&project, |s| s.view.approvals.retain(|a| a.request_id != request_id)),
            adapter::AgentEvent::TurnStarted { turn } => agents.update(&project, |s| s.view.state = AgentState::Running { turn }),
            adapter::AgentEvent::TurnEnded { error, interrupted } => {
                // Un turno cancelado lo pidió el usuario: no se avisa.
                match (&error, interrupted) {
                    (Some(e), _) => notify(&app, &project, Kind::TurnFailed, &format!("El turno de {label} falló: {e}")),
                    (None, false) => notify(&app, &project, Kind::TurnDone, &format!("{label} terminó el turno.")),
                    (None, true) => {}
                }
                agents.update(&project, |s| {
                    if matches!(s.view.state, AgentState::Running { .. }) {
                        s.view.state = AgentState::Idle;
                    }
                    s.view.approvals.clear();
                    match (error, interrupted) {
                        (Some(e), _) => s.push(notice(&format!("El turno falló: {e}"))),
                        (None, true) => s.push(notice("Turno cancelado.")),
                        _ => {}
                    }
                })
            }
            adapter::AgentEvent::Usage(limits) => agents.update(&project, |s| s.view.limits = Some(limits)),
            adapter::AgentEvent::Stats(stats) => agents.update(&project, |s| {
                s.view.session_cost_usd += stats.cost_usd.unwrap_or(0.0);
                s.view.last_turn = Some(stats);
                s.view.last_activity_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok().map(|d| d.as_millis() as u64);
            }),
            adapter::AgentEvent::SessionRef(r) => {
                if let Ok(store) = agents.attempts() {
                    let _ = store.set_session_ref(attempt_id, Some(&r));
                    if let Ok(a) = store.get(attempt_id) {
                        agents.update(&project, |s| set_attempt(s, a));
                    }
                }
            }
            adapter::AgentEvent::Notice(text) => agents.update(&project, |s| s.push(notice(&text))),
            adapter::AgentEvent::ModeChanged(mode) => agents.update(&project, |s| {
                s.view.mode = Some(mode);
                s.push(notice(&format!("Plan aprobado: Claude sigue en {}.", mode_label(mode))));
            }),
            adapter::AgentEvent::Closed => {
                if ours(&agents) {
                    notify(&app, &project, Kind::AgentClosed, &format!("El proceso de {label} se cerró."));
                    agents.update(&project, |s| s.push(notice(&format!("El proceso de {label} se cerró."))));
                    agents.stop(&project);
                }
                return;
            }
        }
    }
}

/// Estado de la cuenta del agente (sin datos personales). Solo Claude por ahora.
#[tauri::command(async)]
pub fn agent_account(agent: String) -> Result<Account, String> {
    match AgentKind::parse(&agent)? {
        AgentKind::Claude => adapter::claude_account(),
        AgentKind::Codex => Err("el estado de la cuenta de Codex no está disponible".into()),
        AgentKind::OpenCode => Err("OpenCode usa las claves de sus proveedores (`opencode auth list`): no hay una cuenta que mostrar".into()),
    }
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
    let server = agents.server(&project)?;
    let turn = server.send(text)?;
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
    let server = agents.server(&project)?;
    let approval = agents.sessions.lock().unwrap().get(&project).and_then(|s| s.view.approvals.iter().find(|a| a.request_id == request_id).cloned());
    server.decide(&request_id, decision)?;
    agents.update(&project, |s| {
        s.view.approvals.retain(|a| a.request_id != request_id);
        // Una vez por sesión: repetido tras cada comando solo era ruido.
        if decision == Decision::Accept && approval.as_ref().is_some_and(|a| a.outside_sandbox) && !s.sandbox_noted {
            s.sandbox_noted = true;
            s.push(notice("Los comandos que apruebas corren fuera del sandbox. Rascal los rastrea para poder detenerlos."));
        }
    });
    Ok(())
}

/// Cancela el turno. Si el agente lo cortó sin dejar comandos vivos (Claude), la sesión sigue.
/// Si no (Codex siempre, spike 4), se cierra con detención confirmada y se reanuda la misma
/// conversación, así el agente conserva el contexto.
#[tauri::command(async)]
pub fn agent_cancel(app: AppHandle, agents: State<'_, Agents>, project: String) -> Result<(), String> {
    let server = agents.server(&project)?;
    if server.cancel() == CancelOutcome::Interrupted {
        agents.update(&project, |s| s.push(notice("Turno cancelado: no quedó ningún comando vivo.")));
        return Ok(());
    }
    agents.stop(&project);
    let confirmed = agents.sessions.lock().unwrap().get(&project).is_some_and(|s| matches!(s.view.state, AgentState::Stopped { confirmed: true, .. }));
    if !confirmed {
        return Err("no se pudo confirmar la detención".into());
    }
    open_session(&app, &agents, &project, Mode::Resume, None, NewOptions::none())
}

pub fn mode_label(mode: ClaudeMode) -> &'static str {
    match mode {
        ClaudeMode::Default => "modo Manual",
        ClaudeMode::AcceptEdits => "modo Editar sin preguntar",
        ClaudeMode::Plan => "modo Plan",
        ClaudeMode::Auto => "modo Automático",
        ClaudeMode::BypassPermissions => "Acceso completo",
    }
}

/// Opciones de Claude guardadas del proyecto.
fn claude_options(app: &AppHandle, project: &str) -> ClaudeOptions {
    crate::load_projects(app).ok().and_then(|ps| ps.into_iter().find(|p| p.id == project)).and_then(|p| p.claude).unwrap_or_default()
}

/// La sesión abierta de Claude del proyecto, si la hay.
fn claude_server(agents: &Agents, project: &str) -> Option<Arc<dyn AgentSession>> {
    agents.sessions.lock().unwrap().get(project).and_then(|s| s.server.clone()).filter(|s| s.kind() == AgentKind::Claude)
}

/// Cambia el modo de permisos de Claude: en la sesión abierta (en caliente) y en el proyecto,
/// para las siguientes.
#[tauri::command(async)]
pub fn agent_set_mode(app: AppHandle, agents: State<'_, Agents>, project: String, mode: String) -> Result<(), String> {
    let mode = ClaudeMode::parse(&mode)?;
    if let Some(server) = claude_server(&agents, &project) {
        server.set_mode(mode)?;
        agents.update(&project, |s| {
            s.view.mode = Some(mode);
            s.push(notice(&format!("Claude pasa a {}.", mode_label(mode))));
        });
    }
    let mut opts = claude_options(&app, &project);
    opts.permission_mode = mode;
    crate::save_claude_options(&app, &project, &opts)
}

/// Cambia el modelo de Claude: en la sesión abierta (desde el turno siguiente) y en el proyecto.
#[tauri::command(async)]
pub fn agent_set_model(app: AppHandle, agents: State<'_, Agents>, project: String, model: Option<String>) -> Result<(), String> {
    let model = model.filter(|m| !m.trim().is_empty() && m != "default");
    let mut opts = claude_options(&app, &project);
    let mut drop_effort = false;
    if let Some(server) = claude_server(&agents, &project) {
        server.set_model(model.as_deref())?;
        let (choice, effort) = {
            let sessions = agents.sessions.lock().unwrap();
            let view = sessions.get(&project).map(|s| &s.view);
            let wanted = model.as_deref().unwrap_or("default");
            (view.and_then(|v| v.models.iter().find(|c| c.value == wanted).cloned()), view.and_then(|v| v.effort.clone()))
        };
        // Un esfuerzo que el modelo nuevo no admite vuelve al de la configuración.
        drop_effort = matches!((&choice, &effort), (Some(c), Some(e)) if !c.effort_levels.contains(e));
        if drop_effort {
            server.set_effort(None)?;
        }
        agents.update(&project, |s| {
            let name = choice.as_ref().map(|c| c.label.clone()).filter(|l| !l.is_empty()).or(model.clone()).unwrap_or_else(|| "el modelo por defecto".into());
            s.view.model = model.clone();
            s.push(notice(&format!("Claude usará {name} desde el próximo mensaje.")));
            if drop_effort {
                s.view.effort = None;
                s.push(notice(&format!("{name} no admite ese esfuerzo: vuelve al de tu configuración.")));
            }
        });
    }
    opts.model = model;
    if drop_effort {
        opts.effort = None;
    }
    crate::save_claude_options(&app, &project, &opts)
}

/// Modelos de la cuenta de Claude sin abrir sesión (`initialize` y cierre; no gasta uso).
#[tauri::command(async)]
pub fn claude_catalog(app: AppHandle, project: String) -> Result<adapter::ClaudeCatalog, String> {
    let root = project_root(&app, &project)?;
    adapter::claude_catalog(&root, &claude_options(&app, &project))
}

/// Opciones de OpenCode guardadas del proyecto.
fn opencode_options(app: &AppHandle, project: &str) -> OpenCodeOptions {
    crate::load_projects(app).ok().and_then(|ps| ps.into_iter().find(|p| p.id == project)).and_then(|p| p.opencode).unwrap_or_default()
}

/// La sesión abierta de OpenCode del proyecto, si la hay.
fn opencode_server(agents: &Agents, project: &str) -> Option<Arc<dyn AgentSession>> {
    agents.sessions.lock().unwrap().get(project).and_then(|s| s.server.clone()).filter(|s| s.kind() == AgentKind::OpenCode)
}

/// Modelos configurados en OpenCode (`opencode models`): sin abrir sesión ni gastar tokens.
#[tauri::command(async)]
pub fn opencode_catalog() -> Result<Vec<String>, String> {
    rascal_core::opencode::opencode_models()
}

/// Cambia el modelo de OpenCode: en la sesión abierta (desde el turno siguiente) y en el proyecto.
#[tauri::command(async)]
pub fn opencode_set_model(app: AppHandle, agents: State<'_, Agents>, project: String, model: Option<String>) -> Result<(), String> {
    let model = model.map(|m| m.trim().to_string()).filter(|m| !m.is_empty() && m != "default");
    if let Some(server) = opencode_server(&agents, &project) {
        server.set_model(model.as_deref())?;
        agents.update(&project, |s| {
            s.view.model = model.clone();
            s.push(notice(&match &model {
                Some(m) => format!("OpenCode usará {m} desde el próximo mensaje."),
                None => "El modelo de tu configuración vale desde la próxima sesión; esta sigue con el actual.".into(),
            }));
        });
    }
    let mut opts = opencode_options(&app, &project);
    opts.model = model;
    crate::save_opencode_options(&app, &project, &opts)
}

/// Qué pide permiso en OpenCode con cada modo (ver `rascal_core::opencode::auto_allows`).
fn opencode_scope(mode: ClaudeMode) -> &'static str {
    match mode {
        ClaudeMode::Default => "pide permiso para cada edición, comando, web y archivo fuera del worktree",
        ClaudeMode::Plan => "solo lee y propone un plan; lo demás pide permiso",
        ClaudeMode::BypassPermissions => "edita y ejecuta sin preguntar nada",
        _ => "edita el worktree sin preguntar; los comandos, la web y los archivos fuera del worktree piden permiso",
    }
}

/// Cambia el modo de permisos de OpenCode: en la sesión abierta (en caliente: Rascal responde
/// los permisos según el modo) y en el proyecto.
#[tauri::command(async)]
pub fn opencode_set_mode(app: AppHandle, agents: State<'_, Agents>, project: String, mode: String) -> Result<(), String> {
    let mode = ClaudeMode::parse(&mode)?;
    if !rascal_core::opencode::mode_supported(mode) {
        return Err("OpenCode no tiene modo Automático".into());
    }
    if let Some(server) = opencode_server(&agents, &project) {
        server.set_mode(mode)?;
        agents.update(&project, |s| {
            s.view.mode = Some(mode);
            s.push(notice(&format!("OpenCode pasa a {}: {}.", mode_label(mode), opencode_scope(mode))));
        });
    }
    let mut opts = opencode_options(&app, &project);
    opts.mode = Some(mode);
    crate::save_opencode_options(&app, &project, &opts)
}

/// Cambia el esfuerzo de OpenCode: en la sesión abierta (desde el turno siguiente) y en el proyecto.
#[tauri::command(async)]
pub fn opencode_set_effort(app: AppHandle, agents: State<'_, Agents>, project: String, effort: Option<String>) -> Result<(), String> {
    let effort = effort.map(|e| e.trim().to_ascii_lowercase()).filter(|e| !e.is_empty() && e != "default");
    if let Some(e) = &effort {
        if !rascal_core::opencode::OPENCODE_EFFORTS.contains(&e.as_str()) {
            return Err(format!("esfuerzo desconocido para OpenCode: {e}"));
        }
    }
    if let Some(server) = opencode_server(&agents, &project) {
        server.set_effort(effort.as_deref())?;
        agents.update(&project, |s| {
            s.view.effort = effort.clone();
            s.push(notice(&format!("Esfuerzo {} desde el próximo mensaje.", effort.as_deref().map(effort_label).unwrap_or("por defecto"))));
        });
    }
    let mut opts = opencode_options(&app, &project);
    opts.effort = effort;
    crate::save_opencode_options(&app, &project, &opts)
}

/// Cambia el esfuerzo de Claude: en la sesión abierta (desde el turno siguiente) y en el proyecto.
#[tauri::command(async)]
pub fn agent_set_effort(app: AppHandle, agents: State<'_, Agents>, project: String, effort: Option<String>) -> Result<(), String> {
    let effort = adapter::parse_effort(effort)?;
    if let Some(server) = claude_server(&agents, &project) {
        server.set_effort(effort.as_deref())?;
        agents.update(&project, |s| {
            s.view.effort = effort.clone();
            let name = effort.as_deref().map(effort_label).unwrap_or("el de tu configuración");
            s.push(notice(&format!("Esfuerzo {name} desde el próximo mensaje.")));
        });
    }
    let mut opts = claude_options(&app, &project);
    opts.effort = effort;
    crate::save_claude_options(&app, &project, &opts)
}

fn effort_label(effort: &str) -> &'static str {
    match effort {
        "low" => "bajo",
        "medium" => "medio",
        "high" => "alto",
        "xhigh" => "muy alto",
        "max" => "máximo",
        _ => "desconocido",
    }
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
