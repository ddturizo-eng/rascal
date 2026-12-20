//! Contrato común de los agentes (MEJORAS §1): Codex (`codex app-server`) y Claude Code
//! (`claude -p` con stream-json) detrás de la misma interfaz.
//!
//! Los conceptos son los que nombra el Agent Client Protocol: abrir o reanudar una sesión,
//! enviar un mensaje, resolver una solicitud de permiso, cancelar y cerrar. Cada adaptador
//! traduce su protocolo a [`AgentEvent`], que es lo único que ve la UI. La contención es la
//! misma para los dos ([`crate::contained`]): un Job Object, rastreo de escapados y cierre
//! confirmado.
//!
//! Diferencias que el contrato deja a la vista:
//! - **Cancelar.** `turn/interrupt` de Codex no detiene los comandos (spike 4): hay que cerrar
//!   el servidor, confirmar y reanudar ([`CancelOutcome::Restart`]). `interrupt` de Claude sí
//!   los terminó en el spike 5, pero solo se da por bueno si el Job vuelve a tener los mismos
//!   procesos que al empezar el turno (la CLI y su shell persistente) y no hay escapados vivos.
//! - **Sandbox.** Codex corre los comandos en el sandbox de Windows y solo pide permiso para
//!   los que saldrán de él. Claude Code no tiene sandbox en Windows nativo: todo comando que
//!   aprueba el usuario corre con sus permisos ([`ApprovalPrompt::outside_sandbox`]).

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::claude::{self, ClaudeSession, ClaudeSpec, PermissionRequest, TurnResult};
use crate::codex::{self, AppServer, AppServerSpec, ApprovalRequest};
use crate::contained::Shutdown;

pub use crate::codex::Decision;

/// Proveedor del agente. Se fija al crear el intento: la referencia de sesión es de uno solo.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AgentKind {
    Codex,
    Claude,
    /// OpenCode por ACP, con el modelo que se elija (DeepSeek, Qwen, GLM…).
    OpenCode,
}

impl AgentKind {
    pub fn parse(s: &str) -> Result<Self, String> {
        match s {
            "codex" => Ok(AgentKind::Codex),
            "claude" => Ok(AgentKind::Claude),
            "opencode" => Ok(AgentKind::OpenCode),
            other => Err(format!("agente desconocido: {other}")),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            AgentKind::Codex => "codex",
            AgentKind::Claude => "claude",
            AgentKind::OpenCode => "opencode",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            AgentKind::Codex => "Codex",
            AgentKind::Claude => "Claude",
            AgentKind::OpenCode => "OpenCode",
        }
    }
}

/// Elemento de la conversación, ya traducido.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentItem {
    pub id: String,
    /// `user`, `agent`, `command`, `fileChange`, `tool` o `notice`.
    pub kind: String,
    /// `inProgress`, `completed`, `failed`, `declined`…
    pub status: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i64>,
    /// Herramienta de Claude que lo produjo (`Read`, `Edit`, `mcp__…`): la UI resume con ella
    /// («Leyó 2 archivos, editó flow.mjs»).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool: Option<String>,
    /// Archivo que lee o cambia, si lo hay.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// Líneas añadidas y quitadas por un cambio de archivo (calculadas de la entrada de la herramienta).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub added: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub removed: Option<u32>,
    /// Imágenes del resultado (una captura leída con `Read`, la de una herramienta MCP…). El
    /// núcleo las trae en base64; la app las guarda en disco y deja solo la ruta.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<ItemImage>,
    /// Lo que la herramienta dice que hace (`description` de Bash): la línea viva de la acción
    /// en curso.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// Lista de tareas del agente (`TodoWrite`): la UI muestra la última como tarjeta.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub todos: Vec<AgentTodo>,
}

/// Una tarea de la lista del agente.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentTodo {
    pub content: String,
    /// `pending`, `in_progress` o `completed`.
    pub status: String,
    /// Forma en gerundio («Ejecutando las pruebas»), para la acción en curso.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub active_form: String,
}

/// Imagen de un resultado de herramienta.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemImage {
    pub media_type: String,
    /// Base64 tal como llega; vacío cuando ya está guardada en `path`.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub data: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

impl AgentItem {
    pub fn new(id: impl Into<String>, kind: &str, status: &str, text: impl Into<String>) -> Self {
        AgentItem {
            id: id.into(),
            kind: kind.into(),
            status: status.into(),
            text: text.into(),
            command: None,
            exit_code: None,
            tool: None,
            path: None,
            added: None,
            removed: None,
            images: Vec::new(),
            title: None,
            todos: Vec::new(),
        }
    }
}

/// Líneas de un texto, como las cuenta un diff (un final sin salto de línea cuenta).
fn line_count(s: &str) -> u32 {
    if s.is_empty() { 0 } else { s.lines().count() as u32 }
}

/// Líneas añadidas y quitadas por una herramienta de archivo, a partir de su entrada.
fn edit_stats(name: &str, input: &Value) -> Option<(u32, u32)> {
    let s = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
    match name {
        "Write" => Some((line_count(&s(input, "content")), 0)),
        "Edit" => Some((line_count(&s(input, "new_string")), line_count(&s(input, "old_string")))),
        "MultiEdit" => {
            let edits = input.get("edits")?.as_array()?;
            Some(edits.iter().fold((0, 0), |(a, d), e| (a + line_count(&s(e, "new_string")), d + line_count(&s(e, "old_string")))))
        }
        _ => None,
    }
}

/// Solicitud de permiso, ya traducida.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalPrompt {
    pub request_id: String,
    /// `command`, `fileChange` o `tool`.
    pub kind: String,
    /// Nombre de la herramienta (Claude) o `None` (Codex).
    pub tool: Option<String>,
    pub command: Option<String>,
    pub cwd: Option<String>,
    pub reason: Option<String>,
    /// Solo las decisiones que el agente admite.
    pub decisions: Vec<String>,
    /// La acción correrá sin sandbox, con los permisos del usuario.
    pub outside_sandbox: bool,
}

/// Lo que pasa en la sesión, en orden.
#[derive(Debug, Clone, PartialEq)]
pub enum AgentEvent {
    /// Elemento nuevo o actualizado (mismo `id`).
    Item(AgentItem),
    /// Texto que se añade a un elemento.
    Delta { item_id: String, delta: String },
    Approval(ApprovalPrompt),
    /// El agente retiró o resolvió una solicitud.
    ApprovalResolved { request_id: String },
    TurnStarted { turn: String },
    /// Fin del turno. `error` si falló; `interrupted` si se canceló.
    TurnEnded { error: Option<String>, interrupted: bool },
    /// Uso de los límites de la suscripción.
    Usage(Limits),
    /// Cifras del turno que termina; llega justo antes de `TurnEnded`.
    Stats(TurnStats),
    /// Id para reanudar la conversación (Claude lo anuncia en el primer turno).
    SessionRef(String),
    /// El agente cambió de modo de permisos por su cuenta (al aprobar un plan).
    ModeChanged(ClaudeMode),
    Notice(String),
    /// El proceso terminó.
    Closed,
}

/// Resultado de cancelar el turno.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CancelOutcome {
    /// El turno terminó y no queda ningún comando vivo: la sesión sigue abierta.
    Interrupted,
    /// Hay que cerrar la sesión (con detención confirmada) y reanudarla.
    Restart,
}

/// Una sesión de agente abierta en un worktree.
pub trait AgentSession: Send + Sync {
    fn kind(&self) -> AgentKind;
    /// Id para reanudar la conversación, si ya se conoce.
    fn session_ref(&self) -> Option<String>;
    /// Empieza un turno con `text`. Devuelve el id del turno.
    fn send(&self, text: &str) -> Result<String, String>;
    /// Resuelve una solicitud de permiso.
    fn decide(&self, request_id: &str, decision: Decision) -> Result<(), String>;
    fn cancel(&self) -> CancelOutcome;
    /// Siguiente evento, o `None` si no llegó nada en `timeout`.
    fn next_event(&self, timeout: Duration) -> Option<AgentEvent>;
    /// Cierra el proceso y confirma que no quede nada del grupo.
    fn shutdown(&self, grace: Duration) -> Shutdown;
    /// Cambia el modo de permisos sin cerrar la sesión. Vale también a mitad de turno.
    fn set_mode(&self, _mode: ClaudeMode) -> Result<(), String> {
        Err(format!("{} no cambia de modo en caliente", self.kind().label()))
    }
    /// Cambia el modelo sin cerrar la sesión. `None`: el de la cuenta. Vale desde el turno siguiente.
    fn set_model(&self, _model: Option<&str>) -> Result<(), String> {
        Err(format!("{} no cambia de modelo en caliente", self.kind().label()))
    }
    /// Cambia el esfuerzo sin cerrar la sesión. `None`: el de la configuración. Vale desde el turno siguiente.
    fn set_effort(&self, _effort: Option<&str>) -> Result<(), String> {
        Err(format!("{} no cambia de esfuerzo en caliente", self.kind().label()))
    }
    /// Modelos que ofrece el agente, si los informa.
    fn models(&self) -> Vec<ModelChoice> {
        Vec::new()
    }
}

/// Qué configuración del usuario carga Claude Code dentro del intento.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ClaudeProfile {
    /// Solo la configuración del proyecto (`--setting-sources project,local`): sin los
    /// plugins, hooks, skills ni permisos de `~/.claude/settings.json`. El `CLAUDE.md` del
    /// proyecto y la sesión de claude.ai siguen. Por defecto.
    #[default]
    Isolated,
    /// Todo lo del usuario: plugins, hooks (`SessionStart`, `UserPromptSubmit`…) y skills.
    User,
}

