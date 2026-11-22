//! Cliente de `codex app-server`: JSON-RPC por stdio, un mensaje JSON por línea.
//!
//! Un App Server por intento. En Windows el servidor vive en su propio Job Object
//! (creado suspendido, asignado y reanudado), así que los comandos que Codex lance,
//! aprobados o no, quedan en el mismo grupo. Cancelar un turno no basta: `turn/interrupt`
//! puede devolver `interrupted` con los comandos aún vivos (spike S1/S2). Por eso
//! `shutdown` cierra stdin, espera al servidor, termina lo que quede en el Job y solo
//! informa `confirmed` cuando el grupo llegó a cero procesos.
//!
//! El Job no alcanza solo: en el spike 4, un comando con permisos ampliados aprobado
//! una vez quedó fuera del Job aunque su padre aparente era `codex.exe`, y sobrevivió
//! a `TerminateJobObject`. Por eso un hilo rastrea además el árbol de descendientes del
//! servidor (PID padre + hora de creación) y `shutdown` termina los que quedaron fuera.
//!
//! El proceso se lanza sin las variables de clave de API para que use la cuenta
//! de ChatGPT con la que Codex está autenticado.

use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};

/// Variables que harían que Codex facture por API en lugar de usar la suscripción.
const API_KEY_VARS: &[&str] = &["OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL"];
/// Tiempo por defecto para una respuesta JSON-RPC.
pub const RPC_TIMEOUT: Duration = Duration::from_secs(20);
/// Espera máxima para confirmar que el Job quedó vacío tras terminarlo.
const CONFIRM_WAIT: Duration = Duration::from_secs(5);
/// Cada cuánto se revisa el árbol de procesos en busca de descendientes fuera del Job.
#[cfg(windows)]
const TRACK_EVERY: Duration = Duration::from_millis(200);

/// Qué App Server lanzar.
#[derive(Debug, Clone)]
pub struct AppServerSpec {
    pub program: PathBuf,
    /// Carpeta de trabajo del servidor (el worktree del intento).
    pub cwd: PathBuf,
    /// Sustituciones `-c clave=valor` de la configuración de Codex.
    pub config: Vec<String>,
    /// Archivo donde se registran los procesos fuera del Job (ver [`crate::ledger`]).
    pub ledger: Option<PathBuf>,
}

impl AppServerSpec {
    /// Codex encontrado en el sistema y la configuración validada en S1/S2:
    /// proveedor `openai`, sin servidores MCP y sandbox MXC en Windows.
    pub fn new(cwd: impl Into<PathBuf>) -> Self {
        AppServerSpec { program: find_codex(), cwd: cwd.into(), config: default_config(), ledger: None }
    }
}

pub fn default_config() -> Vec<String> {
    let mut config = vec![r#"model_provider="openai""#.to_string(), "mcp_servers={}".to_string()];
    if cfg!(windows) {
        config.push(r#"windows.sandbox="mxc""#.to_string());
    }
    config
}

/// Ruta del ejecutable de Codex: `RASCAL_CODEX`, el binario nativo que instala npm
/// (evita el envoltorio `codex.cmd` + Node) o `codex` del PATH.
pub fn find_codex() -> PathBuf {
    if let Some(p) = std::env::var_os("RASCAL_CODEX") {
        return PathBuf::from(p);
    }
    #[cfg(windows)]
    if let Some(appdata) = std::env::var_os("APPDATA") {
        let native = Path::new(&appdata).join(
            r"npm\node_modules\@openai\codex\node_modules\@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe",
        );
        if native.is_file() {
            return native;
        }
    }
    PathBuf::from("codex")
}

/// Lo que llega del servidor, en orden.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Incoming {
    Notification { method: String, params: Value },
    /// Solicitud del servidor que espera respuesta (aprobaciones, entre otras).
    Request { id: Value, method: String, params: Value },
    Stderr { line: String },
    /// stdout se cerró: el servidor terminó o cerró la conexión.
    Closed,
}

/// Decisión sobre una solicitud de aprobación.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Decision {
    /// Permiso para esta acción, solo una vez.
    Accept,
    Decline,
    /// Rechaza y termina el turno.
    Cancel,
}

