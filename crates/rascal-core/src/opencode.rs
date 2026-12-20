//! OpenCode como agente de un intento, por el Agent Client Protocol (`opencode acp`).
//!
//! ACP es JSON-RPC 2.0 por stdio, un mensaje por línea: el mismo transporte que el App Server
//! de Codex, así que se reutiliza [`AppServer`] (proceso contenido en su Job, lector y
//! respuestas). `opencode acp` lanza su propio `opencode serve --stdio` como hijo, de modo que
//! los comandos del agente cuelgan de él y quedan en el Job (comprobado con la 2.0.1).
//!
//! Protocolo usado (OpenCode 2.0.1): `initialize`, `session/new` o `session/resume` (no
//! repite el historial), `session/set_config_option` (`model`, `effort`, `mode`),
//! `session/prompt` (responde al terminar el turno), la notificación `session/cancel`, las
//! notificaciones `session/update` y la solicitud `session/request_permission`.
//!
//! Los permisos los fija Rascal con `OPENCODE_CONFIG_CONTENT`, que manda sobre la
//! configuración del usuario: sin él, OpenCode edita y ejecuta sin preguntar.

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::adapter::{AgentEvent, AgentItem, AgentKind, AgentSession, AgentTodo, ApprovalPrompt, CancelOutcome, ClaudeMode, Opened, OpenSpec, TurnStats};
use crate::codex::{AppServer, Decision, Incoming};
use crate::contained::Shutdown;

/// Tiempo para `initialize` y abrir la sesión: arranca el servidor de OpenCode y sus plugins.
const OPEN_TIMEOUT: Duration = Duration::from_secs(60);
const RPC_TIMEOUT: Duration = Duration::from_secs(20);
/// Un turno no tiene límite práctico: el agente puede trabajar mucho rato.
const TURN_TIMEOUT: Duration = Duration::from_secs(12 * 3600);
/// Tiempo para que el Job vuelva a su estado de antes del turno tras `session/cancel`.
const CANCEL_SETTLE: Duration = Duration::from_secs(3);

/// OpenCode pide permiso para todo lo que no sea leer el worktree, y Rascal responde según el
/// modo del intento ([`auto_allows`]): así el modo cambia en caliente, sin reabrir la sesión.
pub const PERMISSIONS: &str = r#"{"permission":{"edit":"ask","bash":"ask","webfetch":"ask","external_directory":"ask"}}"#;

/// Modo de permisos por defecto en OpenCode: edita el worktree sin preguntar.
pub const DEFAULT_MODE: ClaudeMode = ClaudeMode::AcceptEdits;

/// Modos que ofrece OpenCode. «Automático» es de Claude Code: aquí no existe.
pub fn mode_supported(mode: ClaudeMode) -> bool {
    mode != ClaudeMode::Auto
}

/// Si el modo responde solo a un permiso que pide OpenCode. `kind` es el de la herramienta
/// (`edit`, `execute`, `fetch`, `read`…) y `path`, el archivo que toca, si lo dice.
/// - Manual y Plan: siempre preguntan.
/// - Editar sin preguntar: ediciones dentro del worktree, sí; lo demás pregunta.
/// - Acceso completo: todo, sin preguntar.
pub fn auto_allows(mode: ClaudeMode, kind: &str, path: Option<&str>, cwd: &Path) -> bool {
    match mode {
        ClaudeMode::BypassPermissions => true,
        ClaudeMode::AcceptEdits => kind == "edit" && path.is_some_and(|p| inside(cwd, p)),
        _ => false,
    }
}

/// `path` (absoluta o relativa al worktree) queda dentro de `cwd`, sin `..` que salga.
fn inside(cwd: &Path, path: &str) -> bool {
    let p = Path::new(path);
    let full = if p.is_absolute() { p.to_path_buf() } else { cwd.join(p) };
    let mut parts: Vec<String> = Vec::new();
    for c in full.components() {
        match c {
            std::path::Component::ParentDir => {
                parts.pop();
            }
            std::path::Component::CurDir => {}
            other => parts.push(other.as_os_str().to_string_lossy().to_lowercase().replace('\\', "/")),
        }
    }
    let base: Vec<String> = cwd.components().filter(|c| !matches!(c, std::path::Component::CurDir)).map(|c| c.as_os_str().to_string_lossy().to_lowercase().replace('\\', "/")).collect();
    parts.len() > base.len() && parts[..base.len()] == base[..]
}

