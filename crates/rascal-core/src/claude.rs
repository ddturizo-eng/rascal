//! Cliente de Claude Code en modo `-p` con stream-json en ambos sentidos.
//!
//! Un proceso `claude` por sesión, contenido como el App Server de Codex (ver
//! [`crate::contained`]). Por stdin van mensajes `user` y `control_request`; por stdout llegan
//! los mensajes de la conversación (`system`, `assistant`, `user`, `result`…) y el protocolo
//! de control: `control_response` a lo que pidió Rascal y `control_request` de la CLI.
//!
//! Los permisos se resuelven en Rascal: con `--permission-prompt-tool stdio` la CLI pide cada
//! uso de herramienta que necesite permiso como `control_request` con `subtype: can_use_tool`,
//! y espera `allow` o `deny`. Es el mismo canal que usa el Agent SDK oficial.
//!
//! Cancelar: `interrupt` corta el turno, pero no hay garantía de que los comandos que lanzó la
//! CLI terminen. Como con Codex, liberar el worktree exige `shutdown` confirmado.
//!
//! El proceso se lanza sin ninguna variable `CLAUDE*` ni `ANTHROPIC*`: una clave de API haría
//! que facture por API en lugar de usar la suscripción, y si Rascal corre dentro de otra sesión
//! de Claude Code, las variables de esa sesión (`ANTHROPIC_BASE_URL`, tokens de mensajería…)
//! se heredarían.

use std::collections::HashMap;
use std::ffi::OsString;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};

use crate::contained::{Contained, Shutdown};

/// Tiempo por defecto para una respuesta de control. La primera (`initialize`) espera a los
/// hooks de inicio de sesión, que pueden tardar.
pub const CONTROL_TIMEOUT: Duration = Duration::from_secs(60);

/// Qué sesión de Claude lanzar.
#[derive(Debug, Clone)]
pub struct ClaudeSpec {
    pub program: PathBuf,
    /// Carpeta de trabajo (el worktree del intento).
    pub cwd: PathBuf,
    /// Modelo (`haiku`, `sonnet`, `opus` o un id completo). `None` usa el de la configuración.
    pub model: Option<String>,
    /// `default` pide permiso por cada acción sensible. Ver `claude --help`.
    pub permission_mode: String,
    /// Reanuda una conversación guardada por su id de sesión.
    pub resume: Option<String>,
    /// Argumentos adicionales, tal cual.
    pub extra_args: Vec<String>,
    /// Archivo donde se registran los procesos fuera del Job (ver [`crate::ledger`]).
    pub ledger: Option<PathBuf>,
}

impl ClaudeSpec {
    pub fn new(cwd: impl Into<PathBuf>) -> Self {
        ClaudeSpec {
            program: find_claude(),
            cwd: cwd.into(),
            model: None,
            permission_mode: "default".into(),
            resume: None,
            extra_args: Vec::new(),
            ledger: None,
        }
    }

    /// Línea de comandos completa, sin las variables de la sesión que lo lanzó.
    pub fn command(&self) -> Command {
        let mut cmd = Command::new(&self.program);
        cmd.args(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"]);
        // Texto a trozos (`stream_event`): la respuesta se ve crecer en lugar de llegar de golpe.
        cmd.arg("--include-partial-messages");
        // Carpeta, entorno y estado de git van al primer mensaje y no al prompt de sistema: el
        // prefijo es el mismo en todos los worktrees y conversaciones, y se lee de caché.
        cmd.arg("--exclude-dynamic-system-prompt-sections");
        cmd.args(["--permission-prompt-tool", "stdio", "--permission-mode", &self.permission_mode]);
        // Sin servidores MCP: ni los del usuario ni los de plugins (ver hallazgo 7 del spike 4).
        cmd.arg("--strict-mcp-config");
        if let Some(model) = &self.model {
            cmd.args(["--model", model]);
        }
        if let Some(id) = &self.resume {
            cmd.args(["--resume", id]);
        }
        cmd.args(&self.extra_args);
        cmd.current_dir(&self.cwd);
        for var in inherited_vars_to_strip(std::env::vars_os().map(|(k, _)| k)) {
            cmd.env_remove(var);
        }
        cmd
    }
}

/// Variables del entorno que no deben llegar a la CLI: todas las `CLAUDE*` y `ANTHROPIC*`.
pub fn inherited_vars_to_strip(names: impl IntoIterator<Item = OsString>) -> Vec<OsString> {
    names
        .into_iter()
        .filter(|k| {
            let k = k.to_string_lossy().to_ascii_uppercase();
            k.starts_with("CLAUDE") || k.starts_with("ANTHROPIC")
        })
        .collect()
}

/// Ruta de la CLI: `RASCAL_CLAUDE`, el `claude.exe` nativo del instalador o `claude` del PATH.
/// El SDK oficial rechaza el envoltorio `.cmd` de npm; aquí también se prefiere el nativo.
pub fn find_claude() -> PathBuf {
    if let Some(p) = std::env::var_os("RASCAL_CLAUDE") {
        return PathBuf::from(p);
    }
    #[cfg(windows)]
    if let Some(home) = std::env::var_os("USERPROFILE") {
        let native = Path::new(&home).join(r".local\bin\claude.exe");
        if native.is_file() {
            return native;
        }
    }
    PathBuf::from("claude")
}

/// Última llamada al modelo de una conversación guardada por la CLI.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LastCall {
    /// Tokens de entrada de esa llamada (incluida la caché): lo que ocupa el contexto.
    pub context_tokens: u64,
    /// Cuándo fue, en milisegundos Unix.
    pub at_ms: u64,
}