/// Qué pide permiso. Se elige por proyecto y se cambia en caliente desde el compositor.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ClaudeMode {
    /// Manual: cada edición y cada comando (`--permission-mode default`).
    #[default]
    Default,
    /// Las ediciones dentro del worktree no preguntan; los comandos sí (`acceptEdits`).
    AcceptEdits,
    /// Solo lee y propone un plan; no edita ni ejecuta hasta aprobarlo (`plan`).
    Plan,
    /// Un clasificador de Claude Code decide qué necesita permiso (`auto`).
    Auto,
    /// Acceso completo: nada pide permiso (`bypassPermissions`). En Windows no hay sandbox.
    BypassPermissions,
}

impl ClaudeMode {
    pub fn arg(self) -> &'static str {
        match self {
            ClaudeMode::Default => "default",
            ClaudeMode::AcceptEdits => "acceptEdits",
            ClaudeMode::Plan => "plan",
            ClaudeMode::Auto => "auto",
            ClaudeMode::BypassPermissions => "bypassPermissions",
        }
    }

    pub fn parse(s: &str) -> Result<Self, String> {
        serde_json::from_value(Value::String(s.into())).map_err(|_| format!("modo de permisos desconocido: {s}"))
    }

    pub fn describe(self) -> &'static str {
        match self {
            ClaudeMode::Default => "modo Manual: pide permiso para cada edición y cada comando",
            ClaudeMode::AcceptEdits => "edita el worktree sin preguntar; los comandos sí piden permiso",
            ClaudeMode::Plan => "modo Plan: solo lee y propone; no edita ni ejecuta hasta que apruebes el plan",
            ClaudeMode::Auto => "modo Automático: Claude Code decide qué acciones necesitan tu permiso",
            ClaudeMode::BypassPermissions => "acceso completo: edita y ejecuta comandos sin preguntar",
        }
    }
}

/// Opciones de Claude Code por proyecto (`claude` en `projects.json`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ClaudeOptions {
    pub profile: ClaudeProfile,
    pub permission_mode: ClaudeMode,
    /// Alias (`opus`, `sonnet`, `haiku`…) o id completo. `None`: el de la cuenta.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// Esfuerzo (`low`, `medium`, `high`, `xhigh`, `max`). `None`: el de la configuración.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    /// Todas las herramientas integradas de Claude Code. Por defecto, solo las que se usan en un
    /// intento ([`LEAN_TOOLS`]): cada definición viaja en cada llamada al modelo.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub all_tools: bool,
}

/// Herramientas integradas por defecto: shell, archivos, búsqueda, lista de tareas, web y salir
/// del modo Plan. Medido con la CLI 2.1.353 (`claude -p` en una carpeta vacía, perfil aislado):
/// el juego completo son 34,5k tokens de prompt por llamada y este unos 14,2k. Lo que queda fuera
/// (subagentes, notebooks, tareas en segundo plano, cron…) no se usa en un intento. Las
/// herramientas MCP de Rascal no dependen de esto.
pub const LEAN_TOOLS: &[&str] = &["Bash", "Read", "Edit", "Write", "Glob", "Grep", "TodoWrite", "WebFetch", "WebSearch", "ExitPlanMode"];

/// Niveles de esfuerzo que acepta `claude --effort`.
pub const CLAUDE_EFFORTS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];

/// Valida un nivel de esfuerzo. Vacío o `default`: el de la configuración.
pub fn parse_effort(effort: Option<String>) -> Result<Option<String>, String> {
    match effort.map(|e| e.trim().to_ascii_lowercase()).filter(|e| !e.is_empty() && e != "default") {
        Some(e) if CLAUDE_EFFORTS.contains(&e.as_str()) => Ok(Some(e)),
        Some(e) => Err(format!("esfuerzo desconocido: {e}")),
        None => Ok(None),
    }
}

impl ClaudeOptions {
    pub fn permission_mode_arg(&self) -> &'static str {
        self.permission_mode.arg()
    }

    /// Argumentos de la CLI que dependen del perfil. Siempre se permite pasar a acceso
    /// completo en caliente: sin `--allow-dangerously-skip-permissions` la CLI lo rechaza,
    /// y el modo solo se activa si el usuario lo elige en Rascal.
    pub fn profile_args(&self) -> Vec<String> {
        let mut args = match self.profile {
            ClaudeProfile::Isolated => vec!["--setting-sources".into(), "project,local".into()],
            ClaudeProfile::User => Vec::new(),
        };
        args.push("--allow-dangerously-skip-permissions".into());
        args
    }

    /// `--tools` con el juego reducido, salvo que se pidan todas. `Skill` (3,7k tokens) solo si
    /// hay skills o comandos que usar: los del proyecto, o los del usuario con su perfil.
    pub fn tools_args(&self, cwd: &Path) -> Vec<String> {
        if self.all_tools {
            return Vec::new();
        }
        let mut tools: Vec<&str> = LEAN_TOOLS.to_vec();
        if cfg!(windows) {
            tools.insert(1, "PowerShell");
        }
        let project_skills = [".claude/skills", ".claude/commands"].iter().any(|d| cwd.join(d).is_dir());
        if project_skills || self.profile == ClaudeProfile::User {
            tools.push("Skill");
        }
        vec!["--tools".into(), tools.join(",")]
    }

    /// Descripción breve para el aviso al abrir la sesión.
    pub fn describe(&self) -> String {
        let profile = match self.profile {
            ClaudeProfile::Isolated => "configuración aislada (sin tus plugins, hooks ni skills; sí el CLAUDE.md del proyecto)",
            ClaudeProfile::User => "tu configuración (plugins, hooks y skills incluidos)",
        };
        format!("{profile}; {}", self.permission_mode.describe())
    }
}

/// Modelo que ofrece la CLI (respuesta de `initialize`).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelChoice {
    /// Lo que se pasa a `--model` o a `set_model`.
    pub value: String,
    pub label: String,
    pub description: String,
    /// Id exacto al que apunta (`claude-opus-5-5` para el alias `opus`). Vacío si no se informa.
    pub resolved: String,
    /// Versión anterior o secundaria: la CLI la lista aparte («Más modelos»).
    pub overflow: bool,
    /// Niveles de esfuerzo que admite. Vacío: el modelo no admite esfuerzo.
    pub effort_levels: Vec<String>,
}

/// Modelos de la respuesta de `initialize`. Sin `supportedEffortLevels` pero con
/// `supportsEffort`, se suponen todos los niveles; sin ninguno de los dos, ninguno.
pub fn claude_models(init: &Value) -> Vec<ModelChoice> {
    let text = |m: &Value, k: &str| m.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
    init.get("models")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|m| {
                    let levels = m.get("supportedEffortLevels").and_then(Value::as_array);
                    let effort_levels = match levels {
                        Some(l) => l.iter().filter_map(Value::as_str).filter(|e| CLAUDE_EFFORTS.contains(e)).map(String::from).collect(),
                        None if m.get("supportsEffort").and_then(Value::as_bool) == Some(true) => CLAUDE_EFFORTS.iter().map(|e| e.to_string()).collect(),
                        None => Vec::new(),
                    };
                    Some(ModelChoice {
                        value: m.get("value")?.as_str()?.to_string(),
                        label: text(m, "displayName"),
                        description: text(m, "description"),
                        resolved: text(m, "resolvedModel"),
                        overflow: m.get("overflow").and_then(Value::as_bool).unwrap_or(false),
                        effort_levels,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Catálogo de la cuenta sin abrir sesión: lanza la CLI, pide `initialize` y la cierra. No
/// envía mensajes, así que no gasta uso. Valida la sesión de `claude auth` antes.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeCatalog {
    pub models: Vec<ModelChoice>,
    /// Versión de Claude Code que respondió.
    pub version: Option<String>,
}

pub fn claude_catalog(cwd: &Path, opts: &ClaudeOptions) -> Result<ClaudeCatalog, String> {
    let program = claude::find_claude();
    claude_auth(&program)?;
    let mut spec = ClaudeSpec::new(cwd);
    spec.program = program;
    spec.extra_args = opts.profile_args();
    let session = ClaudeSession::spawn(&spec).map_err(|e| format!("no se pudo iniciar Claude Code: {e}"))?;
    let init = session.initialize();
    let _ = session.shutdown(Duration::from_secs(3));
    let init = init?;
    Ok(ClaudeCatalog { models: claude_models(&init), version: init.get("claude_code_version").and_then(Value::as_str).map(String::from) })
}

/// Uso de una ventana de límite de la suscripción.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LimitWindow {
    /// 0–100.
    pub percent: f64,
    /// Segundos Unix en que se reinicia.
    pub resets_at: Option<i64>,
}

/// Límites de la suscripción: ventana de 5 h y semanal.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    pub five_hour: Option<LimitWindow>,
    pub weekly: Option<LimitWindow>,
}

/// Cifras de un turno.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnStats {
    /// Coste a precio de lista que informa la CLI. Con suscripción no se cobra: es una referencia.
    pub cost_usd: Option<f64>,
    /// Tokens de entrada de la última llamada (incluida la caché): lo que ocupa el contexto.
    pub context_tokens: Option<u64>,
    pub context_window: Option<u64>,
    pub output_tokens: Option<u64>,
    pub duration_ms: Option<u64>,
}

/// Estado de la cuenta de un agente, sin datos personales (ni correo ni organización).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub logged_in: bool,
    /// `claude.ai`, `console`…
    pub method: Option<String>,
    /// `pro`, `max`…
    pub plan: Option<String>,
    /// Comando para iniciar sesión en una terminal.
    pub login_command: String,
}