/// Opciones de OpenCode por proyecto (`opencode` en `projects.json`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct OpenCodeOptions {
    /// `proveedor/modelo` (`deepseek/deepseek-v4-pro`). `None`: el de la configuración de OpenCode.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// `low`, `high`, `max`. `None`: el de la configuración.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    /// Modo de permisos. `None`: [`DEFAULT_MODE`].
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mode: Option<ClaudeMode>,
}

impl OpenCodeOptions {
    pub fn mode(&self) -> ClaudeMode {
        self.mode.filter(|m| mode_supported(*m)).unwrap_or(DEFAULT_MODE)
    }
}

/// Niveles de esfuerzo que ofrece OpenCode (además de `default`).
pub const OPENCODE_EFFORTS: [&str; 3] = ["low", "high", "max"];

/// Ruta de OpenCode: `RASCAL_OPENCODE`, el binario del instalador (`~/.opencode/bin`) u
/// `opencode` del PATH.
pub fn find_opencode() -> PathBuf {
    if let Some(p) = std::env::var_os("RASCAL_OPENCODE") {
        return PathBuf::from(p);
    }
    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        let exe = if cfg!(windows) { "opencode.exe" } else { "opencode" };
        let native = Path::new(&home).join(".opencode").join("bin").join(exe);
        if native.is_file() {
            return native;
        }
    }
    PathBuf::from("opencode")
}

/// Modelos configurados en OpenCode (`opencode models`): `proveedor/modelo`, sin abrir sesión
/// ni gastar tokens.
pub fn opencode_models() -> Result<Vec<String>, String> {
    let program = find_opencode();
    let mut cmd = Command::new(&program);
    cmd.arg("models").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().map_err(|e| format!("no se encontró OpenCode ({}): {e}", program.display()))?;
    if !out.status.success() {
        return Err(format!("opencode models falló: {}", String::from_utf8_lossy(&out.stderr).trim()));
    }
    Ok(parse_models(&String::from_utf8_lossy(&out.stdout)))
}

/// Líneas `proveedor/modelo` de la salida de `opencode models`.
pub fn parse_models(text: &str) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    text.lines()
        .map(|l| crate::process::strip_ansi(l.trim()))
        .filter(|l| !l.is_empty() && !l.contains(char::is_whitespace) && l.contains('/'))
        .filter(|l| seen.insert(l.clone()))
        .collect()
}

/// Solicitud de permiso pendiente.
struct Pending {
    id: Value,
    /// `optionId` por tipo (`allow_once`, `reject_once`…).
    options: HashMap<String, String>,
    tool_call: Option<String>,
}

/// Lo que se sabe del turno en curso.
#[derive(Default)]
struct Turn {
    n: u64,
    /// Mensajes del agente: id → texto acumulado, en orden de llegada.
    messages: Vec<(String, String)>,
    /// Herramientas vistas, para fusionar `tool_call_update`.
    tools: HashMap<String, AgentItem>,
    used: Option<u64>,
    size: Option<u64>,
    cost: Option<f64>,
    started: Option<Instant>,
}

pub struct OpenCodeAgent {
    server: Arc<AppServer>,
    session: String,
    /// Eventos de Rascal (mensaje del usuario, decisiones) por delante de los del agente.
    local: Mutex<VecDeque<AgentEvent>>,
    /// Respuesta de `session/prompt`: llega en otro hilo y cierra el turno.
    ended: Arc<Mutex<Option<Result<Value, String>>>>,
    turn: Mutex<Turn>,
    turns: AtomicU64,
    pending: Mutex<HashMap<String, Pending>>,
    cancelling: Mutex<bool>,
    baseline: Mutex<Vec<u32>>,
    /// Modo de permisos: decide qué permisos responde Rascal sin preguntar.
    mode: Mutex<ClaudeMode>,
    /// Worktree del intento: «Editar sin preguntar» solo vale dentro.
    cwd: PathBuf,
}

