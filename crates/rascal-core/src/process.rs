//! Servicios y procesos supervisados: dev servers, APIs, checks.
//!
//! En Windows cada ejecución vive en su propio Job Object. El proceso se crea suspendido,
//! se asigna al Job y solo entonces arranca, así ningún descendiente queda fuera del grupo.
//! Detener termina el Job entero y confirma que quedó sin procesos. Si Rascal se cierra
//! o se cae, `KILL_ON_JOB_CLOSE` termina lo que quede.
//!
//! La salida se guarda por líneas (sin secuencias ANSI) en un búfer por ejecución.
//! Los eventos van a un único receptor, que la UI reemplaza al recargarse.

use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Read};
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;

/// Qué arrancar.
#[derive(Debug, Clone)]
pub struct ServiceSpec {
    pub program: String,
    pub args: Vec<String>,
    pub cwd: Option<PathBuf>,
    pub env: Vec<(String, String)>,
    /// Límite de tiempo total. `None` para servicios que corren hasta que se detienen.
    pub timeout: Option<Duration>,
    /// Puerto en 127.0.0.1. Antes de arrancar debe estar libre; cuando acepta conexiones,
    /// el servicio pasa a `Ready`.
    pub port: Option<u16>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum Status {
    Running,
    /// El puerto configurado acepta conexiones.
    Ready,
    Stopping,
    /// El proceso principal salió por sí mismo.
    Exited { code: Option<i32> },
    /// Detenido por el usuario. `confirmed`: el Job quedó sin procesos.
    Stopped { confirmed: bool },
    TimedOut { confirmed: bool },
    Failed { error: String },
}

impl Status {
    pub fn is_active(&self) -> bool {
        matches!(self, Status::Running | Status::Ready | Status::Stopping)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Stream {
    Stdout,
    Stderr,
    /// Mensajes de Rascal (arranque, puerto listo, detención).
    System,
}

#[derive(Debug, Clone, Serialize)]
pub struct LogLine {
    pub seq: u64,
    /// Milisegundos desde 1970.
    pub ts: u64,
    pub stream: Stream,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Event {
    Log { key: String, line: LogLine },
    Status { key: String, status: Status, pid: Option<u32> },
}

pub type EventSink = Box<dyn Fn(Event) + Send>;

/// Líneas de log que se guardan por ejecución.
pub const LOG_CAPACITY: usize = 5000;
/// Espera máxima para confirmar que el Job quedó vacío.
const CONFIRM_WAIT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunInfo {
    pub key: String,
    pub status: Status,
    pub pid: Option<u32>,
    pub started_ms: u64,
}

struct Run {
    status: Status,
    pid: Option<u32>,
    started_ms: u64,
    logs: VecDeque<LogLine>,
    next_seq: u64,
    stop_requested: bool,
    timed_out: bool,
    #[cfg(windows)]
    job: Option<Arc<crate::job::Job>>,
    #[cfg(not(windows))]
    child_pid: Option<u32>,
}

#[derive(Default)]
struct Shared {
    runs: HashMap<String, Run>,
    sink: Option<EventSink>,
}

/// Supervisor de servicios. Una ejecución por clave (por ejemplo `proyecto/servicio`).
#[derive(Default, Clone)]
pub struct Supervisor {
    shared: Arc<Mutex<Shared>>,
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Quita secuencias ANSI (CSI y OSC) y retornos de carro.
pub fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\x1b' => match chars.peek() {
                Some('[') => {
                    chars.next();
                    // Parámetros e intermedios hasta el byte final (0x40..=0x7e).
                    for c in chars.by_ref() {
                        if ('\x40'..='\x7e').contains(&c) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    chars.next();
                    // OSC: hasta BEL o ESC \.
                    while let Some(c) = chars.next() {
                        if c == '\x07' {
                            break;
                        }
                        if c == '\x1b' && chars.peek() == Some(&'\\') {
                            chars.next();
                            break;
                        }
                    }
                }
                _ => {
                    chars.next();
                }
            },
            '\r' => {}
            c => out.push(c),
        }
    }
    out
}

fn port_open(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, Duration::from_millis(300)).is_ok()
}

impl Supervisor {
    pub fn new() -> Self {
        Self::default()
    }

    /// Reemplaza el receptor de eventos (por ejemplo, tras recargar la UI).
    pub fn set_sink(&self, sink: Option<EventSink>) {
        self.shared.lock().unwrap().sink = sink;
    }