impl Decision {
    pub fn as_str(self) -> &'static str {
        match self {
            Decision::Accept => "accept",
            Decision::Decline => "decline",
            Decision::Cancel => "cancel",
        }
    }
}

/// Solicitud de aprobación de un comando o de un cambio de archivos.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalRequest {
    pub id: Value,
    pub method: String,
    pub thread_id: String,
    pub turn_id: String,
    pub item_id: String,
    pub command: Option<String>,
    pub cwd: Option<String>,
    pub reason: Option<String>,
    /// Decisiones que ofrece el servidor. Rascal solo muestra estas.
    pub available: Vec<String>,
}

pub const COMMAND_APPROVAL: &str = "item/commandExecution/requestApproval";
pub const FILE_APPROVAL: &str = "item/fileChange/requestApproval";

impl ApprovalRequest {
    pub fn from_incoming(msg: &Incoming) -> Option<Self> {
        let Incoming::Request { id, method, params } = msg else { return None };
        if method != COMMAND_APPROVAL && method != FILE_APPROVAL {
            return None;
        }
        let s = |k: &str| params.get(k).and_then(Value::as_str).map(str::to_string);
        let available = params
            .get("availableDecisions")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(|d| d.as_str().map(str::to_string)).collect())
            .unwrap_or_else(|| vec!["accept".into(), "decline".into(), "cancel".into()]);
        Some(ApprovalRequest {
            id: id.clone(),
            method: method.clone(),
            thread_id: s("threadId").unwrap_or_default(),
            turn_id: s("turnId").unwrap_or_default(),
            item_id: s("itemId").unwrap_or_default(),
            command: s("command"),
            cwd: s("cwd"),
            reason: s("reason"),
            available,
        })
    }

    pub fn offers(&self, d: Decision) -> bool {
        self.available.iter().any(|a| a == d.as_str())
    }
}

/// Resultado de cerrar el servidor.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shutdown {
    /// El servidor salió solo al cerrar stdin, dentro del plazo.
    pub exited_on_close: bool,
    /// Quedaban procesos en el grupo y se terminó el Job.
    pub terminated: bool,
    /// Descendientes que estaban fuera del Job y se terminaron uno a uno.
    pub strays: u32,
    /// El grupo de procesos quedó vacío y no queda vivo ningún descendiente conocido.
    pub confirmed: bool,
}

type Pending = Arc<Mutex<HashMap<u64, mpsc::Sender<Result<Value, String>>>>>;

pub struct AppServer {
    child: Mutex<Child>,
    stdin: Mutex<Option<ChildStdin>>,
    pending: Pending,
    next_id: AtomicU64,
    events: Mutex<mpsc::Receiver<Incoming>>,
    pid: u32,
    #[cfg(windows)]
    job: Arc<crate::job::Job>,
    /// Descendientes vistos fuera del Job.
    #[cfg(windows)]
    strays: Arc<Mutex<HashSet<crate::job::ProcId>>>,
    tracking: Arc<AtomicBool>,
    tracker: Mutex<Option<thread::JoinHandle<()>>>,
    #[cfg(windows)]
    server_id: crate::job::ProcId,
    /// Registro en disco del intento; existe mientras la detención no esté confirmada.
    ledger: Option<PathBuf>,
}

impl AppServer {
    pub fn spawn(spec: &AppServerSpec) -> Result<Self, String> {
        if !spec.cwd.is_dir() {
            return Err(format!("la carpeta no existe: {}", spec.cwd.display()));
        }
        let mut cmd = Command::new(&spec.program);
        cmd.arg("app-server").arg("--listen").arg("stdio://");
        for c in &spec.config {
            cmd.arg("-c").arg(c);
        }
        cmd.current_dir(&spec.cwd).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        for var in API_KEY_VARS {
            cmd.env_remove(var);
        }
        Self::from_command_with_ledger(cmd, spec.ledger.clone())
    }

    /// Lanza cualquier comando que hable el protocolo (los tests usan un servidor falso).
    pub fn from_command(cmd: Command) -> Result<Self, String> {
        Self::from_command_with_ledger(cmd, None)
    }