impl OpenCodeAgent {
    pub fn open(spec: &OpenSpec) -> Result<Opened, String> {
        let program = find_opencode();
        let mut cmd = Command::new(&program);
        cmd.arg("acp").current_dir(&spec.cwd).env("OPENCODE_CONFIG_CONTENT", PERMISSIONS);
        let server = AppServer::from_command_with_ledger(cmd, spec.ledger.clone()).map_err(|e| format!("no se pudo iniciar OpenCode ({}): {e}", program.display()))?;
        let server = Arc::new(server);
        let mut resumed = None;
        let ready = (|| -> Result<String, String> {
            server.request_timeout(
                "initialize",
                json!({
                    "protocolVersion": 1,
                    "clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false }, "terminal": false },
                    "clientInfo": { "name": "rascal", "title": "Rascal", "version": env!("CARGO_PKG_VERSION") },
                }),
                OPEN_TIMEOUT,
            )?;
            let cwd = spec.cwd.to_string_lossy();
            if let Some(id) = &spec.resume {
                match server.request_timeout("session/resume", json!({ "sessionId": id, "cwd": cwd, "mcpServers": [] }), OPEN_TIMEOUT) {
                    Ok(_) => {
                        resumed = Some(true);
                        return Ok(id.clone());
                    }
                    Err(e) => {
                        resumed = Some(false);
                        eprintln!("opencode session/resume {id}: {e}");
                    }
                }
            }
            let r = server.request_timeout("session/new", json!({ "cwd": cwd, "mcpServers": [] }), OPEN_TIMEOUT)?;
            r.get("sessionId").and_then(Value::as_str).map(str::to_string).ok_or_else(|| format!("session/new sin sessionId: {r}"))
        })();
        let session = match ready {
            Ok(s) => s,
            Err(e) => {
                let s = server.shutdown(Duration::from_secs(3));
                return Err(if s.confirmed { e } else { format!("{e} (no se pudo confirmar el cierre de OpenCode)") });
            }
        };
        let agent = OpenCodeAgent {
            server,
            session,
            local: Mutex::default(),
            ended: Arc::default(),
            turn: Mutex::default(),
            turns: AtomicU64::new(0),
            pending: Mutex::default(),
            cancelling: Mutex::new(false),
            baseline: Mutex::default(),
            mode: Mutex::new(DEFAULT_MODE),
            cwd: spec.cwd.clone(),
        };
        let mode = spec.opencode.mode();
        if let Err(e) = agent.set_mode(mode) {
            agent.local.lock().unwrap().push_back(AgentEvent::Notice(format!("OpenCode no aceptó el modo Plan: {e}.")));
        }
        // El modelo y el esfuerzo del proyecto; uno que OpenCode no acepta se avisa y la sesión sigue.
        if let Some(model) = &spec.opencode.model {
            if let Err(e) = agent.set_option("model", model) {
                agent.local.lock().unwrap().push_back(AgentEvent::Notice(format!("OpenCode no aceptó el modelo {model}: {e}. Sigue con el de su configuración.")));
            }
        }
        if let Some(effort) = &spec.opencode.effort {
            if let Err(e) = agent.set_option("effort", effort) {
                agent.local.lock().unwrap().push_back(AgentEvent::Notice(format!("OpenCode no aceptó el esfuerzo {effort}: {e}.")));
            }
        }
        Ok(Opened { session: Box::new(agent), resumed })
    }

    fn set_option(&self, id: &str, value: &str) -> Result<(), String> {
        self.server.request_timeout("session/set_config_option", json!({ "sessionId": self.session, "configId": id, "value": value }), RPC_TIMEOUT).map(|_| ())
    }