    /// Estado de todas las ejecuciones conocidas.
    pub fn list(&self) -> Vec<RunInfo> {
        let shared = self.shared.lock().unwrap();
        shared
            .runs
            .iter()
            .map(|(k, r)| RunInfo { key: k.clone(), status: r.status.clone(), pid: r.pid, started_ms: r.started_ms })
            .collect()
    }

    pub fn status(&self, key: &str) -> Option<Status> {
        self.shared.lock().unwrap().runs.get(key).map(|r| r.status.clone())
    }

    /// Últimas líneas de log de la ejecución.
    pub fn logs(&self, key: &str) -> Vec<LogLine> {
        self.shared.lock().unwrap().runs.get(key).map(|r| r.logs.iter().cloned().collect()).unwrap_or_default()
    }

    /// PIDs del grupo de procesos (solo Windows).
    #[cfg(windows)]
    pub fn pids(&self, key: &str) -> Vec<u32> {
        let job = self.shared.lock().unwrap().runs.get(key).and_then(|r| r.job.clone());
        job.and_then(|j| j.pids().ok()).unwrap_or_default()
    }

    fn log(&self, key: &str, stream: Stream, text: String) {
        let mut shared = self.shared.lock().unwrap();
        let Shared { runs, sink } = &mut *shared;
        let Some(run) = runs.get_mut(key) else { return };
        let line = LogLine { seq: run.next_seq, ts: now_ms(), stream, text };
        run.next_seq += 1;
        if run.logs.len() == LOG_CAPACITY {
            run.logs.pop_front();
        }
        run.logs.push_back(line.clone());
        if let Some(sink) = sink {
            sink(Event::Log { key: key.to_string(), line });
        }
    }

    fn set_status(&self, key: &str, status: Status) {
        let mut shared = self.shared.lock().unwrap();
        let Shared { runs, sink } = &mut *shared;
        let Some(run) = runs.get_mut(key) else { return };
        if run.status == status {
            return;
        }
        run.status = status.clone();
        if let Some(sink) = sink {
            sink(Event::Status { key: key.to_string(), status, pid: run.pid });
        }
    }

    /// Arranca el servicio. Falla si ya hay una ejecución activa con esa clave.
    /// Una ejecución anterior terminada se reemplaza (sus logs se descartan).
    pub fn start(&self, key: &str, spec: ServiceSpec) -> Result<(), String> {
        {
            let mut shared = self.shared.lock().unwrap();
            if shared.runs.get(key).is_some_and(|r| r.status.is_active()) {
                return Err(format!("{key} ya está en ejecución"));
            }
            shared.runs.insert(
                key.to_string(),
                Run {
                    status: Status::Running,
                    pid: None,
                    started_ms: now_ms(),
                    logs: VecDeque::new(),
                    next_seq: 0,
                    stop_requested: false,
                    timed_out: false,
                    #[cfg(windows)]
                    job: None,
                    #[cfg(not(windows))]
                    child_pid: None,
                },
            );
        }
        let cmdline = std::iter::once(spec.program.as_str()).chain(spec.args.iter().map(String::as_str)).collect::<Vec<_>>().join(" ");
        self.log(key, Stream::System, format!("$ {cmdline}"));

        match self.spawn(key, &spec) {
            Ok(child) => {
                self.set_status(key, Status::Running);
                self.watch(key.to_string(), child, spec);
                Ok(())
            }
            Err(error) => {
                self.log(key, Stream::System, error.clone());
                self.set_status(key, Status::Failed { error: error.clone() });
                Err(error)
            }
        }
    }