    /// Como [`from_command`](Self::from_command), registrando en `ledger` los procesos fuera del Job.
    pub fn from_command_with_ledger(mut cmd: Command, ledger: Option<PathBuf>) -> Result<Self, String> {
        cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(windows)]
        let (mut child, job) = crate::job::spawn_contained(&mut cmd)?;
        #[cfg(not(windows))]
        let mut child = cmd.spawn().map_err(|e| format!("no se pudo iniciar {:?}: {e}", cmd.get_program()))?;

        let pid = child.id();
        let stdin = child.stdin.take();
        let stdout = child.stdout.take().ok_or("sin stdout")?;
        let stderr = child.stderr.take().ok_or("sin stderr")?;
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
                    let Ok(msg) = serde_json::from_slice::<Value>(&buf) else { continue };
                    route(msg, &tx, &pending);
                }
                for (_, waiter) in pending.lock().unwrap().drain() {
                    let _ = waiter.send(Err("el App Server cerró la conexión".into()));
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

        let server = AppServer {
            child: Mutex::new(child),
            stdin: Mutex::new(stdin),
            pending,
            next_id: AtomicU64::new(1),
            events: Mutex::new(rx),
            pid,
            #[cfg(windows)]
            job: Arc::new(job),
            #[cfg(windows)]
            strays: Arc::default(),
            tracking: Arc::new(AtomicBool::new(true)),
            tracker: Mutex::new(None),
            #[cfg(windows)]
            server_id: crate::job::ProcId { pid, created: crate::job::creation_time(pid).unwrap_or(0) },
            ledger,
        };
        #[cfg(windows)]
        {
            // El registro existe desde el arranque: si Rascal cae, su presencia marca el intento como incierto.
            if let Some(path) = &server.ledger {
                let record = crate::ledger::Record::new(server.server_id, std::iter::empty());
                if let Err(e) = crate::ledger::write(path, &record) {
                    let _ = server.shutdown(Duration::ZERO);
                    return Err(e);
                }
            }
            let (job, strays, tracking) = (server.job.clone(), server.strays.clone(), server.tracking.clone());
            let (id, ledger) = (server.server_id, server.ledger.clone());
            let tracker = thread::spawn(move || {
                while tracking.load(Ordering::Relaxed) {
                    if scan_strays(id, &job, &strays) {
                        if let Some(path) = &ledger {
                            let strays = strays.lock().unwrap();
                            let _ = crate::ledger::write(path, &crate::ledger::Record::new(id, strays.iter().copied()));
                        }
                    }
                    thread::sleep(TRACK_EVERY);
                }
            });
            *server.tracker.lock().unwrap() = Some(tracker);
        }
        Ok(server)
    }

    /// Descendientes vistos fuera del Job hasta ahora.
    #[cfg(windows)]
    pub fn strays(&self) -> Vec<crate::job::ProcId> {
        self.strays.lock().unwrap().iter().copied().collect()
    }

    pub fn pid(&self) -> u32 {
        self.pid
    }

    /// PIDs del grupo: el servidor y todo lo que lanzó.
    #[cfg(windows)]
    pub fn job_pids(&self) -> Vec<u32> {
        self.job.pids().unwrap_or_default()
    }

    #[cfg(windows)]
    pub fn job_active(&self) -> Option<u32> {
        self.job.active_processes().ok()
    }

    fn send(&self, msg: &Value) -> Result<(), String> {
        let mut guard = self.stdin.lock().unwrap();
        let stdin = guard.as_mut().ok_or("stdin del App Server ya está cerrado")?;
        let mut line = serde_json::to_vec(msg).map_err(|e| e.to_string())?;
        line.push(b'\n');
        stdin.write_all(&line).and_then(|_| stdin.flush()).map_err(|e| format!("no se pudo escribir al App Server: {e}"))
    }

    pub fn request(&self, method: &str, params: Value) -> Result<Value, String> {
        self.request_timeout(method, params, RPC_TIMEOUT)
    }

    pub fn request_timeout(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel();
        self.pending.lock().unwrap().insert(id, tx);
        if let Err(e) = self.send(&json!({ "id": id, "method": method, "params": params })) {
            self.pending.lock().unwrap().remove(&id);
            return Err(e);
        }
        match rx.recv_timeout(timeout) {
            Ok(result) => result.map_err(|e| format!("{method}: {e}")),
            Err(_) => {
                self.pending.lock().unwrap().remove(&id);
                Err(format!("{method}: sin respuesta en {} s", timeout.as_secs()))
            }
        }
    }

    pub fn notify(&self, method: &str, params: Option<Value>) -> Result<(), String> {
        let mut msg = json!({ "method": method });
        if let Some(p) = params {
            msg["params"] = p;
        }
        self.send(&msg)
    }

    /// Responde a una solicitud del servidor.
    pub fn respond(&self, id: &Value, result: Value) -> Result<(), String> {
        self.send(&json!({ "id": id, "result": result }))
    }

    /// Responde una aprobación. Rechaza decisiones que el servidor no ofreció.
    pub fn decide(&self, req: &ApprovalRequest, decision: Decision) -> Result<(), String> {
        if !req.offers(decision) {
            return Err(format!("el servidor no ofreció «{}» para esta solicitud", decision.as_str()));
        }
        self.respond(&req.id, json!({ "decision": decision.as_str() }))
    }

    /// Siguiente mensaje del servidor, o `None` si no llegó nada en `timeout`.
    pub fn recv(&self, timeout: Duration) -> Option<Incoming> {
        self.events.lock().unwrap().recv_timeout(timeout).ok()
    }

    // --- Protocolo ---------------------------------------------------------------

    pub fn initialize(&self, client_name: &str) -> Result<Value, String> {
        let result = self.request(
            "initialize",
            json!({
                "clientInfo": { "name": client_name, "title": "Rascal", "version": env!("CARGO_PKG_VERSION") },
                "capabilities": null,
            }),
        )?;
        self.notify("initialized", None)?;
        Ok(result)
    }

    /// Tipo de cuenta (`chatgpt`, `apiKey`…) o `None` si no hay sesión.
    pub fn account_type(&self) -> Result<Option<String>, String> {
        let r = self.request("account/read", json!({ "refreshToken": false }))?;
        Ok(r.pointer("/account/type").and_then(Value::as_str).map(str::to_string))
    }

    /// `ready`, `notConfigured` o `updateRequired`.
    pub fn sandbox_readiness(&self) -> Result<String, String> {
        let r = self.request("windowsSandbox/readiness", Value::Null)?;
        r.get("status").and_then(Value::as_str).map(str::to_string).ok_or_else(|| format!("respuesta inesperada: {r}"))
    }

    /// Hilo efímero con escritura solo en `cwd` y aprobaciones a pedido, resueltas por el usuario.
    pub fn thread_start(&self, cwd: &Path) -> Result<String, String> {
        self.thread_start_with(cwd, true)
    }

    /// Como [`thread_start`](Self::thread_start). Con `ephemeral: false`, Codex guarda el hilo
    /// y otro App Server puede reanudarlo con [`thread_resume`](Self::thread_resume).
    pub fn thread_start_with(&self, cwd: &Path, ephemeral: bool) -> Result<String, String> {
        let r = self.request(
            "thread/start",
            json!({
                "cwd": cwd,
                "approvalPolicy": "on-request",
                "approvalsReviewer": "user",
                "sandbox": "workspace-write",
                "ephemeral": ephemeral,
            }),
        )?;
        r.pointer("/thread/id").and_then(Value::as_str).map(str::to_string).ok_or_else(|| format!("thread/start sin id: {r}"))
    }

    /// Reanuda un hilo guardado con la misma política que `thread_start`. Devuelve su id.
    pub fn thread_resume(&self, thread_id: &str, cwd: &Path) -> Result<String, String> {
        let r = self.request(
            "thread/resume",
            json!({
                "threadId": thread_id,
                "cwd": cwd,
                "approvalPolicy": "on-request",
                "approvalsReviewer": "user",
                "sandbox": "workspace-write",
                "excludeTurns": true,
            }),
        )?;
        r.pointer("/thread/id").and_then(Value::as_str).map(str::to_string).ok_or_else(|| format!("thread/resume sin id: {r}"))
    }

    pub fn turn_start(&self, thread_id: &str, cwd: &Path, text: &str) -> Result<String, String> {
        let r = self.request(
            "turn/start",
            json!({
                "threadId": thread_id,
                "cwd": cwd,
                "approvalPolicy": "on-request",
                "sandboxPolicy": {
                    "type": "workspaceWrite",
                    "writableRoots": [cwd],
                    "networkAccess": false,
                    "excludeTmpdirEnvVar": true,
                    "excludeSlashTmp": true,
                },
                "input": [{ "type": "text", "text": text, "text_elements": [] }],
            }),
        )?;
        r.pointer("/turn/id").and_then(Value::as_str).map(str::to_string).ok_or_else(|| format!("turn/start sin id: {r}"))
    }

    pub fn turn_interrupt(&self, thread_id: &str, turn_id: &str) -> Result<(), String> {
        self.request("turn/interrupt", json!({ "threadId": thread_id, "turnId": turn_id })).map(|_| ())
    }

    // --- Cierre ------------------------------------------------------------------

    /// Cierra stdin, espera `grace` a que el servidor salga y termina lo que quede del grupo.
    pub fn shutdown(&self, grace: Duration) -> Shutdown {
        #[cfg(windows)]
        scan_strays(self.server_id, &self.job, &self.strays);
        self.stdin.lock().unwrap().take();
        let deadline = Instant::now() + grace;
        let mut exited_on_close = false;
        while Instant::now() < deadline {
            if matches!(self.child.lock().unwrap().try_wait(), Ok(Some(_))) {
                exited_on_close = true;
                break;
            }
            thread::sleep(Duration::from_millis(50));
        }
        let (terminated, group_empty) = self.terminate_group();
        let _ = self.child.lock().unwrap().wait();
        self.tracking.store(false, Ordering::Relaxed);
        if let Some(tracker) = self.tracker.lock().unwrap().take() {
            let _ = tracker.join();
        }
        let (strays, strays_gone) = self.terminate_strays();
        let confirmed = group_empty && strays_gone;
        self.settle_ledger(confirmed);
        Shutdown { exited_on_close, terminated, strays, confirmed }
    }

    /// Detención confirmada: borra el registro. Si no, lo deja con lo que siga vivo,
    /// para que `ledger::reconcile` lo termine (o mantenga el bloqueo) tras reiniciar.
    #[cfg(windows)]
    fn settle_ledger(&self, confirmed: bool) {
        let Some(path) = &self.ledger else { return };
        if confirmed {
            let _ = crate::ledger::remove(path);
        } else {
            let strays = self.strays.lock().unwrap();
            let _ = crate::ledger::write(path, &crate::ledger::Record::new(self.server_id, strays.iter().copied()));
        }
    }

    /// Sin rastreo fuera de Windows todavía: el registro no se usa.
    #[cfg(not(windows))]
    fn settle_ledger(&self, _confirmed: bool) {
        let _ = &self.ledger;
    }

    /// Termina los descendientes que quedaron fuera del Job (y los hijos que tengan).
    #[cfg(windows)]
    fn terminate_strays(&self) -> (u32, bool) {
        let mut strays = self.strays.lock().unwrap();
        let known: Vec<_> = strays.iter().copied().collect();
        let (killed, survivors) = crate::job::terminate_tree(&known, CONFIRM_WAIT);
        *strays = survivors.into_iter().collect();
        (killed, strays.is_empty())
    }

    #[cfg(not(windows))]
    fn terminate_strays(&self) -> (u32, bool) {
        (0, true)
    }

    #[cfg(windows)]
    fn terminate_group(&self) -> (bool, bool) {
        let mut terminated = false;
        if self.job.active_processes().map(|n| n > 0).unwrap_or(true) {
            terminated = self.job.terminate(1).is_ok();
        }
        let start = Instant::now();
        while start.elapsed() < CONFIRM_WAIT {
            if self.job.active_processes() == Ok(0) {
                return (terminated, true);
            }
            thread::sleep(Duration::from_millis(50));
        }
        (terminated, false)
    }

    #[cfg(not(windows))]
    fn terminate_group(&self) -> (bool, bool) {
        // Sin grupo de procesos todavía: solo el servidor. Falta antes del nodo Linux.
        let _ = CONFIRM_WAIT;
        let mut child = self.child.lock().unwrap();
        let alive = matches!(child.try_wait(), Ok(None));
        if alive {
            let _ = child.kill();
        }
        (alive, child.wait().is_ok())
    }
}