    fn translate(&self, msg: Incoming) -> Vec<AgentEvent> {
        match msg {
            Incoming::Notification { method, params } if method == "session/update" => match params.get("update") {
                Some(u) => self.update(u),
                None => Vec::new(),
            },
            Incoming::Notification { .. } => Vec::new(),
            Incoming::Request { id, method, params } if method == "session/request_permission" => {
                let request_id = id.to_string();
                let call = params.get("toolCall");
                let kind = call.and_then(|c| c.get("kind")).and_then(Value::as_str).unwrap_or_default();
                let path = call.and_then(|c| c.pointer("/rawInput/path").or_else(|| c.pointer("/rawInput/filePath"))).and_then(Value::as_str);
                if auto_allows(*self.mode.lock().unwrap(), kind, path, &self.cwd) {
                    let allow = params.get("options").and_then(Value::as_array).and_then(|o| o.iter().find(|o| o.get("kind").and_then(Value::as_str) == Some("allow_once"))).and_then(|o| o.get("optionId")).cloned();
                    if let Some(option) = allow {
                        let _ = self.server.respond(&id, json!({ "outcome": { "outcome": "selected", "optionId": option } }));
                        return Vec::new();
                    }
                }
                let (prompt, pending) = permission(&request_id, id, &params);
                self.pending.lock().unwrap().insert(request_id, pending);
                vec![AgentEvent::Approval(prompt)]
            }
            Incoming::Request { id, method, .. } => {
                // Sin capacidades de cliente (fs, terminal) no debería llegar nada más.
                let _ = self.server.respond_error(&id, -32601, &format!("Rascal no implementa {method}"));
                vec![AgentEvent::Notice(format!("Solicitud de OpenCode no soportada: {method}"))]
            }
            Incoming::Stderr { .. } => Vec::new(),
            Incoming::Closed => vec![AgentEvent::Closed],
        }
    }