/// Lee la última llamada de la conversación `session_id` en `~/.claude/projects/*/<id>.jsonl`
/// (`RASCAL_CLAUDE_PROJECTS` cambia la carpeta; la usan las pruebas). Sirve para saber, antes
/// de reanudar, cuánto contexto arrastra y si su caché ya caducó.
pub fn transcript_last_call(session_id: &str) -> Option<LastCall> {
    if session_id.is_empty() || !session_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return None;
    }
    let projects = match std::env::var_os("RASCAL_CLAUDE_PROJECTS") {
        Some(dir) => PathBuf::from(dir),
        None => Path::new(&std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?).join(".claude").join("projects"),
    };
    let name = format!("{session_id}.jsonl");
    let path = std::fs::read_dir(projects)
        .ok()?
        .filter_map(Result::ok)
        .map(|d| d.path().join(&name))
        .find(|p| p.is_file())?;
    last_call_in(&std::fs::read(path).ok()?)
}

/// Última línea `assistant` con `usage` de un transcript (las líneas de la CLI, en orden).
pub fn last_call_in(bytes: &[u8]) -> Option<LastCall> {
    String::from_utf8_lossy(bytes).lines().rev().find_map(|line| {
        if !line.contains("\"usage\"") {
            return None;
        }
        let v: Value = serde_json::from_str(line).ok()?;
        if v.get("type")?.as_str()? != "assistant" {
            return None;
        }
        let u = v.get("message")?.get("usage")?;
        let context_tokens: u64 = ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"].iter().filter_map(|k| u.get(*k).and_then(Value::as_u64)).sum();
        let at_ms = parse_iso_ms(v.get("timestamp")?.as_str()?)?;
        (context_tokens > 0).then_some(LastCall { context_tokens, at_ms })
    })
}

/// `2026-12-20T14:19:30.123Z` a milisegundos Unix. Solo UTC (`Z`), como escribe la CLI.
fn parse_iso_ms(s: &str) -> Option<u64> {
    let b = s.as_bytes();
    if b.len() < 20 || b[4] != b'-' || b[10] != b'T' || !s.ends_with('Z') {
        return None;
    }
    let n = |r: std::ops::Range<usize>| s.get(r)?.parse::<i64>().ok();
    let (y, m, d) = (n(0..4)?, n(5..7)?, n(8..10)?);
    let (hh, mm, ss) = (n(11..13)?, n(14..16)?, n(17..19)?);
    let frac = s[19..s.len() - 1].strip_prefix('.').unwrap_or("");
    let ms = format!("{:0<3}", frac.get(..3.min(frac.len())).unwrap_or("")).parse::<i64>().ok()?;
    // Días desde 1970-01-01 (algoritmo de Howard Hinnant).
    let y2 = if m <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    u64::try_from(((days * 24 + hh) * 60 + mm) * 60_000 + ss * 1000 + ms).ok()
}