/// Registra los descendientes del servidor (y de los ya registrados) que no están en el Job.
#[cfg(windows)]
/// Devuelve `true` si el conjunto registrado cambió.
fn scan_strays(server: crate::job::ProcId, job: &crate::job::Job, strays: &Mutex<HashSet<crate::job::ProcId>>) -> bool {
    let known: Vec<_> = strays.lock().unwrap().iter().copied().filter(|id| crate::job::same_alive(*id)).collect();
    let server_alive = crate::job::same_alive(server);
    let roots: Vec<u32> = server_alive.then_some(server.pid).into_iter().chain(known.iter().map(|id| id.pid)).collect();
    let tree: Vec<_> = roots.into_iter().flat_map(crate::job::descendants).collect();
    // Los miembros se leen después del árbol: un proceso recién creado (conhost, por ejemplo)
    // puede tardar un instante en aparecer en el Job.
    let Ok(members) = job.pids() else { return false };
    let mut strays = strays.lock().unwrap();
    let before = strays.len();
    strays.retain(|id| !members.contains(&id.pid));
    let mut changed = strays.len() != before;
    for d in tree.into_iter().filter(|d| !members.contains(&d.pid)) {
        changed |= strays.insert(d);
    }
    changed
}

fn route(msg: Value, tx: &mpsc::Sender<Incoming>, pending: &Pending) {
    let method = msg.get("method").and_then(Value::as_str).map(str::to_string);
    let id = msg.get("id").cloned();
    match (method, id) {
        (Some(method), Some(id)) => {
            let params = msg.get("params").cloned().unwrap_or(Value::Null);
            let _ = tx.send(Incoming::Request { id, method, params });
        }
        (Some(method), None) => {
            let params = msg.get("params").cloned().unwrap_or(Value::Null);
            let _ = tx.send(Incoming::Notification { method, params });
        }
        (None, Some(id)) => {
            let Some(id) = id.as_u64() else { return };
            let Some(waiter) = pending.lock().unwrap().remove(&id) else { return };
            let result = match msg.get("error") {
                Some(err) => Err(format!(
                    "error {}: {}",
                    err.get("code").map(|c| c.to_string()).unwrap_or_default(),
                    err.get("message").and_then(Value::as_str).unwrap_or("sin mensaje")
                )),
                None => Ok(msg.get("result").cloned().unwrap_or(Value::Null)),
            };
            let _ = waiter.send(result);
        }
        (None, None) => {}
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use crate::job::process_alive;

    /// Servidor falso en Node: responde `initialize`, emite una notificación,
    /// pide una aprobación y, con `spawn`, lanza un nieto que vive 60 s. El nieto va
    /// `detached`: sin eso, libuv lo mete en su propio Job y lo mata al salir Node.
    const FAKE: &str = r#"
const rl = require('readline').createInterface({ input: process.stdin });
const send = m => process.stdout.write(JSON.stringify(m) + '\n');
let child = null;
rl.on('line', line => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') send({ id: m.id, result: { userAgent: 'fake' } });
  else if (m.method === 'initialized') send({ method: 'hello', params: { n: 1 } });
  else if (m.method === 'boom') send({ id: m.id, error: { code: -32601, message: 'no existe' } });
  else if (m.method === 'ask') {
    send({ id: m.id, result: {} });
    send({ id: 'srv-1', method: 'item/commandExecution/requestApproval',
           params: { threadId: 't', turnId: 'u', itemId: 'i', command: 'echo hi', availableDecisions: ['accept', 'cancel'] } });
  }
  else if (m.method === 'spawn') {
    child = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { stdio: 'ignore', detached: true });
    send({ id: m.id, result: { pid: child.pid } });
  }
  else if (m.id === 'srv-1') send({ method: 'decided', params: m.result });
});
if (process.env.FAKE_LINGER) setInterval(() => {}, 1000);
rl.on('close', () => { if (!process.env.FAKE_LINGER) process.exit(0); });
"#;

    fn fake(linger: bool) -> AppServer {
        let mut cmd = Command::new("node");
        cmd.arg("-e").arg(FAKE);
        if linger {
            cmd.env("FAKE_LINGER", "1");
        }
        AppServer::from_command(cmd).expect("node en PATH")
    }

    #[test]
    fn ledger_exists_while_running_and_is_removed_on_confirmed_shutdown() {
        let path = std::env::temp_dir().join(format!("rascal-codex-ledger-{}", std::process::id())).join("attempt.json");
        let _ = std::fs::remove_file(&path);
        let mut cmd = Command::new("node");
        cmd.arg("-e").arg(FAKE);
        let srv = AppServer::from_command_with_ledger(cmd, Some(path.clone())).expect("node en PATH");
        let record = crate::ledger::read(&path).unwrap().expect("registro creado al arrancar");
        assert_eq!(record.server.pid, srv.pid());
        assert!(record.strays.is_empty());
        let result = srv.shutdown(Duration::from_secs(5));
        assert!(result.confirmed);
        assert_eq!(crate::ledger::read(&path).unwrap(), None, "detención confirmada: registro borrado");
    }

    fn next_matching(srv: &AppServer, f: impl Fn(&Incoming) -> bool) -> Incoming {
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            if let Some(m) = srv.recv(Duration::from_millis(200)) {
                if f(&m) {
                    return m;
                }
            }
        }
        panic!("no llegó el mensaje esperado");
    }

    #[test]
    fn request_response_and_notifications() {
        let srv = fake(false);
        let r = srv.initialize("rascal-test").unwrap();
        assert_eq!(r["userAgent"], "fake");
        let m = next_matching(&srv, |m| matches!(m, Incoming::Notification { .. }));
        let Incoming::Notification { method, params } = m else { unreachable!() };
        assert_eq!(method, "hello");
        assert_eq!(params["n"], 1);
        let err = srv.request("boom", Value::Null).unwrap_err();
        assert!(err.contains("-32601") && err.contains("no existe"), "{err}");
        let s = srv.shutdown(Duration::from_secs(5));
        assert!(s.exited_on_close && s.confirmed, "{s:?}");
    }

    #[test]
    fn approval_round_trip_only_offered_decisions() {
        let srv = fake(false);
        srv.request("ask", Value::Null).unwrap();
        let m = next_matching(&srv, |m| matches!(m, Incoming::Request { .. }));
        let req = ApprovalRequest::from_incoming(&m).unwrap();
        assert_eq!(req.command.as_deref(), Some("echo hi"));
        assert!(srv.decide(&req, Decision::Decline).is_err(), "decline no se ofreció");
        srv.decide(&req, Decision::Accept).unwrap();
        let m = next_matching(&srv, |m| matches!(m, Incoming::Notification { method, .. } if method == "decided"));
        let Incoming::Notification { params, .. } = m else { unreachable!() };
        assert_eq!(params["decision"], "accept");
        srv.shutdown(Duration::from_secs(5));
    }

    #[test]
    fn shutdown_kills_descendants_left_by_the_server() {
        let srv = fake(false);
        let r = srv.request("spawn", Value::Null).unwrap();
        let grandchild = r["pid"].as_u64().unwrap() as u32;
        assert!(srv.job_pids().contains(&grandchild), "el nieto está en el Job");
        // El servidor sale al cerrar stdin; el nieto seguiría vivo sin el Job.
        let s = srv.shutdown(Duration::from_secs(5));
        assert!(s.exited_on_close && s.terminated && s.confirmed, "{s:?}");
        assert!(!process_alive(grandchild));
    }

    #[test]
    fn shutdown_terminates_a_server_that_ignores_stdin_close() {
        let srv = fake(true);
        let pid = srv.pid();
        let s = srv.shutdown(Duration::from_millis(500));
        assert!(!s.exited_on_close && s.terminated && s.confirmed, "{s:?}");
        assert!(!process_alive(pid));
    }

    #[test]
    fn closed_connection_fails_pending_requests() {
        let srv = fake(false);
        srv.stdin.lock().unwrap().take();
        assert!(srv.request("initialize", Value::Null).is_err());
        next_matching(&srv, |m| matches!(m, Incoming::Closed));
        srv.shutdown(Duration::from_secs(5));
    }
}