/// Cómo abrir una sesión.
#[derive(Debug, Clone)]
pub struct OpenSpec {
    pub cwd: PathBuf,
    /// Registro de procesos del intento (ver [`crate::ledger`]).
    pub ledger: Option<PathBuf>,
    /// Conversación a reanudar (`session_ref` del intento).
    pub resume: Option<String>,
    /// Solo para Claude.
    pub claude: ClaudeOptions,
    /// Solo para OpenCode.
    pub opencode: crate::opencode::OpenCodeOptions,
    /// Herramientas de Rascal para el agente (solo Claude; ver [`crate::host`]).
    pub tools: Option<crate::host::Tools>,
}

/// Sesión abierta. `resumed`: `Some(true)` si reanudó la conversación, `Some(false)` si se
/// pidió y no se pudo (empieza sin contexto), `None` si no se pidió.
pub struct Opened {
    pub session: Box<dyn AgentSession>,
    pub resumed: Option<bool>,
}

/// Abre una sesión del agente `kind` en `spec.cwd`. Comprueba la cuenta antes del primer turno.
pub fn open(kind: AgentKind, spec: &OpenSpec) -> Result<Opened, String> {
    match kind {
        AgentKind::Codex => CodexAgent::open(spec),
        AgentKind::Claude => ClaudeAgent::open(spec),
        AgentKind::OpenCode => crate::opencode::OpenCodeAgent::open(spec),
    }
}

fn decisions(list: &[Decision]) -> Vec<String> {
    list.iter().map(|d| d.as_str().to_string()).collect()
}

// --- Codex --------------------------------------------------------------------------------

pub struct CodexAgent {
    server: AppServer,
    thread: String,
    cwd: PathBuf,
    turn: Mutex<Option<String>>,
    pending: Mutex<HashMap<String, ApprovalRequest>>,
}

impl CodexAgent {
    fn open(spec: &OpenSpec) -> Result<Opened, String> {
        let mut s = AppServerSpec::new(&spec.cwd);
        s.ledger = spec.ledger.clone();
        let server = AppServer::spawn(&s).map_err(|e| format!("no se pudo iniciar Codex: {e}"))?;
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
            if let Some(id) = &spec.resume {
                match server.thread_resume(id, &spec.cwd) {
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
            server.thread_start_with(&spec.cwd, false)
        })();
        match ready {
            Ok(thread) => Ok(Opened {
                session: Box::new(CodexAgent { server, thread, cwd: spec.cwd.clone(), turn: Mutex::new(None), pending: Mutex::default() }),
                resumed,
            }),
            Err(e) => {
                let s = server.shutdown(Duration::from_secs(3));
                Err(if s.confirmed { e } else { format!("{e} (no se pudo confirmar el cierre de Codex)") })
            }
        }
    }

    fn translate(&self, msg: codex::Incoming) -> Option<AgentEvent> {
        if let Some(req) = ApprovalRequest::from_incoming(&msg) {
            let request_id = req.id.to_string();
            let prompt = codex_approval(&req, &request_id);
            self.pending.lock().unwrap().insert(request_id, req);
            return Some(AgentEvent::Approval(prompt));
        }
        match msg {
            codex::Incoming::Notification { method, params } => {
                let ev = codex_notification(&method, &params);
                match &ev {
                    Some(AgentEvent::TurnStarted { turn }) => *self.turn.lock().unwrap() = Some(turn.clone()),
                    Some(AgentEvent::TurnEnded { .. }) => {
                        *self.turn.lock().unwrap() = None;
                        self.pending.lock().unwrap().clear();
                    }
                    Some(AgentEvent::ApprovalResolved { request_id }) => {
                        self.pending.lock().unwrap().remove(request_id);
                    }
                    _ => {}
                }
                ev
            }
            codex::Incoming::Request { id, method, .. } => {
                // Solicitudes que Rascal no maneja todavía: se rechazan para no colgar el turno.
                let _ = self.server.respond(&id, serde_json::json!({ "decision": "cancel" }));
                Some(AgentEvent::Notice(format!("Solicitud no soportada: {method}")))
            }
            codex::Incoming::Stderr { .. } => None,
            codex::Incoming::Closed => Some(AgentEvent::Closed),
        }
    }
}

impl AgentSession for CodexAgent {
    fn kind(&self) -> AgentKind {
        AgentKind::Codex
    }

    fn session_ref(&self) -> Option<String> {
        Some(self.thread.clone())
    }

    fn send(&self, text: &str) -> Result<String, String> {
        let turn = self.server.turn_start(&self.thread, &self.cwd, text)?;
        *self.turn.lock().unwrap() = Some(turn.clone());
        Ok(turn)
    }

    fn decide(&self, request_id: &str, decision: Decision) -> Result<(), String> {
        let req = self.pending.lock().unwrap().remove(request_id).ok_or("la solicitud ya no está pendiente")?;
        if !req.offers(decision) {
            self.pending.lock().unwrap().insert(request_id.to_string(), req);
            return Err(format!("Codex no ofrece la decisión {}", decision.as_str()));
        }
        self.server.decide(&req, decision)
    }

    fn cancel(&self) -> CancelOutcome {
        // `turn/interrupt` no detiene los comandos (S1, spike 4): se pide igual para que Codex
        // cierre el turno, y después hay que cerrar el servidor y confirmar.
        if let Some(turn) = self.turn.lock().unwrap().clone() {
            let _ = self.server.request_timeout("turn/interrupt", serde_json::json!({ "threadId": self.thread, "turnId": turn }), Duration::from_secs(3));
        }
        CancelOutcome::Restart
    }

    fn next_event(&self, timeout: Duration) -> Option<AgentEvent> {
        let deadline = Instant::now() + timeout;
        loop {
            let msg = self.server.recv(deadline.saturating_duration_since(Instant::now()))?;
            if let Some(ev) = self.translate(msg) {
                return Some(ev);
            }
            if Instant::now() >= deadline {
                return None;
            }
        }
    }

    fn shutdown(&self, grace: Duration) -> Shutdown {
        self.server.shutdown(grace)
    }
}

fn codex_approval(req: &ApprovalRequest, request_id: &str) -> ApprovalPrompt {
    let command = req.method == codex::COMMAND_APPROVAL;
    let decisions = [Decision::Accept, Decision::Decline, Decision::Cancel].into_iter().filter(|d| req.offers(*d)).collect::<Vec<_>>();
    ApprovalPrompt {
        request_id: request_id.into(),
        kind: if command { "command".into() } else { "fileChange".into() },
        tool: None,
        command: req.command.clone(),
        cwd: req.cwd.clone(),
        reason: req.reason.clone(),
        decisions: self::decisions(&decisions),
        // Con `on-request`, los comandos del sandbox no piden permiso: los que lo piden son
        // los que correrán fuera de él.
        outside_sandbox: command,
    }
}

/// Traduce un `item` de Codex. `None` para los que no se muestran (razonamiento, por ejemplo).
pub fn codex_item(item: &Value) -> Option<AgentItem> {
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
            let shown = item.pointer("/commandActions/0/command").and_then(Value::as_str).map(str::to_string).or_else(|| s("command"));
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
    let mut out = AgentItem::new(id, kind, &status, text);
    out.command = command;
    out.exit_code = item.get("exitCode").and_then(Value::as_i64);
    Some(out)
}

fn codex_notification(method: &str, params: &Value) -> Option<AgentEvent> {
    match method {
        "item/started" | "item/completed" => params.get("item").and_then(codex_item).map(AgentEvent::Item),
        "item/agentMessage/delta" | "item/commandExecution/outputDelta" => Some(AgentEvent::Delta {
            item_id: params.get("itemId").and_then(Value::as_str).unwrap_or_default().to_string(),
            delta: params.get("delta").and_then(Value::as_str).unwrap_or_default().to_string(),
        }),
        "serverRequest/resolved" => Some(AgentEvent::ApprovalResolved { request_id: params.get("requestId").map(Value::to_string).unwrap_or_default() }),
        "turn/started" => params.pointer("/turn/id").and_then(Value::as_str).map(|t| AgentEvent::TurnStarted { turn: t.to_string() }),
        "turn/completed" => {
            let status = params.pointer("/turn/status").and_then(Value::as_str).unwrap_or("");
            let error = params.pointer("/turn/error/message").and_then(Value::as_str).map(str::to_string);
            Some(AgentEvent::TurnEnded { interrupted: status == "interrupted" && error.is_none(), error })
        }
        "account/rateLimits/updated" => {
            let window = |k: &str| {
                let w = params.pointer(&format!("/rateLimits/{k}"))?;
                Some(LimitWindow { percent: w.get("usedPercent")?.as_f64()?, resets_at: w.get("resetsAt").and_then(Value::as_i64) })
            };
            let five_hour = window("primary");
            five_hour.map(|_| AgentEvent::Usage(Limits { five_hour, weekly: window("secondary") }))
        }
        "error" => Some(AgentEvent::Notice(params.pointer("/error/message").and_then(Value::as_str).unwrap_or("error de Codex").to_string())),
        _ => None,
    }
}

// --- Claude -------------------------------------------------------------------------------

/// Herramientas de Claude Code que cambian archivos.
const FILE_TOOLS: &[&str] = &["Write", "Edit", "MultiEdit", "NotebookEdit"];
/// Herramientas que ejecutan comandos.
const SHELL_TOOLS: &[&str] = &["Bash", "PowerShell"];
/// Tiempo para que el Job vuelva a su estado de antes del turno tras `interrupt`.
const INTERRUPT_SETTLE: Duration = Duration::from_secs(3);