/// Lo que llega de la CLI, en orden.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Incoming {
    /// Mensaje de la conversación: `system`, `assistant`, `user`, `result`, `stream_event`…
    Message { msg_type: String, message: Value },
    /// Solicitud de la CLI que espera `control_response` (permisos, hooks, MCP del SDK).
    ControlRequest { request_id: String, subtype: String, request: Value },
    /// La CLI retiró una solicitud pendiente: no hay que responderla.
    ControlCancel { request_id: String },
    Stderr { line: String },
    /// stdout se cerró: la CLI terminó.
    Closed,
}

/// Solicitud de permiso para usar una herramienta.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionRequest {
    pub request_id: String,
    pub tool_name: String,
    pub input: Value,
    pub tool_use_id: Option<String>,
    /// Ruta fuera de las carpetas permitidas que provocó la pregunta, si la hay.
    pub blocked_path: Option<String>,
    pub decision_reason: Option<String>,
    pub title: Option<String>,
    pub description: Option<String>,
}

pub const CAN_USE_TOOL: &str = "can_use_tool";

impl PermissionRequest {
    pub fn from_incoming(msg: &Incoming) -> Option<Self> {
        let Incoming::ControlRequest { request_id, subtype, request } = msg else { return None };
        if subtype != CAN_USE_TOOL {
            return None;
        }
        let s = |k: &str| request.get(k).and_then(Value::as_str).map(str::to_string);
        Some(PermissionRequest {
            request_id: request_id.clone(),
            tool_name: s("tool_name")?,
            input: request.get("input").cloned().unwrap_or(Value::Null),
            tool_use_id: s("tool_use_id"),
            blocked_path: s("blocked_path"),
            decision_reason: s("decision_reason"),
            title: s("title"),
            description: s("description"),
        })
    }

    /// Comando de shell si la herramienta es `Bash` o `PowerShell`.
    pub fn command(&self) -> Option<&str> {
        self.input.get("command").and_then(Value::as_str)
    }
}

/// Resumen de un mensaje `result` (fin de turno).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnResult {
    /// `success`, `error_during_execution`, `error_max_turns`…
    pub subtype: String,
    pub is_error: bool,
    pub result: Option<String>,
    pub session_id: Option<String>,
    pub total_cost_usd: Option<f64>,
    pub duration_ms: Option<u64>,
    /// Herramientas que se denegaron durante el turno.
    pub permission_denials: usize,
}

impl TurnResult {
    pub fn from_incoming(msg: &Incoming) -> Option<Self> {
        let Incoming::Message { msg_type, message } = msg else { return None };
        if msg_type != "result" {
            return None;
        }
        Some(TurnResult {
            subtype: message.get("subtype").and_then(Value::as_str).unwrap_or_default().to_string(),
            is_error: message.get("is_error").and_then(Value::as_bool).unwrap_or(false),
            result: message.get("result").and_then(Value::as_str).map(str::to_string),
            session_id: message.get("session_id").and_then(Value::as_str).map(str::to_string),
            total_cost_usd: message.get("total_cost_usd").and_then(Value::as_f64),
            duration_ms: message.get("duration_ms").and_then(Value::as_u64),
            permission_denials: message.get("permission_denials").and_then(Value::as_array).map_or(0, Vec::len),
        })
    }
}

/// Id de sesión que anuncia `system/init`, para reanudar con `--resume`.
pub fn init_session_id(msg: &Incoming) -> Option<String> {
    let Incoming::Message { msg_type, message } = msg else { return None };
    if msg_type != "system" || message.get("subtype").and_then(Value::as_str) != Some("init") {
        return None;
    }
    message.get("session_id").and_then(Value::as_str).map(str::to_string)
}

type Pending = Arc<Mutex<HashMap<String, mpsc::Sender<Result<Value, String>>>>>;

pub struct ClaudeSession {
    proc: Contained,
    pending: Pending,
    next_id: AtomicU64,
    events: Mutex<mpsc::Receiver<Incoming>>,
}

impl ClaudeSession {
    pub fn spawn(spec: &ClaudeSpec) -> Result<Self, String> {
        if !spec.cwd.is_dir() {
            return Err(format!("la carpeta no existe: {}", spec.cwd.display()));
        }
        Self::from_command(spec.command(), spec.ledger.clone())
    }