    fn update(&self, u: &Value) -> Vec<AgentEvent> {
        let mut turn = self.turn.lock().unwrap();
        let n = turn.n;
        let s = |k: &str| u.get(k).and_then(Value::as_str);
        match s("sessionUpdate").unwrap_or_default() {
            "agent_message_chunk" => {
                let Some(text) = u.pointer("/content/text").and_then(Value::as_str) else { return Vec::new() };
                let id = s("messageId").map(|m| format!("oc-{m}")).unwrap_or_else(|| format!("oc-msg-{n}"));
                match turn.messages.iter_mut().find(|(m, _)| *m == id) {
                    Some((_, acc)) => {
                        acc.push_str(text);
                        vec![AgentEvent::Delta { item_id: id, delta: text.to_string() }]
                    }
                    None => {
                        turn.messages.push((id.clone(), text.to_string()));
                        vec![AgentEvent::Item(AgentItem::new(id, "agent", "inProgress", text))]
                    }
                }
            }
            "tool_call" | "tool_call_update" => {
                let Some(call) = s("toolCallId") else { return Vec::new() };
                let item = turn.tools.entry(call.to_string()).or_insert_with(|| AgentItem::new(format!("oc-{call}"), "tool", "inProgress", ""));
                merge_tool(item, u);
                vec![AgentEvent::Item(item.clone())]
            }
            "plan" => {
                let todos: Vec<AgentTodo> = u
                    .get("entries")
                    .and_then(Value::as_array)
                    .map(|e| {
                        e.iter()
                            .map(|t| AgentTodo {
                                content: t.get("content").and_then(Value::as_str).unwrap_or_default().to_string(),
                                status: t.get("status").and_then(Value::as_str).unwrap_or("pending").to_string(),
                                active_form: String::new(),
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                let mut item = AgentItem::new(format!("oc-plan-{n}"), "tool", "completed", "");
                item.tool = Some("TodoWrite".into());
                item.todos = todos;
                vec![AgentEvent::Item(item)]
            }
            "usage_update" => {
                turn.used = u.get("used").and_then(Value::as_u64);
                turn.size = u.get("size").and_then(Value::as_u64);
                turn.cost = u.pointer("/cost/amount").and_then(Value::as_f64);
                Vec::new()
            }
            _ => Vec::new(),
        }
    }

    /// Cierra el turno con la respuesta de `session/prompt`: mensajes completos, cifras y fin.
    fn finish(&self, result: Result<Value, String>) -> Vec<AgentEvent> {
        let mut turn = self.turn.lock().unwrap();
        let mut out: Vec<AgentEvent> = turn.messages.drain(..).map(|(id, text)| AgentEvent::Item(AgentItem::new(id, "agent", "completed", text))).collect();
        // Herramientas que quedaron a medias (turno cortado): se cierran como fallidas.
        for item in turn.tools.values_mut().filter(|i| i.status == "inProgress") {
            item.status = "failed".into();
            out.push(AgentEvent::Item(item.clone()));
        }
        turn.tools.clear();
        self.pending.lock().unwrap().clear();
        let cancelled = std::mem::take(&mut *self.cancelling.lock().unwrap());
        let (error, interrupted) = match &result {
            Ok(r) => match r.get("stopReason").and_then(Value::as_str) {
                Some("cancelled") => (None, true),
                Some("refusal") => (Some("el modelo se negó a responder".to_string()), false),
                _ => (None, false),
            },
            Err(e) if cancelled => (None, !e.is_empty()),
            Err(e) => (Some(e.clone()), false),
        };
        let output = result.as_ref().ok().and_then(|r| r.pointer("/usage/outputTokens")).and_then(Value::as_u64);
        out.push(AgentEvent::Stats(TurnStats {
            cost_usd: turn.cost,
            context_tokens: turn.used,
            context_window: turn.size,
            output_tokens: output,
            duration_ms: turn.started.map(|t| t.elapsed().as_millis() as u64),
        }));
        out.push(AgentEvent::TurnEnded { error, interrupted });
        out
    }

    #[cfg(windows)]
    fn back_to_baseline(&self) -> bool {
        let baseline = self.baseline.lock().unwrap();
        let own = self.server.pid();
        // `opencode acp` y su `serve --stdio` estaban antes del turno: lo nuevo son comandos.
        self.server.job_pids().iter().all(|p| *p == own || baseline.contains(p)) && self.server.strays().iter().all(|p| !crate::job::same_alive(*p))
    }

    #[cfg(not(windows))]
    fn back_to_baseline(&self) -> bool {
        false
    }
}

impl AgentSession for OpenCodeAgent {
    fn kind(&self) -> AgentKind {
        AgentKind::OpenCode
    }

    fn session_ref(&self) -> Option<String> {
        Some(self.session.clone())
    }

    fn send(&self, text: &str) -> Result<String, String> {
        if self.ended.lock().unwrap().is_some() {
            return Err("el turno anterior aún no se ha cerrado".into());
        }
        #[cfg(windows)]
        {
            *self.baseline.lock().unwrap() = self.server.job_pids();
        }
        let n = self.turns.fetch_add(1, Ordering::Relaxed) + 1;
        *self.turn.lock().unwrap() = Turn { n, started: Some(Instant::now()), ..Turn::default() };
        let turn = format!("opencode-turn-{n}");
        {
            let mut local = self.local.lock().unwrap();
            local.push_back(AgentEvent::Item(AgentItem::new(format!("user-{n}-{}", crate::attempt::now_ms()), "user", "completed", text)));
            local.push_back(AgentEvent::TurnStarted { turn: turn.clone() });
        }
        // `session/prompt` responde al terminar el turno: se espera en otro hilo.
        let server = self.server.clone();
        let ended = self.ended.clone();
        let params = json!({ "sessionId": self.session, "prompt": [{ "type": "text", "text": text }] });
        std::thread::spawn(move || {
            let r = server.request_timeout("session/prompt", params, TURN_TIMEOUT);
            *ended.lock().unwrap() = Some(r);
        });
        Ok(turn)
    }

    fn decide(&self, request_id: &str, decision: Decision) -> Result<(), String> {
        let req = self.pending.lock().unwrap().remove(request_id).ok_or("la solicitud ya no está pendiente")?;
        let kind = if decision == Decision::Accept { "allow_once" } else { "reject_once" };
        let option = req.options.get(kind).ok_or_else(|| format!("OpenCode no ofreció «{kind}»"))?;
        self.server.respond(&req.id, json!({ "outcome": { "outcome": "selected", "optionId": option } }))?;
        if decision == Decision::Cancel {
            *self.cancelling.lock().unwrap() = true;
            self.server.notify("session/cancel", Some(json!({ "sessionId": self.session })))?;
        }
        let mut local = self.local.lock().unwrap();
        if decision != Decision::Accept {
            if let Some(item) = req.tool_call.and_then(|c| self.turn.lock().unwrap().tools.remove(&c)) {
                local.push_back(AgentEvent::Item(AgentItem { status: "declined".into(), ..item }));
            }
        }
        local.push_back(AgentEvent::ApprovalResolved { request_id: request_id.into() });
        Ok(())
    }

    fn cancel(&self) -> CancelOutcome {
        *self.cancelling.lock().unwrap() = true;
        // Una solicitud de permiso abierta se rechaza: si no, el turno no termina.
        for (_, p) in self.pending.lock().unwrap().drain() {
            if let Some(option) = p.options.get("reject_once") {
                let _ = self.server.respond(&p.id, json!({ "outcome": { "outcome": "selected", "optionId": option } }));
            } else {
                let _ = self.server.respond(&p.id, json!({ "outcome": { "outcome": "cancelled" } }));
            }
        }
        if self.server.notify("session/cancel", Some(json!({ "sessionId": self.session }))).is_err() {
            return CancelOutcome::Restart;
        }
        let deadline = Instant::now() + CANCEL_SETTLE;
        while Instant::now() < deadline {
            if self.ended.lock().unwrap().is_some() && self.back_to_baseline() {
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
            // Lo que el agente mandó antes de responder a `session/prompt` va primero: el lector
            // lo encola antes de entregar la respuesta.
            let wait = if self.ended.lock().unwrap().is_some() { Duration::ZERO } else { deadline.saturating_duration_since(Instant::now()).min(Duration::from_millis(100)) };
            match self.server.recv(wait) {
                Some(msg) => {
                    // A la cola, detrás de lo que `send` haya puesto mientras se esperaba: el
                    // mensaje del usuario va antes que lo que el agente hace con él.
                    let evs = self.translate(msg);
                    self.local.lock().unwrap().extend(evs);
                    continue;
                }
                None => {
                    if let Some(result) = self.ended.lock().unwrap().take() {
                        self.local.lock().unwrap().extend(self.finish(result));
                        continue;
                    }
                }
            }
            if Instant::now() >= deadline {
                return None;
            }
        }
    }

    fn shutdown(&self, grace: Duration) -> Shutdown {
        self.server.shutdown(grace)
    }

    fn set_mode(&self, mode: ClaudeMode) -> Result<(), String> {
        if !mode_supported(mode) {
            return Err("OpenCode no tiene modo Automático".into());
        }
        let was = std::mem::replace(&mut *self.mode.lock().unwrap(), mode);
        // Plan es un agente de OpenCode (solo lee y propone); el resto trabaja con «build».
        if mode == ClaudeMode::Plan {
            self.set_option("mode", "plan")
        } else if was == ClaudeMode::Plan {
            self.set_option("mode", "build")
        } else {
            Ok(())
        }
    }

    fn set_model(&self, model: Option<&str>) -> Result<(), String> {
        match model {
            Some(m) => self.set_option("model", m),
            // OpenCode no tiene «el de la configuración» una vez abierta: se queda el actual.
            None => Ok(()),
        }
    }

    fn set_effort(&self, effort: Option<&str>) -> Result<(), String> {
        self.set_option("effort", effort.unwrap_or("default"))
    }
}

/// Traduce `session/request_permission`.
fn permission(request_id: &str, id: Value, params: &Value) -> (ApprovalPrompt, Pending) {
    let call = params.get("toolCall").cloned().unwrap_or(Value::Null);
    let s = |k: &str| call.get(k).and_then(Value::as_str).map(str::to_string);
    let options: HashMap<String, String> = params
        .get("options")
        .and_then(Value::as_array)
        .map(|o| o.iter().filter_map(|o| Some((o.get("kind")?.as_str()?.to_string(), o.get("optionId")?.as_str()?.to_string()))).collect())
        .unwrap_or_default();
    let kind = s("kind").unwrap_or_default();
    let raw = call.get("rawInput").cloned().unwrap_or(Value::Null);
    let raw_s = |k: &str| raw.get(k).and_then(Value::as_str).map(str::to_string);
    let (approval_kind, command) = match kind.as_str() {
        "execute" => ("command", raw_s("command").or_else(|| s("title"))),
        "edit" => ("fileChange", raw_s("path").or_else(|| raw_s("filePath")).or_else(|| s("title"))),
        _ => ("tool", s("title")),
    };
    let mut decisions = Vec::new();
    if options.contains_key("allow_once") {
        decisions.push(Decision::Accept.as_str().to_string());
    }
    if options.contains_key("reject_once") {
        decisions.extend([Decision::Decline.as_str().to_string(), Decision::Cancel.as_str().to_string()]);
    }
    let prompt = ApprovalPrompt {
        request_id: request_id.into(),
        kind: approval_kind.into(),
        tool: s("title").filter(|_| approval_kind == "tool"),
        command,
        cwd: raw_s("cwd"),
        reason: None,
        decisions,
        // OpenCode no tiene sandbox: lo aprobado corre con los permisos del usuario.
        outside_sandbox: approval_kind == "command",
    };
    (prompt, Pending { id, options, tool_call: s("toolCallId") })
}

/// Fusiona un `tool_call` o `tool_call_update` en el elemento de la herramienta.
fn merge_tool(item: &mut AgentItem, u: &Value) {
    let s = |k: &str| u.get(k).and_then(Value::as_str).map(str::to_string);
    let raw = u.get("rawInput").filter(|r| r.as_object().is_some_and(|o| !o.is_empty()));
    let raw_s = |k: &str| raw.and_then(|r| r.get(k)).and_then(Value::as_str).map(str::to_string);
    if let Some(status) = s("status") {
        item.status = match status.as_str() {
            "completed" => "completed",
            "failed" => "failed",
            _ => "inProgress",
        }
        .into();
    }
    match s("kind").as_deref() {
        Some("execute") => {
            item.kind = "command".into();
            item.tool = Some("Bash".into());
        }
        Some("edit") => {
            item.kind = "fileChange".into();
            item.tool = Some("Edit".into());
        }
        Some("read") => item.tool = Some("Read".into()),
        Some("search") => item.tool = Some("Grep".into()),
        Some("fetch") => item.tool = Some("WebFetch".into()),
        Some(_) | None => {
            if item.tool.is_none() {
                item.tool = s("title");
            }
        }
    }
    let path = raw_s("path").or_else(|| raw_s("filePath")).or_else(|| u.pointer("/locations/0/path").and_then(Value::as_str).filter(|_| item.kind != "command").map(str::to_string));
    if let Some(p) = path {
        item.path = Some(p.clone());
        if item.kind == "fileChange" {
            item.text = p;
        }
    }
    if item.kind == "command" {
        if let Some(c) = raw_s("command") {
            item.command = Some(c);
        }
        if let Some(d) = raw_s("description") {
            item.title = Some(d);
        }
    } else if let Some(t) = s("title").filter(|t| !t.contains(['\\', '/'])) {
        item.title = Some(t);
    }
    if item.kind == "fileChange" {
        if let Some(content) = raw_s("content") {
            item.added = Some(content.lines().count() as u32);
            item.removed = Some(0);
        } else if let (Some(new), Some(old)) = (raw_s("newString"), raw_s("oldString")) {
            item.added = Some(new.lines().count() as u32);
            item.removed = Some(old.lines().count() as u32);
        }
    }
    // Salida: el texto de los bloques `content` (sin la línea de código de salida).
    if let Some(blocks) = u.get("content").and_then(Value::as_array) {
        let text: Vec<&str> = blocks.iter().filter_map(|b| b.pointer("/content/text").and_then(Value::as_str)).filter(|t| !t.starts_with("Command exited with code")).collect();
        if !text.is_empty() && item.kind != "fileChange" {
            item.text = text.join("");
        }
    }
    if let Some(exit) = u.pointer("/rawOutput/metadata/exit").and_then(Value::as_i64) {
        item.exit_code = Some(exit);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_models_list() {
        let out = "deepseek/deepseek-v4-pro\nopencode/deepseek-v4.1-flash-free\n\nINFO algo\nopenrouter/qwen/qwen3-coder\ndeepseek/deepseek-v4-pro\n";
        assert_eq!(parse_models(out), ["deepseek/deepseek-v4-pro", "opencode/deepseek-v4.1-flash-free", "openrouter/qwen/qwen3-coder"]);
    }

    #[test]
    fn merges_tool_calls_like_opencode_sends_them() {
        let mut item = AgentItem::new("oc-1", "tool", "inProgress", "");
        merge_tool(&mut item, &json!({ "sessionUpdate": "tool_call", "toolCallId": "1", "title": "shell", "kind": "execute", "status": "pending", "rawInput": {} }));
        merge_tool(&mut item, &json!({ "sessionUpdate": "tool_call_update", "toolCallId": "1", "status": "in_progress", "kind": "execute", "title": "git status --short", "rawInput": { "command": "git status --short", "cwd": "C:\\w" } }));
        merge_tool(
            &mut item,
            &json!({ "sessionUpdate": "tool_call_update", "toolCallId": "1", "status": "completed", "content": [{ "type": "content", "content": { "type": "text", "text": "?? hola.txt\n" } }, { "type": "content", "content": { "type": "text", "text": "Command exited with code 0." } }], "rawOutput": { "metadata": { "exit": 0 } } }),
        );
        assert_eq!((item.kind.as_str(), item.status.as_str(), item.command.as_deref(), item.text.as_str(), item.exit_code), ("command", "completed", Some("git status --short"), "?? hola.txt\n", Some(0)));

        let mut edit = AgentItem::new("oc-2", "tool", "inProgress", "");
        merge_tool(&mut edit, &json!({ "toolCallId": "2", "title": "write", "kind": "edit", "status": "in_progress", "rawInput": { "path": "C:\\w\\hola.txt", "content": "hola\nadiós" } }));
        merge_tool(&mut edit, &json!({ "toolCallId": "2", "status": "completed", "content": [{ "type": "content", "content": { "type": "text", "text": "Created file successfully" } }] }));
        assert_eq!((edit.kind.as_str(), edit.text.as_str(), edit.added, edit.status.as_str()), ("fileChange", "C:\\w\\hola.txt", Some(2), "completed"));
    }

    #[test]
    fn mode_decides_which_permissions_rascal_answers() {
        let w = Path::new("C:\\w\\intento-1");
        let inside_file = Some("C:\\w\\intento-1\\src\\a.rs");
        // Manual y Plan: todo pregunta.
        for m in [ClaudeMode::Default, ClaudeMode::Plan] {
            assert!(!auto_allows(m, "edit", inside_file, w));
            assert!(!auto_allows(m, "execute", None, w));
        }
        // Editar sin preguntar: solo ediciones dentro del worktree.
        let m = ClaudeMode::AcceptEdits;
        assert!(auto_allows(m, "edit", inside_file, w));
        assert!(auto_allows(m, "edit", Some("src/b.rs"), w));
        assert!(!auto_allows(m, "edit", Some("..\\otro\\x.rs"), w));
        assert!(!auto_allows(m, "edit", Some("C:\\w\\intento-10\\x.rs"), w));
        assert!(!auto_allows(m, "edit", Some("C:\\w\\intento-1"), w));
        assert!(!auto_allows(m, "edit", None, w));
        assert!(!auto_allows(m, "execute", None, w));
        assert!(!auto_allows(m, "fetch", None, w));
        assert!(!auto_allows(m, "read", Some("C:\\Windows\\win.ini"), w));
        // Acceso completo: nada pregunta.
        assert!(auto_allows(ClaudeMode::BypassPermissions, "read", Some("C:\\Windows\\win.ini"), w));
        // Automático no existe en OpenCode: lo guardado se trata como el modo por defecto.
        assert_eq!(OpenCodeOptions { mode: Some(ClaudeMode::Auto), ..Default::default() }.mode(), DEFAULT_MODE);
        assert_eq!(OpenCodeOptions::default().mode(), ClaudeMode::AcceptEdits);
    }

    #[test]
    fn permission_offers_only_what_opencode_sends() {
        let params = json!({
            "toolCall": { "toolCallId": "c1", "title": "git status", "kind": "execute", "rawInput": { "command": "git status", "cwd": "C:\\w" } },
            "options": [{ "optionId": "once", "kind": "allow_once" }, { "optionId": "always", "kind": "allow_always" }, { "optionId": "reject", "kind": "reject_once" }],
        });
        let (p, pending) = permission("7", json!(7), &params);
        assert_eq!((p.kind.as_str(), p.command.as_deref(), p.decisions.clone()), ("command", Some("git status"), vec!["accept".to_string(), "decline".into(), "cancel".into()]));
        assert_eq!(pending.options.get("allow_once").map(String::as_str), Some("once"));
        assert_eq!(pending.tool_call.as_deref(), Some("c1"));
    }
}