/// Cuenta de Claude Code: `Ok(())` si hay sesión iniciada con claude.ai.
/// Estado de la cuenta de Claude Code (`claude auth status`).
pub fn claude_account() -> Result<Account, String> {
    claude_status(&claude::find_claude()).map(|v| account_from_status(&v))
}

fn account_from_status(status: &Value) -> Account {
    let text = |k: &str| status.get(k).and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string);
    Account {
        logged_in: status.get("loggedIn").and_then(Value::as_bool) == Some(true),
        method: text("authMethod"),
        plan: text("subscriptionType"),
        login_command: "claude auth login".into(),
    }
}

pub fn claude_auth(program: &Path) -> Result<(), String> {
    if !account_from_status(&claude_status(program)?).logged_in {
        return Err("Claude Code no tiene sesión iniciada. Ejecuta `claude auth login` en una terminal.".into());
    }
    Ok(())
}

fn claude_status(program: &Path) -> Result<Value, String> {
    let mut cmd = Command::new(program);
    cmd.args(["auth", "status"]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    for var in claude::inherited_vars_to_strip(std::env::vars_os().map(|(k, _)| k)) {
        cmd.env_remove(var);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().map_err(|e| format!("no se encontró Claude Code ({}): {e}", program.display()))?;
    let text = String::from_utf8_lossy(&out.stdout);
    serde_json::from_str(text.trim()).map_err(|_| format!("`claude auth status` respondió algo inesperado: {}", text.trim()))
}

/// Límites de un `rate_limit_event` de Claude.
fn claude_limits(message: &Value) -> Option<Limits> {
    let windows = message.pointer("/rate_limit_info/unifiedWindows")?;
    let window = |k: &str| {
        let w = windows.get(k)?;
        Some(LimitWindow { percent: w.get("utilization")?.as_f64()? * 100.0, resets_at: w.get("resetsAt").and_then(Value::as_i64) })
    };
    let limits = Limits { five_hour: window("five_hour"), weekly: window("seven_day") };
    (limits.five_hour.is_some() || limits.weekly.is_some()).then_some(limits)
}

/// Cifras de un `result` de Claude.
fn claude_stats(message: &Value) -> TurnStats {
    let usage = message.get("usage");
    // La última llamada del turno es la que refleja el contexto actual.
    let last = usage.and_then(|u| u.get("iterations")).and_then(Value::as_array).and_then(|a| a.last()).or(usage);
    let context_tokens = last.map(|u| ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"].iter().filter_map(|k| u.get(*k).and_then(Value::as_u64)).sum::<u64>()).filter(|n| *n > 0);
    let context_window = message.get("modelUsage").and_then(Value::as_object).and_then(|m| m.values().filter_map(|v| v.get("contextWindow").and_then(Value::as_u64)).max());
    TurnStats {
        cost_usd: message.get("total_cost_usd").and_then(Value::as_f64),
        context_tokens,
        context_window,
        output_tokens: usage.and_then(|u| u.get("output_tokens")).and_then(Value::as_u64),
        duration_ms: message.get("duration_ms").and_then(Value::as_u64),
    }
}

pub struct ClaudeAgent {
    session: ClaudeSession,
    session_ref: Mutex<Option<String>>,
    pending: Mutex<HashMap<String, PermissionRequest>>,
    /// Eventos que genera Rascal (el mensaje del usuario, el inicio del turno).
    local: Mutex<VecDeque<AgentEvent>>,
    turns: AtomicU64,
    /// Se pidió `interrupt`: el `result` de error que llegue es la cancelación.
    interrupting: Mutex<bool>,
    /// Elementos de herramientas vistos, para cerrarlos con su `tool_result`.
    tools: Mutex<HashMap<String, AgentItem>>,
    /// Texto que llega a trozos (`--include-partial-messages`), hasta su mensaje completo.
    stream: Mutex<TextStream>,
    /// Procesos del Job al empezar el turno: la CLI y, si ya existe, su shell persistente
    /// (`bash.exe` con su `conhost.exe`), que Claude Code mantiene entre comandos.
    baseline: Mutex<Vec<u32>>,
    /// Modos de la CLI que ofrece `initialize`.
    models: Vec<ModelChoice>,
    /// Modo al que se vuelve al aprobar un plan: el último elegido que no sea Plan.
    after_plan: Mutex<ClaudeMode>,
    /// Herramientas que Rascal sirve a Claude por el canal de control.
    host: Option<crate::host::Tools>,
}

impl ClaudeAgent {
    fn open(spec: &OpenSpec) -> Result<Opened, String> {
        let program = claude::find_claude();
        claude_auth(&program)?;
        // `--mcp-config` en un archivo: el JSON en línea no pasa entero por un `.cmd` (pruebas).
        let mcp_config = match &spec.tools {
            Some(_) => {
                let path = std::env::temp_dir().join("rascal-mcp.json");
                std::fs::write(&path, crate::host::mcp_config()).map_err(|e| format!("no se pudo preparar el MCP de Rascal: {e}"))?;
                Some(path)
            }
            None => None,
        };
        let sdk_servers: &[&str] = if spec.tools.is_some() { &[crate::host::SERVER] } else { &[] };
        let build = |resume: Option<String>| {
            let mut s = ClaudeSpec::new(&spec.cwd);
            s.program = program.clone();
            s.ledger = spec.ledger.clone();
            s.resume = resume;
            // `RASCAL_CLAUDE_MODEL` manda sobre el proyecto: así las pruebas fijan `haiku`.
            s.model = std::env::var("RASCAL_CLAUDE_MODEL").ok().or_else(|| spec.claude.model.clone()).filter(|m| !m.trim().is_empty());
            s.permission_mode = spec.claude.permission_mode_arg().into();
            s.extra_args = spec.claude.profile_args();
            s.extra_args.extend(spec.claude.tools_args(&spec.cwd));
            if let Some(effort) = &spec.claude.effort {
                s.extra_args.extend(["--effort".into(), effort.clone()]);
            }
            if let (Some(tools), Some(config)) = (&spec.tools, &mcp_config) {
                // Las herramientas de Rascal no piden permiso: actúan sobre datos de Rascal y se
                // ven en la conversación. Lo irreversible (aprobar, integrar) no es herramienta.
                s.extra_args.extend(["--mcp-config".into(), config.to_string_lossy().into_owned(), "--allowedTools".into(), crate::host::ALLOW_ALL.into()]);
                if let Some(text) = tools.0.instructions() {
                    s.extra_args.extend(["--append-system-prompt".into(), text]);
                }
            }
            s
        };
        let start = |resume: Option<String>| -> Result<(ClaudeSession, Value), String> {
            let session = ClaudeSession::spawn(&build(resume)).map_err(|e| format!("no se pudo iniciar Claude Code: {e}"))?;
            match session.initialize_with(sdk_servers) {
                Ok(init) => Ok((session, init)),
                Err(e) => {
                    let _ = session.shutdown(Duration::from_secs(3));
                    Err(e)
                }
            }
        };
        let ((session, init), resumed) = match &spec.resume {
            Some(id) => match start(Some(id.clone())) {
                Ok(s) => (s, Some(true)),
                Err(e) => {
                    eprintln!("claude --resume {id}: {e}");
                    (start(None)?, Some(false))
                }
            },
            None => (start(None)?, None),
        };
        let session_ref = if resumed == Some(true) { spec.resume.clone() } else { None };
        Ok(Opened {
            session: Box::new(ClaudeAgent {
                session,
                session_ref: Mutex::new(session_ref),
                pending: Mutex::default(),
                local: Mutex::default(),
                turns: AtomicU64::new(0),
                interrupting: Mutex::new(false),
                tools: Mutex::default(),
                stream: Mutex::default(),
                baseline: Mutex::default(),
                models: claude_models(&init),
                after_plan: Mutex::new(if spec.claude.permission_mode == ClaudeMode::Plan { ClaudeMode::Default } else { spec.claude.permission_mode }),
                host: spec.tools.clone(),
            }),
            resumed,
        })
    }

    fn translate(&self, msg: claude::Incoming) -> Vec<AgentEvent> {
        if let Some(req) = PermissionRequest::from_incoming(&msg) {
            let prompt = claude_approval(&req);
            self.pending.lock().unwrap().insert(req.request_id.clone(), req);
            return vec![AgentEvent::Approval(prompt)];
        }
        if let Some(id) = claude::init_session_id(&msg) {
            *self.session_ref.lock().unwrap() = Some(id.clone());
            return vec![AgentEvent::SessionRef(id)];
        }
        if let Some(result) = TurnResult::from_incoming(&msg) {
            self.pending.lock().unwrap().clear();
            let interrupted = std::mem::take(&mut *self.interrupting.lock().unwrap());
            let mut out: Vec<AgentEvent> = self.stream.lock().unwrap().finish().into_iter().map(AgentEvent::Item).collect();
            // Herramientas que quedaron sin resultado: el turno las cortó.
            for (_, mut item) in self.tools.lock().unwrap().drain() {
                item.status = if interrupted { "stopped".into() } else { "failed".into() };
                out.push(AgentEvent::Item(item));
            }
            let error = if result.is_error && !interrupted { Some(result.result.clone().unwrap_or_else(|| result.subtype.clone())) } else { None };
            if let claude::Incoming::Message { message, .. } = &msg {
                out.push(AgentEvent::Stats(claude_stats(message)));
            }
            out.push(AgentEvent::TurnEnded { error, interrupted });
            if let Some(id) = result.session_id {
                let mut cur = self.session_ref.lock().unwrap();
                if cur.as_deref() != Some(id.as_str()) {
                    *cur = Some(id.clone());
                    out.push(AgentEvent::SessionRef(id));
                }
            }
            return out;
        }
        match msg {
            claude::Incoming::Message { msg_type, message } => match msg_type.as_str() {
                "stream_event" => self.stream.lock().unwrap().event(&message, Instant::now()).into_iter().map(AgentEvent::Item).collect(),
                "assistant" => {
                    let mut items = claude_assistant(&message);
                    self.stream.lock().unwrap().claim(&message, &mut items);
                    let mut tools = self.tools.lock().unwrap();
                    for i in items.iter().filter(|i| i.status == "inProgress") {
                        tools.insert(i.id.clone(), i.clone());
                    }
                    items.into_iter().map(AgentEvent::Item).collect()
                }
                "user" => {
                    let interrupting = *self.interrupting.lock().unwrap();
                    let mut tools = self.tools.lock().unwrap();
                    let mut images = claude_result_images(&message);
                    claude_tool_results(&message)
                        .into_iter()
                        .filter_map(|(id, text, is_error)| {
                            let mut item = tools.remove(&id)?;
                            item.images = images.iter().filter(|(i, _)| *i == id).map(|(_, img)| img.clone()).collect();
                            images.retain(|(i, _)| *i != id);
                            item.status = match (is_error, interrupting) {
                                (false, _) => "completed".into(),
                                (true, true) => "stopped".into(),
                                (true, false) => "failed".into(),
                            };
                            if item.kind != "fileChange" {
                                item.text = text;
                            }
                            Some(AgentEvent::Item(item))
                        })
                        .collect()
                }
                "rate_limit_event" => claude_limits(&message).map(|l| vec![AgentEvent::Usage(l)]).unwrap_or_default(),
                _ => Vec::new(),
            },
            claude::Incoming::ControlRequest { request_id, subtype, request } if subtype == "mcp_message" && self.host.is_some() => {
                let tools = self.host.as_ref().expect("comprobado arriba");
                if request.get("server_name").and_then(Value::as_str) != Some(crate::host::SERVER) {
                    let _ = self.session.respond_error(&request_id, "servidor MCP desconocido");
                    return Vec::new();
                }
                let reply = request.get("message").and_then(|m| crate::host::handle(tools.0.as_ref(), m));
                let _ = self.session.respond_mcp(&request_id, reply);
                Vec::new()
            }
            claude::Incoming::ControlRequest { request_id, subtype, .. } => {
                // Hooks o MCP del SDK: Rascal no los atiende. Se responde para no colgar el turno.
                let _ = self.session.respond_error(&request_id, "Rascal no atiende esta solicitud");
                vec![AgentEvent::Notice(format!("Solicitud no soportada: {subtype}"))]
            }
            claude::Incoming::ControlCancel { request_id } => {
                self.pending.lock().unwrap().remove(&request_id);
                vec![AgentEvent::ApprovalResolved { request_id }]
            }
            claude::Incoming::Stderr { .. } => Vec::new(),
            claude::Incoming::Closed => vec![AgentEvent::Closed],
        }
    }

    /// El Job no tiene procesos que no estuvieran al empezar el turno, y no queda vivo ningún
    /// descendiente fuera de él.
    #[cfg(windows)]
    fn back_to_baseline(&self) -> bool {
        let baseline = self.baseline.lock().unwrap();
        let cli = self.session.pid();
        self.session.job_pids().iter().all(|p| *p == cli || baseline.contains(p)) && self.session.strays().iter().all(|p| !crate::job::same_alive(*p))
    }

    #[cfg(not(windows))]
    fn back_to_baseline(&self) -> bool {
        false
    }
}

impl AgentSession for ClaudeAgent {
    fn kind(&self) -> AgentKind {
        AgentKind::Claude
    }

    fn session_ref(&self) -> Option<String> {
        self.session_ref.lock().unwrap().clone()
    }

    fn send(&self, text: &str) -> Result<String, String> {
        #[cfg(windows)]
        {
            *self.baseline.lock().unwrap() = self.session.job_pids();
        }
        self.session.send_user(text)?;
        let n = self.turns.fetch_add(1, Ordering::Relaxed) + 1;
        let turn = format!("claude-turn-{n}");
        // Claude no repite el mensaje del usuario: lo añade Rascal.
        let mut local = self.local.lock().unwrap();
        local.push_back(AgentEvent::Item(AgentItem::new(format!("user-{n}-{}", crate::attempt::now_ms()), "user", "completed", text)));
        local.push_back(AgentEvent::TurnStarted { turn: turn.clone() });
        Ok(turn)
    }

    fn decide(&self, request_id: &str, decision: Decision) -> Result<(), String> {
        let req = self.pending.lock().unwrap().remove(request_id).ok_or("la solicitud ya no está pendiente")?;
        let r = match decision {
            Decision::Accept => self.session.allow(&req),
            Decision::Decline => self.session.deny(&req, "El usuario rechazó esta acción en Rascal.", false),
            Decision::Cancel => {
                *self.interrupting.lock().unwrap() = true;
                self.session.deny(&req, "El usuario rechazó esta acción y terminó el turno en Rascal.", true)
            }
        };
        // Plan aprobado: la CLI sigue en Plan hasta que se le diga otra cosa.
        if r.is_ok() && decision == Decision::Accept && req.tool_name == "ExitPlanMode" {
            let mode = *self.after_plan.lock().unwrap();
            if self.session.set_permission_mode(mode.arg()).is_ok() {
                self.local.lock().unwrap().push_back(AgentEvent::ModeChanged(mode));
            }
        }
        let status = if decision == Decision::Accept { None } else { Some("declined") };
        if let (Some(status), Some(id)) = (status, req.tool_use_id.as_deref()) {
            if let Some(mut item) = self.tools.lock().unwrap().remove(id) {
                item.status = status.into();
                self.local.lock().unwrap().push_back(AgentEvent::Item(item));
            }
        }
        self.local.lock().unwrap().push_back(AgentEvent::ApprovalResolved { request_id: request_id.into() });
        r
    }

    fn cancel(&self) -> CancelOutcome {
        *self.interrupting.lock().unwrap() = true;
        if self.session.interrupt().is_err() {
            return CancelOutcome::Restart;
        }
        let deadline = Instant::now() + INTERRUPT_SETTLE;
        while Instant::now() < deadline {
            if self.back_to_baseline() {
                return CancelOutcome::Interrupted;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        CancelOutcome::Restart
    }

    fn next_event(&self, timeout: Duration) -> Option<AgentEvent> {
        let deadline = Instant::now() + timeout;
        loop {
            if let Some(ev) = self.local.lock().unwrap().pop_front() {
                return Some(ev);
            }
            let msg = self.session.recv(deadline.saturating_duration_since(Instant::now()).min(Duration::from_millis(100)));
            if let Some(msg) = msg {
                let mut evs = self.translate(msg).into_iter();
                if let Some(first) = evs.next() {
                    self.local.lock().unwrap().extend(evs);
                    return Some(first);
                }
            }
            if Instant::now() >= deadline {
                return None;
            }
        }
    }

    fn shutdown(&self, grace: Duration) -> Shutdown {
        self.session.shutdown(grace)
    }

    fn set_mode(&self, mode: ClaudeMode) -> Result<(), String> {
        self.session.set_permission_mode(mode.arg())?;
        if mode != ClaudeMode::Plan {
            *self.after_plan.lock().unwrap() = mode;
        }
        Ok(())
    }

    fn set_model(&self, model: Option<&str>) -> Result<(), String> {
        self.session.set_model(model.unwrap_or("default"))
    }

    fn set_effort(&self, effort: Option<&str>) -> Result<(), String> {
        self.session.set_effort(effort)
    }

    fn models(&self) -> Vec<ModelChoice> {
        self.models.clone()
    }
}

fn claude_approval(req: &PermissionRequest) -> ApprovalPrompt {
    let shell = SHELL_TOOLS.contains(&req.tool_name.as_str());
    let file = FILE_TOOLS.contains(&req.tool_name.as_str());
    let path = req.input.get("file_path").or_else(|| req.input.get("notebook_path")).and_then(Value::as_str).map(str::to_string);
    ApprovalPrompt {
        request_id: req.request_id.clone(),
        kind: if shell { "command" } else if file { "fileChange" } else { "tool" }.into(),
        tool: Some(req.tool_name.clone()),
        command: if shell { req.command().map(str::to_string) } else { path.or_else(|| tool_summary(&req.tool_name, &req.input)) },
        cwd: req.blocked_path.clone(),
        reason: req.description.clone().or_else(|| req.decision_reason.clone()).or_else(|| req.title.clone()),
        decisions: decisions(&[Decision::Accept, Decision::Decline, Decision::Cancel]),
        // Claude Code no tiene sandbox en Windows nativo (spike 5, hallazgo 4).
        outside_sandbox: shell && cfg!(windows),
    }
}

/// Resumen de una herramienta para mostrarla en una línea.
fn tool_summary(name: &str, input: &Value) -> Option<String> {
    ["file_path", "path", "pattern", "url", "query", "description", "command"]
        .iter()
        .find_map(|k| input.get(*k).and_then(Value::as_str))
        .map(|v| {
            let v: String = v.chars().take(160).collect();
            format!("{name} {v}")
        })
}

/// Resumen legible de una herramienta de Rascal (`mcp__rascal__*`): «Tareas · crear «Login»».
fn rascal_tool_summary(name: &str, input: &Value) -> Option<String> {
    let tool = name.strip_prefix("mcp__rascal__")?;
    let s = |k: &str| input.get(k).and_then(Value::as_str).unwrap_or_default().chars().take(120).collect::<String>();
    let what = match tool {
        "tasks_list" => "ver la lista".to_string(),
        "task_get" => format!("ver {}", s("key")),
        "task_create" => format!("crear «{}»", s("title")),
        "task_update" => format!("editar {}", s("key")),
        "task_set_state" => {
            let state = match s("state").as_str() {
                "blocked" => "bloqueada",
                "done" => "hecha",
                "discarded" => "descartada",
                "pending" => "sin marca",
                other => return Some(format!("Tareas · {} → {other}", s("key"))),
            };
            format!("{} → {state}", s("key"))
        }
        "task_start" => format!("preparar un intento de {}", s("key")),
        other => other.to_string(),
    };
    Some(format!("Tareas · {what}"))
}

/// Elementos de un mensaje `assistant`: texto y llamadas a herramientas.
/// Texto del agente que llega a trozos (`stream_event` con `--include-partial-messages`).
///
/// Cada bloque de texto es un elemento `agent` en curso que crece; para no mandar la vista de
/// la sesión entera por cada token, se emite como mucho cada [`STREAM_EVERY`] y siempre al
/// cerrar el bloque. El mensaje `assistant` completo que llega después reutiliza el id del
/// bloque, así el texto final sustituye al parcial en su sitio.
#[derive(Default)]
pub struct TextStream {
    msg: Option<String>,
    /// Bloques abiertos por índice: id, texto y última emisión.
    open: HashMap<u64, (String, String, Option<Instant>)>,
    /// Bloques cerrados que esperan su mensaje completo: mensaje, id y texto.
    done: VecDeque<(String, String, String)>,
}

pub const STREAM_EVERY: Duration = Duration::from_millis(50);

impl TextStream {
    pub fn event(&mut self, message: &Value, now: Instant) -> Option<AgentItem> {
        let event = message.get("event")?;
        let index = event.get("index").and_then(Value::as_u64);
        match event.get("type").and_then(Value::as_str)? {
            "message_start" => {
                self.msg = event.pointer("/message/id").and_then(Value::as_str).map(str::to_string);
                None
            }
            "content_block_start" if event.pointer("/content_block/type").and_then(Value::as_str) == Some("text") => {
                let msg = self.msg.clone()?;
                let index = index?;
                self.open.insert(index, (format!("{msg}-s{index}"), String::new(), None));
                None
            }
            "content_block_delta" if event.pointer("/delta/type").and_then(Value::as_str) == Some("text_delta") => {
                let (id, text, last) = self.open.get_mut(&index?)?;
                text.push_str(event.pointer("/delta/text").and_then(Value::as_str).unwrap_or_default());
                if text.trim().is_empty() || last.is_some_and(|l| now.duration_since(l) < STREAM_EVERY) {
                    return None;
                }
                *last = Some(now);
                Some(AgentItem::new(id.clone(), "agent", "inProgress", text.clone()))
            }
            "content_block_stop" => {
                let (id, text, _) = self.open.remove(&index?)?;
                if text.trim().is_empty() {
                    return None;
                }
                self.done.push_back((self.msg.clone().unwrap_or_default(), id.clone(), text.clone()));
                Some(AgentItem::new(id, "agent", "inProgress", text))
            }
            _ => None,
        }
    }

    /// El mensaje completo: sus textos toman el id de los bloques que llegaron a trozos.
    ///
    /// La CLI real puede mandar el mensaje completo **antes** del `content_block_stop` de su
    /// bloque, así que se busca primero entre los cerrados y después entre los abiertos (por
    /// índice); el abierto que se reclama se retira, y su `content_block_stop` ya no emite nada.
    /// Si el id del mensaje no casa, vale el texto: el parcial es el principio del completo.
    pub fn claim(&mut self, message: &Value, items: &mut [AgentItem]) {
        let msg = message.pointer("/message/id").and_then(Value::as_str).unwrap_or_default();
        let same = self.msg.as_deref() == Some(msg);
        for item in items.iter_mut().filter(|i| i.kind == "agent") {
            let full = item.text.trim();
            let fits = |text: &str| !text.trim().is_empty() && full.starts_with(text.trim());
            if let Some(pos) = self.done.iter().position(|(m, _, t)| m == msg || fits(t)) {
                item.id = self.done.remove(pos).expect("posición válida").1;
                continue;
            }
            let mut open: Vec<_> = self.open.iter().filter(|(_, (_, t, _))| same || fits(t)).map(|(i, _)| *i).collect();
            open.sort_unstable();
            if let Some(index) = open.first() {
                item.id = self.open.remove(index).expect("índice abierto").0;
            }
        }
    }

    /// Fin del turno: lo que quedó a medias se da por terminado tal cual.
    pub fn finish(&mut self) -> Vec<AgentItem> {
        let open = std::mem::take(&mut self.open).into_values().map(|(id, text, _)| (id, text));
        let done = std::mem::take(&mut self.done).into_iter().map(|(_, id, text)| (id, text));
        open.chain(done).filter(|(_, t)| !t.trim().is_empty()).map(|(id, text)| AgentItem::new(id, "agent", "completed", text)).collect()
    }
}

pub fn claude_assistant(message: &Value) -> Vec<AgentItem> {
    let id = message.pointer("/message/id").and_then(Value::as_str).unwrap_or("assistant");
    let Some(content) = message.pointer("/message/content").and_then(Value::as_array) else { return Vec::new() };
    content
        .iter()
        .enumerate()
        .filter_map(|(i, block)| match block.get("type").and_then(Value::as_str)? {
            "text" => {
                let text = block.get("text").and_then(Value::as_str).unwrap_or_default();
                (!text.trim().is_empty()).then(|| AgentItem::new(format!("{id}-{i}"), "agent", "completed", text))
            }
            "tool_use" => {
                let tool_id = block.get("id").and_then(Value::as_str)?;
                let name = block.get("name").and_then(Value::as_str).unwrap_or("tool");
                let input = block.get("input").cloned().unwrap_or(Value::Null);
                let mut item = if SHELL_TOOLS.contains(&name) {
                    let mut it = AgentItem::new(tool_id, "command", "inProgress", "");
                    it.command = input.get("command").and_then(Value::as_str).map(str::to_string);
                    it
                } else if FILE_TOOLS.contains(&name) {
                    let path = input.get("file_path").or_else(|| input.get("notebook_path")).and_then(Value::as_str).unwrap_or_default();
                    AgentItem::new(tool_id, "fileChange", "inProgress", path)
                } else {
                    let mut it = AgentItem::new(tool_id, "tool", "inProgress", "");
                    it.command = rascal_tool_summary(name, &input).or_else(|| tool_summary(name, &input)).or_else(|| Some(name.to_string()));
                    it
                };
                if item.command.is_none() && item.kind == "command" {
                    item.command = Some(name.to_string());
                }
                item.tool = Some(name.to_string());
                item.path = input.get("file_path").or_else(|| input.get("notebook_path")).and_then(Value::as_str).map(str::to_string);
                item.title = input.get("description").and_then(Value::as_str).filter(|d| !d.trim().is_empty()).map(|d| d.chars().take(160).collect());
                if name == "TodoWrite" {
                    item.todos = input
                        .get("todos")
                        .and_then(Value::as_array)
                        .map(|t| {
                            t.iter()
                                .filter_map(|t| {
                                    Some(AgentTodo {
                                        content: t.get("content")?.as_str()?.to_string(),
                                        status: t.get("status").and_then(Value::as_str).unwrap_or("pending").to_string(),
                                        active_form: t.get("activeForm").and_then(Value::as_str).unwrap_or_default().to_string(),
                                    })
                                })
                                .take(30)
                                .collect()
                        })
                        .unwrap_or_default();
                }
                if let Some((a, d)) = edit_stats(name, &input) {
                    item.added = Some(a);
                    item.removed = Some(d);
                }
                Some(item)
            }
            _ => None,
        })
        .collect()
}

/// Imágenes en base64 del contenido de un `tool_result` (como mucho 4, de 8 MiB cada una).
pub fn claude_result_images(message: &Value) -> Vec<(String, ItemImage)> {
    let Some(content) = message.pointer("/message/content").and_then(Value::as_array) else { return Vec::new() };
    let mut out = Vec::new();
    for b in content.iter().filter(|b| b.get("type").and_then(Value::as_str) == Some("tool_result")) {
        let Some(id) = b.get("tool_use_id").and_then(Value::as_str) else { continue };
        let Some(parts) = b.get("content").and_then(Value::as_array) else { continue };
        for p in parts.iter().filter(|p| p.get("type").and_then(Value::as_str) == Some("image")).take(4) {
            let src = &p["source"];
            let (Some("base64"), Some(media), Some(data)) = (src["type"].as_str(), src["media_type"].as_str(), src["data"].as_str()) else { continue };
            if !media.starts_with("image/") || data.len() > 8 * 1024 * 1024 * 4 / 3 {
                continue;
            }
            out.push((id.to_string(), ItemImage { media_type: media.to_string(), data: data.to_string(), path: None }));
        }
    }
    out
}

/// Resultados de herramientas en un mensaje `user`: `(tool_use_id, texto, es_error)`.
pub fn claude_tool_results(message: &Value) -> Vec<(String, String, bool)> {
    let Some(content) = message.pointer("/message/content").and_then(Value::as_array) else { return Vec::new() };
    content
        .iter()
        .filter(|b| b.get("type").and_then(Value::as_str) == Some("tool_result"))
        .filter_map(|b| {
            let id = b.get("tool_use_id").and_then(Value::as_str)?.to_string();
            let text = match b.get("content") {
                Some(Value::String(s)) => s.clone(),
                Some(Value::Array(parts)) => parts.iter().filter_map(|p| p.get("text").and_then(Value::as_str)).collect::<Vec<_>>().join("\n"),
                _ => String::new(),
            };
            let text = if text.len() > 64 * 1024 {
                let mut cut = text.len() - 64 * 1024;
                while !text.is_char_boundary(cut) {
                    cut += 1;
                }
                text[cut..].to_string()
            } else {
                text
            };
            Some((id, text, b.get("is_error").and_then(Value::as_bool).unwrap_or(false)))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn partial_text_grows_in_place_and_the_full_message_replaces_it() {
        let mut st = TextStream::default();
        let t0 = Instant::now();
        let ev = |e: Value| json!({ "type": "stream_event", "event": e });
        assert!(st.event(&ev(json!({ "type": "message_start", "message": { "id": "msg_9" } })), t0).is_none());
        // Un bloque de pensamiento no cuenta; el de texto es el índice 1.
        assert!(st.event(&ev(json!({ "type": "content_block_start", "index": 0, "content_block": { "type": "thinking" } })), t0).is_none());
        assert!(st.event(&ev(json!({ "type": "content_block_start", "index": 1, "content_block": { "type": "text", "text": "" } })), t0).is_none());
        let a = st.event(&ev(json!({ "type": "content_block_delta", "index": 1, "delta": { "type": "text_delta", "text": "Hola" } })), t0).unwrap();
        assert_eq!((a.id.as_str(), a.status.as_str(), a.text.as_str()), ("msg_9-s1", "inProgress", "Hola"));
        // Dentro de la ventana no se emite; al cerrar el bloque sí, con todo el texto.
        assert!(st.event(&ev(json!({ "type": "content_block_delta", "index": 1, "delta": { "type": "text_delta", "text": ", mundo" } })), t0 + Duration::from_millis(10)).is_none());
        let b = st.event(&ev(json!({ "type": "content_block_stop", "index": 1 })), t0 + Duration::from_millis(20)).unwrap();
        assert_eq!(b.text, "Hola, mundo");
        // El mensaje completo reutiliza el id: sustituye al parcial en su sitio.
        let full = json!({ "message": { "id": "msg_9", "content": [{ "type": "text", "text": "Hola, mundo" }] } });
        let mut items = claude_assistant(&full);
        st.claim(&full, &mut items);
        assert_eq!((items[0].id.as_str(), items[0].status.as_str()), ("msg_9-s1", "completed"));
        assert!(st.finish().is_empty());
        // Un turno cortado a medias deja el texto terminado tal cual.
        st.event(&ev(json!({ "type": "message_start", "message": { "id": "msg_10" } })), t0);
        st.event(&ev(json!({ "type": "content_block_start", "index": 0, "content_block": { "type": "text" } })), t0);
        st.event(&ev(json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": "Empie" } })), t0);
        let left = st.finish();
        assert_eq!((left.len(), left[0].status.as_str(), left[0].text.as_str()), (1, "completed", "Empie"));
        // Como la CLI real: el mensaje completo llega antes del cierre del bloque. Se queda con el
        // id del parcial y el cierre posterior no emite otro elemento (no hay duplicado).
        st.event(&ev(json!({ "type": "message_start", "message": { "id": "msg_11" } })), t0);
        st.event(&ev(json!({ "type": "content_block_start", "index": 2, "content_block": { "type": "text" } })), t0);
        st.event(&ev(json!({ "type": "content_block_delta", "index": 2, "delta": { "type": "text_delta", "text": "Paso lint" } })), t0);
        let full = json!({ "message": { "id": "msg_11", "content": [{ "type": "text", "text": "Paso lint y tests:" }] } });
        let mut items = claude_assistant(&full);
        st.claim(&full, &mut items);
        assert_eq!(items[0].id, "msg_11-s2");
        assert!(st.event(&ev(json!({ "type": "content_block_stop", "index": 2 })), t0).is_none());
        assert!(st.finish().is_empty());
    }

    #[test]
    fn claude_assistant_maps_text_shell_file_and_other_tools() {
        let msg = json!({ "message": { "id": "msg_1", "content": [
            { "type": "thinking", "thinking": "…" },
            { "type": "text", "text": "Voy a mirar." },
            { "type": "tool_use", "id": "t1", "name": "Bash", "input": { "command": "node touch.cjs" } },
            { "type": "tool_use", "id": "t2", "name": "Write", "input": { "file_path": "hello.txt", "content": "x" } },
            { "type": "tool_use", "id": "t3", "name": "Read", "input": { "file_path": "a.txt" } },
        ] } });
        let items = claude_assistant(&msg);
        assert_eq!(items.len(), 4);
        assert_eq!((items[0].kind.as_str(), items[0].text.as_str()), ("agent", "Voy a mirar."));
        assert_eq!((items[1].kind.as_str(), items[1].command.as_deref()), ("command", Some("node touch.cjs")));
        assert_eq!((items[2].kind.as_str(), items[2].text.as_str()), ("fileChange", "hello.txt"));
        assert_eq!((items[3].kind.as_str(), items[3].command.as_deref()), ("tool", Some("Read a.txt")));
        assert!(items[1..].iter().all(|i| i.status == "inProgress"));
        let rascal = json!({ "message": { "id": "m2", "content": [
            { "type": "tool_use", "id": "r1", "name": "mcp__rascal__task_set_state", "input": { "key": "RAS-3", "state": "blocked", "note": "x" } },
            { "type": "tool_use", "id": "r2", "name": "mcp__rascal__task_create", "input": { "title": "Login", "acceptance": "y" } },
        ] } });
        let items = claude_assistant(&rascal);
        assert_eq!(items[0].command.as_deref(), Some("Tareas · RAS-3 → bloqueada"));
        assert_eq!(items[1].command.as_deref(), Some("Tareas · crear «Login»"));
    }

    #[test]
    fn claude_items_carry_tool_path_stats_and_images() {
        let msg = json!({ "message": { "id": "m", "content": [
            { "type": "tool_use", "id": "e1", "name": "Edit", "input": { "file_path": "a.rs", "old_string": "x\ny", "new_string": "x\ny\nz" } },
            { "type": "tool_use", "id": "w1", "name": "Write", "input": { "file_path": "b.txt", "content": "uno\ndos\n" } },
            { "type": "tool_use", "id": "r1", "name": "Read", "input": { "file_path": "shot.png" } },
        ] } });
        let items = claude_assistant(&msg);
        assert_eq!((items[0].tool.as_deref(), items[0].path.as_deref(), items[0].added, items[0].removed), (Some("Edit"), Some("a.rs"), Some(3), Some(2)));
        assert_eq!((items[1].added, items[1].removed), (Some(2), Some(0)));
        assert_eq!((items[2].tool.as_deref(), items[2].path.as_deref(), items[2].added), (Some("Read"), Some("shot.png"), None));
        let res = json!({ "message": { "content": [
            { "type": "tool_result", "tool_use_id": "r1", "content": [
                { "type": "image", "source": { "type": "base64", "media_type": "image/png", "data": "iVBORw0KGgo=" } },
                { "type": "image", "source": { "type": "url", "url": "http://x" } },
            ] },
            { "type": "tool_result", "tool_use_id": "e1", "content": "ok" },
        ] } });
        let todo = json!({ "message": { "id": "m3", "content": [
            { "type": "tool_use", "id": "t9", "name": "TodoWrite", "input": { "todos": [
                { "content": "Leer el código", "status": "completed", "activeForm": "Leyendo el código" },
                { "content": "Cambiarlo", "status": "in_progress", "activeForm": "Cambiándolo" },
            ] } },
            { "type": "tool_use", "id": "b9", "name": "Bash", "input": { "command": "pnpm test", "description": "Ejecuta las pruebas" } },
        ] } });
        let t = claude_assistant(&todo);
        assert_eq!(t[0].todos.len(), 2);
        assert_eq!((t[0].todos[1].status.as_str(), t[0].todos[1].active_form.as_str()), ("in_progress", "Cambiándolo"));
        assert_eq!(t[1].title.as_deref(), Some("Ejecuta las pruebas"));
        let imgs = claude_result_images(&res);
        assert_eq!(imgs.len(), 1);
        assert_eq!((imgs[0].0.as_str(), imgs[0].1.media_type.as_str(), imgs[0].1.data.as_str()), ("r1", "image/png", "iVBORw0KGgo="));
    }

    #[test]
    fn claude_tool_results_read_string_and_parts() {
        let msg = json!({ "message": { "content": [
            { "type": "tool_result", "tool_use_id": "t1", "content": "(Bash completed with no output)", "is_error": false },
            { "type": "tool_result", "tool_use_id": "t2", "content": [{ "type": "text", "text": "denegado" }], "is_error": true },
        ] } });
        assert_eq!(
            claude_tool_results(&msg),
            vec![("t1".into(), "(Bash completed with no output)".into(), false), ("t2".into(), "denegado".into(), true)]
        );
    }

    #[test]
    fn claude_approval_marks_shell_outside_sandbox_on_windows() {
        let req = PermissionRequest {
            request_id: "r1".into(),
            tool_name: "Bash".into(),
            input: json!({ "command": "node touch-outside.cjs" }),
            tool_use_id: Some("t1".into()),
            blocked_path: None,
            decision_reason: Some("This command requires approval".into()),
            title: None,
            description: Some("Run touch-outside.cjs".into()),
        };
        let p = claude_approval(&req);
        assert_eq!(p.kind, "command");
        assert_eq!(p.command.as_deref(), Some("node touch-outside.cjs"));
        assert_eq!(p.reason.as_deref(), Some("Run touch-outside.cjs"));
        assert_eq!(p.decisions, ["accept", "decline", "cancel"]);
        assert_eq!(p.outside_sandbox, cfg!(windows));

        let write = PermissionRequest { tool_name: "Write".into(), input: json!({ "file_path": "hello.txt" }), ..req };
        let p = claude_approval(&write);
        assert_eq!((p.kind.as_str(), p.command.as_deref(), p.outside_sandbox), ("fileChange", Some("hello.txt"), false));
    }

    #[test]
    fn codex_notifications_translate() {
        let ev = codex_notification("turn/completed", &json!({ "turn": { "status": "interrupted" } }));
        assert_eq!(ev, Some(AgentEvent::TurnEnded { error: None, interrupted: true }));
        let ev = codex_notification("turn/completed", &json!({ "turn": { "status": "failed", "error": { "message": "modelo" } } }));
        assert_eq!(ev, Some(AgentEvent::TurnEnded { error: Some("modelo".into()), interrupted: false }));
        let ev = codex_notification("item/completed", &json!({ "item": { "id": "i1", "type": "commandExecution", "command": "pwsh -c ls", "commandActions": [{ "command": "ls" }], "aggregatedOutput": "a", "exitCode": 0, "status": "completed" } }));
        let Some(AgentEvent::Item(item)) = ev else { panic!() };
        assert_eq!((item.command.as_deref(), item.exit_code), (Some("ls"), Some(0)));
        assert_eq!(
            codex_notification("account/rateLimits/updated", &json!({ "rateLimits": { "primary": { "usedPercent": 12.5 } } })),
            Some(AgentEvent::Usage(Limits { five_hour: Some(LimitWindow { percent: 12.5, resets_at: None }), weekly: None }))
        );
        assert_eq!(codex_notification("item/reasoning/delta", &json!({})), None);
    }

    #[test]
    fn agent_kind_round_trips() {
        for k in [AgentKind::Codex, AgentKind::Claude] {
            assert_eq!(AgentKind::parse(k.as_str()).unwrap(), k);
        }
        assert!(AgentKind::parse("gemini").is_err());
    }

    #[test]
    fn claude_limits_stats_and_account_from_real_shapes() {
        let ev = json!({ "type": "rate_limit_event", "rate_limit_info": { "status": "allowed", "rateLimitType": "five_hour",
            "unifiedWindows": { "five_hour": { "utilization": 0.37, "resetsAt": 1797558600, "status": "allowed" },
                                "seven_day": { "utilization": 0.28, "resetsAt": 1797850800, "status": "allowed" } } } });
        let l = claude_limits(&ev).unwrap();
        assert!((l.five_hour.unwrap().percent - 37.0).abs() < 1e-9);
        assert_eq!(l.weekly.unwrap().resets_at, Some(1797850800));
        assert_eq!(claude_limits(&json!({ "rate_limit_info": {} })), None);

        let result = json!({ "type": "result", "total_cost_usd": 0.0016, "duration_ms": 1418,
            "usage": { "input_tokens": 2, "cache_read_input_tokens": 14256, "cache_creation_input_tokens": 7088, "output_tokens": 97,
                "iterations": [
                    { "input_tokens": 1, "cache_read_input_tokens": 100, "cache_creation_input_tokens": 0, "output_tokens": 5 },
                    { "input_tokens": 2, "cache_read_input_tokens": 14256, "cache_creation_input_tokens": 7088, "output_tokens": 92 } ] },
            "modelUsage": { "claude-haiku-5-5": { "contextWindow": 1000000 } } });
        let s = claude_stats(&result);
        assert_eq!(s.context_tokens, Some(21346));
        assert_eq!(s.context_window, Some(1_000_000));
        assert_eq!(s.output_tokens, Some(97));
        assert_eq!(s.cost_usd, Some(0.0016));
        assert_eq!(claude_stats(&json!({ "type": "result" })), TurnStats::default());

        let a = account_from_status(&json!({ "loggedIn": true, "authMethod": "claude.ai", "subscriptionType": "pro", "email": "x@y" }));
        assert!(a.logged_in);
        assert_eq!(a.plan.as_deref(), Some("pro"));
        assert!(!serde_json::to_string(&a).unwrap().contains("x@y"));
        assert!(!account_from_status(&json!({ "loggedIn": false })).logged_in);
    }

    #[test]
    fn claude_effort_is_validated() {
        assert_eq!(parse_effort(None), Ok(None));
        assert_eq!(parse_effort(Some("default".into())), Ok(None));
        assert_eq!(parse_effort(Some(" High ".into())), Ok(Some("high".into())));
        assert!(parse_effort(Some("turbo".into())).is_err());
        let opts: ClaudeOptions = serde_json::from_value(json!({ "effort": "xhigh" })).unwrap();
        assert_eq!(opts.effort.as_deref(), Some("xhigh"));
    }

    #[test]
    fn claude_options_default_to_isolated_and_reach_the_command_line() {
        let opts: ClaudeOptions = serde_json::from_value(json!({})).unwrap();
        assert_eq!(opts, ClaudeOptions::default());
        assert_eq!(opts.profile, ClaudeProfile::Isolated);

        let args = |o: ClaudeOptions| {
            let mut s = ClaudeSpec::new(".");
            s.permission_mode = o.permission_mode_arg().into();
            s.extra_args = o.profile_args();
            s.command().get_args().map(|a| a.to_string_lossy().into_owned()).collect::<Vec<_>>().join(" ")
        };
        let line = args(opts);
        assert!(line.contains("--permission-mode default"), "{line}");
        assert!(line.contains("--setting-sources project,local"), "{line}");

        // Juego reducido por defecto; Skill solo con skills del proyecto; todas si se piden.
        let dir = std::env::temp_dir().join(format!("rascal-tools-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let lean = ClaudeOptions::default().tools_args(&dir);
        assert_eq!(lean[0], "--tools");
        assert!(lean[1].contains("Bash,") && lean[1].contains("ExitPlanMode") && !lean[1].contains("Skill") && !lean[1].contains("Agent"));
        std::fs::create_dir_all(dir.join(".claude/skills")).unwrap();
        assert!(ClaudeOptions::default().tools_args(&dir)[1].ends_with(",Skill"));
        assert!(ClaudeOptions { all_tools: true, ..Default::default() }.tools_args(&dir).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
        let user: ClaudeOptions = serde_json::from_value(json!({ "profile": "user", "permissionMode": "acceptEdits" })).unwrap();
        let line = args(user.clone());
        assert!(line.contains("--permission-mode acceptEdits"), "{line}");
        assert!(!line.contains("--setting-sources"), "{line}");
        assert!(line.contains("--allow-dangerously-skip-permissions"), "{line}");
        assert_eq!(serde_json::to_value(user).unwrap(), json!({ "profile": "user", "permissionMode": "acceptEdits" }));

        let full: ClaudeOptions = serde_json::from_value(json!({ "permissionMode": "bypassPermissions", "model": "sonnet" })).unwrap();
        assert_eq!(full.permission_mode, ClaudeMode::BypassPermissions);
        assert_eq!(full.model.as_deref(), Some("sonnet"));
        assert!(args(full).contains("--permission-mode bypassPermissions"));
    }

    #[test]
    fn claude_modes_parse_and_models_come_from_initialize() {
        for m in ["default", "acceptEdits", "plan", "auto", "bypassPermissions"] {
            assert_eq!(ClaudeMode::parse(m).unwrap().arg(), m);
        }
        assert!(ClaudeMode::parse("dontAsk").is_err());
        let init = json!({ "models": [
            { "value": "default", "displayName": "Default (recommended)", "description": "Opus 5.5 · Best for everyday, complex tasks" },
            { "value": "sonnet", "displayName": "Sonnet 5.5", "description": "Efficient for routine tasks" },
            { "displayName": "sin valor" }
        ] });
        let models = claude_models(&init);
        assert_eq!(models.len(), 2);
        assert_eq!((models[1].value.as_str(), models[1].label.as_str()), ("sonnet", "Sonnet 5.5"));
        assert!(claude_models(&json!({ "commands": [] })).is_empty());
    }

    #[test]
    fn claude_models_carry_id_overflow_and_effort_levels() {
        let init = json!({ "models": [
            { "value": "opus", "displayName": "Opus 5.5", "resolvedModel": "claude-opus-5-5", "supportsEffort": true, "supportedEffortLevels": ["low", "high", "turbo"] },
            { "value": "claude-opus-4-6", "displayName": "Opus 4.6", "overflow": true, "supportsEffort": true },
            { "value": "claude-haiku-4-5", "displayName": "Haiku 4.5", "overflow": true }
        ] });
        let m = claude_models(&init);
        assert_eq!(m[0].resolved, "claude-opus-5-5");
        assert!(!m[0].overflow);
        // Los niveles desconocidos se descartan.
        assert_eq!(m[0].effort_levels, ["low", "high"]);
        // `supportsEffort` sin lista: todos los niveles.
        assert!(m[1].overflow);
        assert_eq!(m[1].effort_levels.len(), CLAUDE_EFFORTS.len());
        // Sin `supportsEffort`: no admite esfuerzo.
        assert!(m[2].effort_levels.is_empty());
    }
}