    /// Lanza cualquier comando que hable el protocolo (los tests usan una CLI falsa).
    pub fn from_command(cmd: Command, ledger: Option<PathBuf>) -> Result<Self, String> {
        let (proc, stdout, stderr) = Contained::spawn(cmd, ledger)?;
        let (tx, rx) = mpsc::channel();
        let pending: Pending = Arc::default();
        {
            let tx = tx.clone();
            let pending = pending.clone();
            thread::spawn(move || {
                let mut reader = BufReader::new(stdout);
                let mut buf = Vec::new();
                loop {
                    buf.clear();
                    match reader.read_until(b'\n', &mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(_) => {}
                    }
                    // La CLI puede escribir líneas que no son JSON; el SDK también las ignora.
                    let Ok(msg) = serde_json::from_slice::<Value>(&buf) else { continue };
                    route(msg, &tx, &pending);
                }
                for (_, waiter) in pending.lock().unwrap().drain() {
                    let _ = waiter.send(Err("la CLI de Claude cerró la conexión".into()));
                }
                let _ = tx.send(Incoming::Closed);
            });
        }
        thread::spawn(move || {
            for line in BufReader::new(stderr).lines() {
                let Ok(line) = line else { break };
                let line = crate::process::strip_ansi(&line);
                if tx.send(Incoming::Stderr { line }).is_err() {
                    break;
                }
            }
        });
        Ok(ClaudeSession { proc, pending, next_id: AtomicU64::new(1), events: Mutex::new(rx) })
    }

    pub fn pid(&self) -> u32 {
        self.proc.pid()
    }

    #[cfg(windows)]
    pub fn strays(&self) -> Vec<crate::job::ProcId> {
        self.proc.strays()
    }

    #[cfg(windows)]
    pub fn job_pids(&self) -> Vec<u32> {
        self.proc.job_pids()
    }

    fn send(&self, msg: &Value) -> Result<(), String> {
        let line = serde_json::to_vec(msg).map_err(|e| e.to_string())?;
        self.proc.send_line(&line).map_err(|e| e.replace("proceso", "Claude"))
    }

    /// Siguiente mensaje, o `None` si no llegó nada en `timeout`.
    pub fn recv(&self, timeout: Duration) -> Option<Incoming> {
        self.events.lock().unwrap().recv_timeout(timeout).ok()
    }

    /// Envía un mensaje del usuario: empieza un turno, o se encola si hay uno en curso.
    pub fn send_user(&self, text: &str) -> Result<(), String> {
        self.send(&json!({
            "type": "user",
            "session_id": "",
            "message": { "role": "user", "content": text },
            "parent_tool_use_id": null,
        }))
    }

    /// Solicitud de control a la CLI. Devuelve `response` o el error que informe.
    pub fn control(&self, subtype: &str, fields: Value, timeout: Duration) -> Result<Value, String> {
        let id = format!("rascal_{}", self.next_id.fetch_add(1, Ordering::Relaxed));
        let mut request = json!({ "subtype": subtype });
        if let (Some(req), Value::Object(extra)) = (request.as_object_mut(), fields) {
            req.extend(extra);
        }
        let (tx, rx) = mpsc::channel();
        self.pending.lock().unwrap().insert(id.clone(), tx);
        if let Err(e) = self.send(&json!({ "type": "control_request", "request_id": id, "request": request })) {
            self.pending.lock().unwrap().remove(&id);
            return Err(e);
        }
        match rx.recv_timeout(timeout) {
            Ok(result) => result.map_err(|e| format!("{subtype}: {e}")),
            Err(_) => {
                self.pending.lock().unwrap().remove(&id);
                Err(format!("{subtype}: sin respuesta en {} s", timeout.as_secs()))
            }
        }
    }

    /// Debe ir antes del primer mensaje. Devuelve comandos, modelos y cuenta disponibles.
    pub fn initialize(&self) -> Result<Value, String> {
        self.initialize_with(&[])
    }

    /// Como [`Self::initialize`], declarando los servidores MCP que sirve el anfitrión
    /// (ver [`crate::host`]): la CLI les hablará con `control_request` `mcp_message`.
    pub fn initialize_with(&self, sdk_mcp_servers: &[&str]) -> Result<Value, String> {
        let mut fields = json!({ "hooks": null });
        if !sdk_mcp_servers.is_empty() {
            fields["sdkMcpServers"] = json!(sdk_mcp_servers);
        }
        self.control("initialize", fields, CONTROL_TIMEOUT)
    }

    /// Responde una solicitud `mcp_message` con el mensaje JSON-RPC de respuesta (o vacío si
    /// era una notificación).
    pub fn respond_mcp(&self, request_id: &str, response: Option<Value>) -> Result<(), String> {
        self.respond(request_id, match response {
            Some(r) => json!({ "mcp_response": r }),
            None => json!({}),
        })
    }