    fn spawn(&self, key: &str, spec: &ServiceSpec) -> Result<Child, String> {
        if let Some(port) = spec.port {
            if port_open(port) {
                return Err(format!("el puerto {port} ya está en uso"));
            }
        }
        if let Some(cwd) = &spec.cwd {
            if !cwd.is_dir() {
                return Err(format!("la carpeta no existe: {}", cwd.display()));
            }
        }
        let mut cmd = Command::new(&spec.program);
        cmd.args(&spec.args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        if let Some(cwd) = &spec.cwd {
            cmd.current_dir(cwd);
        }
        for (k, v) in &spec.env {
            cmd.env(k, v);
        }

        #[cfg(windows)]
        {
            use std::os::windows::io::AsRawHandle;
            use std::os::windows::process::CommandExt;
            const CREATE_SUSPENDED: u32 = 0x0000_0004;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            let job = Arc::new(crate::job::Job::new()?);
            cmd.creation_flags(CREATE_SUSPENDED | CREATE_NO_WINDOW);
            let mut child = cmd.spawn().map_err(|e| format!("no se pudo iniciar {}: {e}", spec.program))?;
            let ready = job.assign(child.as_raw_handle()).and_then(|_| crate::job::resume_process(child.id()));
            if let Err(e) = ready {
                let _ = child.kill();
                let _ = child.wait();
                return Err(e);
            }
            let mut shared = self.shared.lock().unwrap();
            if let Some(run) = shared.runs.get_mut(key) {
                run.pid = Some(child.id());
                run.job = Some(job);
            }
            Ok(child)
        }
        #[cfg(not(windows))]
        {
            let child = cmd.spawn().map_err(|e| format!("no se pudo iniciar {}: {e}", spec.program))?;
            let mut shared = self.shared.lock().unwrap();
            if let Some(run) = shared.runs.get_mut(key) {
                run.pid = Some(child.id());
                run.child_pid = Some(child.id());
            }
            Ok(child)
        }
    }

    /// Hilos de lectura, espera, timeout y puerto.
    fn watch(&self, key: String, mut child: Child, spec: ServiceSpec) {
        let readers: Vec<_> = [
            child.stdout.take().map(|s| (Box::new(s) as Box<dyn Read + Send>, Stream::Stdout)),
            child.stderr.take().map(|s| (Box::new(s) as Box<dyn Read + Send>, Stream::Stderr)),
        ]
        .into_iter()
        .flatten()
        .map(|(pipe, stream)| {
            let sup = self.clone();
            let key = key.clone();
            thread::spawn(move || {
                let mut reader = BufReader::new(pipe);
                let mut buf = Vec::new();
                loop {
                    buf.clear();
                    match reader.read_until(b'\n', &mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(_) => {
                            let text = strip_ansi(String::from_utf8_lossy(&buf).trim_end_matches(['\n', '\r']));
                            sup.log(&key, stream, text);
                        }
                    }
                }
            })
        })
        .collect();

        if let Some(limit) = spec.timeout {
            let sup = self.clone();
            let key = key.clone();
            thread::spawn(move || {
                let deadline = Instant::now() + limit;
                while Instant::now() < deadline {
                    if !sup.status(&key).is_some_and(|s| s.is_active()) {
                        return;
                    }
                    thread::sleep(Duration::from_millis(100));
                }
                if sup.status(&key).is_some_and(|s| s.is_active()) {
                    if let Some(run) = sup.shared.lock().unwrap().runs.get_mut(&key) {
                        run.timed_out = true;
                    }
                    sup.log(&key, Stream::System, format!("límite de tiempo ({} s) alcanzado", limit.as_secs()));
                    sup.terminate(&key);
                }
            });
        }

        if let Some(port) = spec.port {
            let sup = self.clone();
            let key = key.clone();
            thread::spawn(move || loop {
                match sup.status(&key) {
                    Some(Status::Running) => {
                        if port_open(port) {
                            sup.log(&key, Stream::System, format!("puerto {port} listo"));
                            sup.set_status(&key, Status::Ready);
                            return;
                        }
                    }
                    _ => return,
                }
                thread::sleep(Duration::from_millis(500));
            });
        }

        let sup = self.clone();
        thread::spawn(move || {
            let code = child.wait().ok().and_then(|s| s.code());
            // Si el proceso principal salió pero dejó descendientes, el servicio terminó:
            // se cierra el grupo para no dejar huérfanos.
            let confirmed = sup.terminate_and_confirm(&key);
            for r in readers {
                let _ = r.join();
            }
            let (stop_requested, timed_out) = {
                let shared = sup.shared.lock().unwrap();
                shared.runs.get(&key).map(|r| (r.stop_requested, r.timed_out)).unwrap_or((false, false))
            };
            let status = if timed_out {
                Status::TimedOut { confirmed }
            } else if stop_requested {
                Status::Stopped { confirmed }
            } else {
                Status::Exited { code }
            };
            let msg = match &status {
                Status::TimedOut { confirmed: true } | Status::Stopped { confirmed: true } => {
                    "detenido; el grupo de procesos quedó vacío".to_string()
                }
                Status::TimedOut { confirmed: false } | Status::Stopped { confirmed: false } => {
                    "no se pudo confirmar que todos los procesos terminaron".to_string()
                }
                _ => format!("salió con código {}", code.map(|c| c.to_string()).unwrap_or_else(|| "desconocido".into())),
            };
            sup.log(&key, Stream::System, msg);
            sup.set_status(&key, status);
        });
    }

    /// Termina el grupo de procesos sin esperar.
    fn terminate(&self, key: &str) {
        #[cfg(windows)]
        {
            let job = self.shared.lock().unwrap().runs.get(key).and_then(|r| r.job.clone());
            if let Some(job) = job {
                let _ = job.terminate(1);
            }
        }
        #[cfg(not(windows))]
        {
            let pid = self.shared.lock().unwrap().runs.get(key).and_then(|r| r.child_pid);
            if let Some(pid) = pid {
                let _ = Command::new("kill").arg(pid.to_string()).status();
            }
        }
    }

    /// Termina lo que quede en el grupo y espera a que quede vacío.
    fn terminate_and_confirm(&self, key: &str) -> bool {
        #[cfg(windows)]
        {
            let job = self.shared.lock().unwrap().runs.get(key).and_then(|r| r.job.clone());
            let Some(job) = job else { return true };
            if job.active_processes().map(|n| n > 0).unwrap_or(true) {
                let _ = job.terminate(1);
            }
            let start = Instant::now();
            while start.elapsed() < CONFIRM_WAIT {
                if job.active_processes() == Ok(0) {
                    return true;
                }
                thread::sleep(Duration::from_millis(50));
            }
            false
        }
        #[cfg(not(windows))]
        {
            let _ = key;
            let _ = CONFIRM_WAIT;
            true
        }
    }

    /// Detiene el servicio. El estado final llega como evento (`Stopped`).
    pub fn stop(&self, key: &str) -> Result<(), String> {
        {
            let mut shared = self.shared.lock().unwrap();
            let run = shared.runs.get_mut(key).ok_or_else(|| format!("{key} no existe"))?;
            if !run.status.is_active() {
                return Ok(());
            }
            run.stop_requested = true;
        }
        self.log(key, Stream::System, "deteniendo…".into());
        self.set_status(key, Status::Stopping);
        self.terminate(key);
        Ok(())
    }

    /// Detiene todo (al cerrar la app). Con `KILL_ON_JOB_CLOSE` esto también ocurre si Rascal se cae.
    pub fn stop_all(&self) {
        let keys: Vec<String> = self.list().into_iter().filter(|r| r.status.is_active()).map(|r| r.key).collect();
        for key in keys {
            let _ = self.stop(&key);
        }
    }

    /// Olvida una ejecución terminada.
    pub fn forget(&self, key: &str) {
        let mut shared = self.shared.lock().unwrap();
        if shared.runs.get(key).is_some_and(|r| !r.status.is_active()) {
            shared.runs.remove(key);
        }
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use crate::job::process_alive;

    fn cmd(script: &str) -> ServiceSpec {
        ServiceSpec {
            program: "cmd.exe".into(),
            args: vec!["/C".into(), script.into()],
            cwd: None,
            env: vec![],
            timeout: None,
            port: None,
        }
    }

    fn wait_until(timeout: Duration, mut f: impl FnMut() -> bool) -> bool {
        let start = Instant::now();
        while start.elapsed() < timeout {
            if f() {
                return true;
            }
            thread::sleep(Duration::from_millis(50));
        }
        false
    }

    fn final_status(sup: &Supervisor, key: &str) -> Status {
        assert!(wait_until(Duration::from_secs(20), || sup.status(key).is_some_and(|s| !s.is_active())), "no terminó");
        sup.status(key).unwrap()
    }

    #[test]
    fn captures_stdout_stderr_and_exit_code() {
        let sup = Supervisor::new();
        let events = Arc::new(Mutex::new(Vec::new()));
        let ev = Arc::clone(&events);
        sup.set_sink(Some(Box::new(move |e| ev.lock().unwrap().push(e))));
        sup.start("t/echo", cmd("echo hola-\x1b[32mverde\x1b[0m & echo error-1>&2 & exit 3")).unwrap();
        assert_eq!(final_status(&sup, "t/echo"), Status::Exited { code: Some(3) });
        let logs = sup.logs("t/echo");
        assert!(logs.iter().any(|l| l.stream == Stream::Stdout && l.text.trim() == "hola-verde"), "{logs:?}");
        assert!(logs.iter().any(|l| l.stream == Stream::Stderr && l.text.trim() == "error-1"), "{logs:?}");
        let ev = events.lock().unwrap();
        assert!(ev.iter().any(|e| matches!(e, Event::Status { status: Status::Exited { code: Some(3) }, .. })));
    }

    #[test]
    fn stop_kills_whole_process_tree() {
        let sup = Supervisor::new();
        // cmd.exe (hijo) lanza ping.exe (nieto).
        sup.start("t/tree", cmd("ping -n 60 127.0.0.1 >nul")).unwrap();
        assert!(wait_until(Duration::from_secs(10), || sup.pids("t/tree").len() >= 2), "el nieto no apareció en el Job");
        let pids = sup.pids("t/tree");
        sup.stop("t/tree").unwrap();
        assert_eq!(final_status(&sup, "t/tree"), Status::Stopped { confirmed: true });
        for pid in pids {
            assert!(!process_alive(pid), "el proceso {pid} sigue vivo");
        }
    }

    #[test]
    fn timeout_stops_and_confirms() {
        let sup = Supervisor::new();
        let mut spec = cmd("ping -n 60 127.0.0.1 >nul");
        spec.timeout = Some(Duration::from_secs(1));
        sup.start("t/timeout", spec).unwrap();
        assert_eq!(final_status(&sup, "t/timeout"), Status::TimedOut { confirmed: true });
    }

    #[test]
    fn main_exit_cleans_up_orphans() {
        let sup = Supervisor::new();
        // `start /b` deja ping corriendo; cmd espera ~1 s (para poder ver los PIDs) y sale.
        sup.start("t/orphan", cmd("start /b ping -n 60 127.0.0.1 >nul & ping -n 2 127.0.0.1 >nul & exit 0")).unwrap();
        let mut seen = vec![];
        wait_until(Duration::from_secs(5), || {
            seen = sup.pids("t/orphan");
            seen.len() >= 2
        });
        assert!(seen.len() >= 2, "no se vio el nieto en el Job: {seen:?}");
        assert!(matches!(final_status(&sup, "t/orphan"), Status::Exited { .. }));
        for pid in seen {
            assert!(!process_alive(pid), "huérfano {pid} sigue vivo");
        }
    }

    #[test]
    fn dropping_supervisor_kills_processes() {
        let pids = {
            let sup = Supervisor::new();
            sup.start("t/drop", cmd("ping -n 60 127.0.0.1 >nul")).unwrap();
            assert!(wait_until(Duration::from_secs(10), || sup.pids("t/drop").len() >= 2));
            let pids = sup.pids("t/drop");
            // Simula la caída de Rascal: se suelta el Job sin detener nada.
            sup.shared.lock().unwrap().runs.get_mut("t/drop").unwrap().job = None;
            pids
        };
        assert!(wait_until(Duration::from_secs(5), || pids.iter().all(|&p| !process_alive(p))), "quedaron procesos vivos");
    }

    #[test]
    fn port_in_use_fails_and_port_ready_is_detected() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let busy = listener.local_addr().unwrap().port();
        let sup = Supervisor::new();
        let mut spec = cmd("echo nunca");
        spec.port = Some(busy);
        assert!(sup.start("t/busy", spec).unwrap_err().contains("en uso"));
        drop(listener);

        // Un servicio que abre el puerto: PowerShell con un TcpListener.
        let free = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let script = format!(
            "$l=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,{free}); $l.Start(); Start-Sleep 30"
        );
        let spec = ServiceSpec {
            program: "powershell.exe".into(),
            args: vec!["-NoProfile".into(), "-Command".into(), script],
            cwd: None,
            env: vec![],
            timeout: None,
            port: Some(free),
        };
        sup.start("t/port", spec).unwrap();
        assert!(wait_until(Duration::from_secs(20), || sup.status("t/port") == Some(Status::Ready)), "{:?}", sup.logs("t/port"));
        sup.stop("t/port").unwrap();
        assert_eq!(final_status(&sup, "t/port"), Status::Stopped { confirmed: true });
    }

    #[test]
    fn strip_ansi_removes_csi_and_osc() {
        assert_eq!(strip_ansi("\x1b[1;32mok\x1b[0m\r"), "ok");
        assert_eq!(strip_ansi("\x1b]0;título\x07texto"), "texto");
    }
}