    /// Corta el turno en curso. No garantiza que los comandos lanzados hayan terminado.
    pub fn interrupt(&self) -> Result<(), String> {
        self.control("interrupt", json!({}), CONTROL_TIMEOUT).map(|_| ())
    }

    pub fn set_permission_mode(&self, mode: &str) -> Result<(), String> {
        self.control("set_permission_mode", json!({ "mode": mode }), CONTROL_TIMEOUT).map(|_| ())
    }

    /// Alias (`opus`, `sonnet`…), id completo o `default`. Vale desde el turno siguiente.
    pub fn set_model(&self, model: &str) -> Result<(), String> {
        self.control("set_model", json!({ "model": model }), CONTROL_TIMEOUT).map(|_| ())
    }

    /// Esfuerzo (`low`…`max`) o `None` para el de la configuración. Vale desde el turno siguiente.
    pub fn set_effort(&self, effort: Option<&str>) -> Result<(), String> {
        self.control("apply_flag_settings", json!({ "settings": { "effortLevel": effort } }), CONTROL_TIMEOUT).map(|_| ())
    }

    fn respond(&self, request_id: &str, response: Value) -> Result<(), String> {
        self.send(&json!({
            "type": "control_response",
            "response": { "subtype": "success", "request_id": request_id, "response": response },
        }))
    }

    /// Responde con error una solicitud de control que Rascal no atiende (hooks o MCP del SDK).
    pub fn respond_error(&self, request_id: &str, error: &str) -> Result<(), String> {
        self.send(&json!({
            "type": "control_response",
            "response": { "subtype": "error", "request_id": request_id, "error": error },
        }))
    }

    /// Permite el uso de la herramienta una vez, con la entrada que pidió.
    pub fn allow(&self, req: &PermissionRequest) -> Result<(), String> {
        self.respond(&req.request_id, json!({ "behavior": "allow", "updatedInput": req.input }))
    }

    /// Deniega. Con `interrupt`, además termina el turno.
    pub fn deny(&self, req: &PermissionRequest, message: &str, interrupt: bool) -> Result<(), String> {
        let mut response = json!({ "behavior": "deny", "message": message });
        if interrupt {
            response["interrupt"] = json!(true);
        }
        self.respond(&req.request_id, response)
    }

    /// Cierra stdin, espera `grace` a que la CLI salga y termina lo que quede del grupo.
    pub fn shutdown(&self, grace: Duration) -> Shutdown {
        self.proc.shutdown(grace)
    }
}

fn route(msg: Value, tx: &mpsc::Sender<Incoming>, pending: &Pending) {
    let msg_type = msg.get("type").and_then(Value::as_str).unwrap_or_default().to_string();
    match msg_type.as_str() {
        "control_response" => {
            let response = msg.get("response").cloned().unwrap_or(Value::Null);
            let Some(id) = response.get("request_id").and_then(Value::as_str) else { return };
            let Some(waiter) = pending.lock().unwrap().remove(id) else { return };
            let result = match response.get("subtype").and_then(Value::as_str) {
                Some("error") => Err(response.get("error").and_then(Value::as_str).unwrap_or("sin mensaje").to_string()),
                _ => Ok(response.get("response").cloned().unwrap_or(Value::Null)),
            };
            let _ = waiter.send(result);
        }
        "control_request" => {
            let request_id = msg.get("request_id").and_then(Value::as_str).unwrap_or_default().to_string();
            let request = msg.get("request").cloned().unwrap_or(Value::Null);
            let subtype = request.get("subtype").and_then(Value::as_str).unwrap_or_default().to_string();
            let _ = tx.send(Incoming::ControlRequest { request_id, subtype, request });
        }
        "control_cancel_request" => {
            let request_id = msg.get("request_id").and_then(Value::as_str).unwrap_or_default().to_string();
            let _ = tx.send(Incoming::ControlCancel { request_id });
        }
        _ => {
            let _ = tx.send(Incoming::Message { msg_type, message: msg });
        }
    }
}

#[cfg(test)]
mod pure_tests {
    use super::*;

    #[test]
    fn strips_claude_and_anthropic_vars_only() {
        let names = ["ANTHROPIC_API_KEY", "anthropic_base_url", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "PATH", "MY_CLAUDE"];
        let stripped = inherited_vars_to_strip(names.iter().map(OsString::from));
        let stripped: Vec<_> = stripped.iter().map(|s| s.to_string_lossy().into_owned()).collect();
        assert_eq!(stripped, ["ANTHROPIC_API_KEY", "anthropic_base_url", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"]);
    }

    #[test]
    fn command_uses_stdio_permissions_and_no_mcp() {
        let mut spec = ClaudeSpec::new(".");
        spec.model = Some("haiku".into());
        spec.resume = Some("abc".into());
        let cmd = spec.command();
        let args: Vec<_> = cmd.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        let joined = args.join(" ");
        assert!(joined.contains("--permission-prompt-tool stdio"), "{joined}");
        assert!(joined.contains("--input-format stream-json --output-format stream-json"), "{joined}");
        assert!(joined.contains("--strict-mcp-config"), "{joined}");
        assert!(joined.contains("--model haiku") && joined.contains("--resume abc"), "{joined}");
    }

    #[test]
    fn parses_permission_request_and_result() {
        let req = Incoming::ControlRequest {
            request_id: "r1".into(),
            subtype: CAN_USE_TOOL.into(),
            request: json!({ "subtype": "can_use_tool", "tool_name": "Bash", "input": { "command": "ls" }, "tool_use_id": "t1", "blocked_path": "C:\\x" }),
        };
        let p = PermissionRequest::from_incoming(&req).unwrap();
        assert_eq!((p.tool_name.as_str(), p.command(), p.blocked_path.as_deref()), ("Bash", Some("ls"), Some("C:\\x")));

        let res = Incoming::Message {
            msg_type: "result".into(),
            message: json!({ "type": "result", "subtype": "success", "is_error": false, "result": "ok", "session_id": "s", "total_cost_usd": 0.01, "permission_denials": [{}] }),
        };
        let r = TurnResult::from_incoming(&res).unwrap();
        assert_eq!((r.subtype.as_str(), r.is_error, r.permission_denials), ("success", false, 1));
        assert_eq!(r.session_id.as_deref(), Some("s"));
    }
}

#[cfg(all(test, windows))]
mod tests {

    #[test]
    fn last_call_reads_usage_and_time() {
        let lines = [
            r#"{"type":"assistant","timestamp":"2026-12-19T00:19:28.000Z","message":{"usage":{"input_tokens":2,"cache_creation_input_tokens":31732,"cache_read_input_tokens":0}}}"#,
            r#"{"type":"assistant","timestamp":"2026-12-20T14:25:02.500Z","message":{"usage":{"input_tokens":2,"cache_creation_input_tokens":1346,"cache_read_input_tokens":141088}}}"#,
            r#"{"type":"last-prompt","usage":"no"}"#,
        ]
        .join("\n");
        let c = last_call_in(lines.as_bytes()).unwrap();
        assert_eq!(c.context_tokens, 142_436);
        assert_eq!(c.at_ms, 1_797_776_702_500);
        assert_eq!(parse_iso_ms("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse_iso_ms("2000-03-01T00:00:00.1Z"), Some(951_868_800_100));
        assert!(transcript_last_call("../x").is_none());
    }
    use super::*;
    use crate::job::process_alive;
    use std::time::Instant;

    /// CLI falsa en Node que habla el protocolo de control. Un mensaje `user` con texto
    /// `tool` pide permiso para Bash; `spawn` lanza un nieto `detached` que vive 60 s.
    const FAKE: &str = r#"
const rl = require('readline').createInterface({ input: process.stdin });
const send = m => process.stdout.write(JSON.stringify(m) + '\n');
const ok = (id, response) => send({ type: 'control_response', response: { subtype: 'success', request_id: id, response } });
let child = null;
process.stdout.write('esto no es JSON\n');
rl.on('line', line => {
  const m = JSON.parse(line);
  if (m.type === 'control_request') {
    const sub = m.request.subtype;
    if (sub === 'initialize') ok(m.request_id, { commands: [], hooks: m.request.hooks });
    else if (sub === 'interrupt') { ok(m.request_id, {}); send({ type: 'result', subtype: 'error_during_execution', is_error: true, session_id: 's1' }); }
    else send({ type: 'control_response', response: { subtype: 'error', request_id: m.request_id, error: 'Unsupported control request subtype: ' + sub } });
  } else if (m.type === 'user') {
    send({ type: 'system', subtype: 'init', session_id: 's1' });
    const text = m.message.content;
    if (text === 'tool') send({ type: 'control_request', request_id: 'cli-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'echo hi' }, tool_use_id: 'tu1' } });
    else if (text === 'spawn') {
      child = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { stdio: 'ignore', detached: true });
      send({ type: 'assistant', message: { content: [{ type: 'text', text: String(child.pid) }] } });
    } else send({ type: 'result', subtype: 'success', is_error: false, result: 'eco: ' + text, session_id: 's1' });
  } else if (m.type === 'control_response' && m.response.request_id === 'cli-1') {
    send({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(m.response.response), session_id: 's1' });
  }
});
rl.on('close', () => process.exit(0));
"#;

    fn fake() -> ClaudeSession {
        let mut cmd = Command::new("node");
        cmd.arg("-e").arg(FAKE);
        ClaudeSession::from_command(cmd, None).expect("node en PATH")
    }

    fn next_matching(s: &ClaudeSession, f: impl Fn(&Incoming) -> bool) -> Incoming {
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            if let Some(m) = s.recv(Duration::from_millis(200)) {
                if f(&m) {
                    return m;
                }
            }
        }
        panic!("no llegó el mensaje esperado");
    }

    fn next_result(s: &ClaudeSession) -> TurnResult {
        let m = next_matching(s, |m| TurnResult::from_incoming(m).is_some());
        TurnResult::from_incoming(&m).unwrap()
    }

    #[test]
    fn initialize_turn_and_session_id() {
        let s = fake();
        let r = s.initialize().unwrap();
        assert!(r["commands"].is_array());
        s.send_user("hola").unwrap();
        let init = next_matching(&s, |m| init_session_id(m).is_some());
        assert_eq!(init_session_id(&init).as_deref(), Some("s1"));
        let r = next_result(&s);
        assert_eq!(r.result.as_deref(), Some("eco: hola"));
        let sd = s.shutdown(Duration::from_secs(5));
        assert!(sd.exited_on_close && sd.confirmed, "{sd:?}");
    }

    #[test]
    fn control_error_is_reported() {
        let s = fake();
        let err = s.set_permission_mode("plan").unwrap_err();
        assert!(err.contains("Unsupported control request subtype"), "{err}");
        s.shutdown(Duration::from_secs(5));
    }

    #[test]
    fn permission_allow_and_deny_round_trip() {
        for allow in [true, false] {
            let s = fake();
            s.send_user("tool").unwrap();
            let m = next_matching(&s, |m| matches!(m, Incoming::ControlRequest { .. }));
            let req = PermissionRequest::from_incoming(&m).unwrap();
            assert_eq!(req.command(), Some("echo hi"));
            if allow {
                s.allow(&req).unwrap();
            } else {
                s.deny(&req, "no", true).unwrap();
            }
            let echoed: Value = serde_json::from_str(next_result(&s).result.as_deref().unwrap()).unwrap();
            if allow {
                assert_eq!(echoed, json!({ "behavior": "allow", "updatedInput": { "command": "echo hi" } }));
            } else {
                assert_eq!(echoed, json!({ "behavior": "deny", "message": "no", "interrupt": true }));
            }
            s.shutdown(Duration::from_secs(5));
        }
    }

    #[test]
    fn interrupt_ends_the_turn() {
        let s = fake();
        s.interrupt().unwrap();
        assert!(next_result(&s).is_error);
        s.shutdown(Duration::from_secs(5));
    }

    #[test]
    fn shutdown_kills_descendants() {
        let s = fake();
        s.send_user("spawn").unwrap();
        let m = next_matching(&s, |m| matches!(m, Incoming::Message { msg_type, .. } if msg_type == "assistant"));
        let Incoming::Message { message, .. } = m else { unreachable!() };
        let pid: u32 = message.pointer("/message/content/0/text").and_then(Value::as_str).unwrap().parse().unwrap();
        assert!(s.job_pids().contains(&pid), "el nieto está en el Job");
        let sd = s.shutdown(Duration::from_secs(5));
        assert!(sd.confirmed, "{sd:?}");
        assert!(!process_alive(pid));
    }

    #[test]
    fn closed_connection_fails_pending_controls() {
        let s = fake();
        s.proc.close_stdin();
        assert!(s.initialize().is_err());
        next_matching(&s, |m| matches!(m, Incoming::Closed));
        s.shutdown(Duration::from_secs(5));
    }
}
