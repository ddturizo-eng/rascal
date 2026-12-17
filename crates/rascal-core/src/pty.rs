//! Terminales PTY reales (ConPTY en Windows) con `portable-pty`.
//!
//! Cada sesión guarda su salida reciente en un búfer circular. La UI se conecta con
//! [`PtyManager::attach`]: recibe primero ese búfer y luego la salida en vivo, sin huecos
//! ni duplicados. Así una ventana recargada puede reconectarse a un shell que sigue vivo.
//! Una sesión puede tener una clave estable (el id del panel) para encontrarla de nuevo.
//! El scrollback que se guarda en disco no sale de aquí: lo serializa xterm en la UI.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};

pub type PtyId = u32;

/// Recibe cada bloque de salida.
pub type DataSink = Box<dyn Fn(&[u8]) + Send>;
/// Recibe el código de salida una vez.
pub type ExitSink = Box<dyn FnOnce(Option<u32>) + Send>;

/// Tamaño del búfer de salida por sesión. Es lo que se repite al reconectar.
pub const RING_CAPACITY: usize = 1024 * 1024;

#[derive(Debug)]
pub struct PtyError(pub String);

impl std::fmt::Display for PtyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for PtyError {}

fn err<E: std::fmt::Display>(context: &str) -> impl FnOnce(E) -> PtyError + '_ {
    move |e| PtyError(format!("{context}: {e}"))
}

fn missing(id: PtyId) -> PtyError {
    PtyError(format!("sesión {id} no existe"))
}

/// Qué lanzar en la terminal. Ver [`crate::shell::Shell`] para los shells conocidos.
pub struct SpawnOptions {
    pub program: String,
    pub args: Vec<String>,
    pub cwd: Option<PathBuf>,
    pub cols: u16,
    pub rows: u16,
}

impl SpawnOptions {
    /// Shell por defecto con los ajustes de Rascal.
    pub fn default_shell(cols: u16, rows: u16, cwd: Option<PathBuf>) -> Self {
        crate::shell::Shell::Default.into_options(cols, rows, cwd)
    }
}

/// Búfer de bytes con tope. Al recortar, empieza en un salto de línea para no
/// dejar medio carácter UTF-8 ni media secuencia de escape al principio.
struct Ring {
    buf: Vec<u8>,
    cap: usize,
}

impl Ring {
    fn new(cap: usize, preload: Vec<u8>) -> Self {
        let mut ring = Self { buf: preload, cap };
        ring.trim();
        ring
    }

    fn push(&mut self, data: &[u8]) {
        self.buf.extend_from_slice(data);
        // Se recorta con holgura para no mover memoria en cada bloque.
        if self.buf.len() > self.cap + self.cap / 4 {
            self.trim();
        }
    }

    fn trim(&mut self) {
        if self.buf.len() <= self.cap {
            return;
        }
        let mut cut = self.buf.len() - self.cap;
        if let Some(nl) = self.buf[cut..].iter().take(4096).position(|&b| b == b'\n') {
            cut += nl + 1;
        }
        self.buf.drain(..cut);
    }
}

struct Output {
    ring: Ring,
    data: Option<DataSink>,
    exit_sink: Option<ExitSink>,
    /// `Some` cuando el proceso ya terminó.
    exit: Option<Option<u32>>,
}

struct Live {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

struct Entry {
    key: Option<String>,
    output: Arc<Mutex<Output>>,
    /// `None` cuando el proceso terminó. La entrada sigue para reconectar y leer el final.
    live: Option<Live>,
}

/// Registro de sesiones PTY. Seguro para usar desde varios hilos.
#[derive(Default)]
pub struct PtyManager {
    next_id: AtomicU32,
    entries: Arc<Mutex<HashMap<PtyId, Entry>>>,
}

impl PtyManager {
    pub fn new() -> Self {
        Self::default()
    }

    /// Lanza un proceso en un PTY nuevo. `preload` entra al búfer antes de la salida del
    /// proceso (por ejemplo, el scrollback de una ejecución anterior).
    /// La salida se acumula hasta que alguien llama a [`attach`](Self::attach).
    pub fn spawn(&self, key: Option<String>, opts: SpawnOptions, preload: Vec<u8>) -> Result<PtyId, PtyError> {
        if let Some(k) = &key {
            if self.find(k).is_some() {
                return Err(PtyError(format!("ya existe una sesión con clave {k}")));
            }
        }
        let pair = native_pty_system()
            .openpty(PtySize { rows: opts.rows.max(1), cols: opts.cols.max(1), pixel_width: 0, pixel_height: 0 })
            .map_err(err("openpty"))?;

        let mut cmd = CommandBuilder::new(&opts.program);
        cmd.args(&opts.args);
        if let Some(cwd) = &opts.cwd {
            if !cwd.is_dir() {
                return Err(PtyError(format!("la carpeta no existe: {}", cwd.display())));
            }
            cmd.cwd(cwd);
        }
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env("TERM_PROGRAM", "Rascal");

        let mut child = pair.slave.spawn_command(cmd).map_err(err("spawn"))?;
        drop(pair.slave);
        let killer = child.clone_killer();

        let mut reader = pair.master.try_clone_reader().map_err(err("reader"))?;
        let writer = pair.master.take_writer().map_err(err("writer"))?;

        let output = Arc::new(Mutex::new(Output {
            ring: Ring::new(RING_CAPACITY, preload),
            data: None,
            exit_sink: None,
            exit: None,
        }));

        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        self.entries.lock().unwrap().insert(
            id,
            Entry { key, output: Arc::clone(&output), live: Some(Live { master: pair.master, writer, killer }) },
        );

        // Hilo lector: guarda y entrega bytes hasta EOF. El bloqueo de `output` ordena
        // la salida en vivo respecto al búfer que recibe quien se conecta.
        let out = Arc::clone(&output);
        let reader_thread = thread::Builder::new()
            .name(format!("pty-{id}-reader"))
            .spawn(move || {
                let mut buf = [0u8; 16 * 1024];
                loop {
                    match reader.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            let mut o = out.lock().unwrap();
                            o.ring.push(&buf[..n]);
                            if let Some(sink) = &o.data {
                                sink(&buf[..n]);
                            }
                        }
                    }
                }
            })
            .map_err(err("thread"))?;

        // Hilo de espera: cuando el hijo sale, se suelta el master. Eso cierra el
        // pseudoconsole (ConPTY no da EOF al lector hasta entonces). Se espera al lector
        // para entregar toda la salida antes de avisar del fin.
        let entries = Arc::clone(&self.entries);
        thread::Builder::new()
            .name(format!("pty-{id}-waiter"))
            .spawn(move || {
                let code = child.wait().ok().map(|status| status.exit_code());
                let live = entries.lock().unwrap().get_mut(&id).and_then(|e| e.live.take());
                drop(live);
                let _ = reader_thread.join();
                let sink = {
                    let mut o = output.lock().unwrap();
                    o.exit = Some(code);
                    o.exit_sink.take()
                };
                if let Some(sink) = sink {
                    sink(code);
                }
            })
            .map_err(err("thread"))?;

        Ok(id)
    }

    /// Conecta (o reconecta) una UI. Devuelve la salida acumulada; lo que llegue después
    /// va a `data`. Si el proceso ya terminó, `exit` se llama enseguida.
    /// Una conexión anterior queda reemplazada.
    pub fn attach(&self, id: PtyId, data: DataSink, exit: ExitSink) -> Result<Vec<u8>, PtyError> {
        let output = self.output(id)?;
        let (snapshot, finished) = {
            let mut o = output.lock().unwrap();
            o.data = Some(data);
            match o.exit {
                Some(code) => (o.ring.buf.clone(), Some(code)),
                None => {
                    o.exit_sink = Some(exit);
                    return Ok(o.ring.buf.clone());
                }
            }
        };
        if let Some(code) = finished {
            exit(code);
        }
        Ok(snapshot)
    }

    /// Suelta todas las conexiones de UI (por ejemplo, al recargar la ventana).
    /// La salida sigue en el búfer y el código de salida queda guardado para el próximo `attach`.
    pub fn detach_all(&self) {
        let outputs: Vec<Arc<Mutex<Output>>> =
            self.entries.lock().unwrap().values().map(|e| Arc::clone(&e.output)).collect();
        for o in outputs {
            let mut o = o.lock().unwrap();
            o.data = None;
            o.exit_sink = None;
        }
    }

    /// Sesión con esa clave, viva o terminada.
    pub fn find(&self, key: &str) -> Option<PtyId> {
        let entries = self.entries.lock().unwrap();
        entries.iter().find(|(_, e)| e.key.as_deref() == Some(key)).map(|(id, _)| *id)
    }

    pub fn is_running(&self, id: PtyId) -> bool {
        self.entries.lock().unwrap().get(&id).is_some_and(|e| e.live.is_some())
    }

    pub fn write(&self, id: PtyId, data: &[u8]) -> Result<(), PtyError> {
        let mut entries = self.entries.lock().unwrap();
        let live = entries.get_mut(&id).and_then(|e| e.live.as_mut()).ok_or_else(|| missing(id))?;
        live.writer.write_all(data).map_err(err("write"))?;
        live.writer.flush().map_err(err("flush"))
    }

    pub fn resize(&self, id: PtyId, cols: u16, rows: u16) -> Result<(), PtyError> {
        let entries = self.entries.lock().unwrap();
        let live = entries.get(&id).and_then(|e| e.live.as_ref()).ok_or_else(|| missing(id))?;
        live.master
            .resize(PtySize { rows: rows.max(1), cols: cols.max(1), pixel_width: 0, pixel_height: 0 })
            .map_err(err("resize"))
    }

    /// Termina el proceso. La entrada queda hasta [`close`](Self::close).
    pub fn kill(&self, id: PtyId) -> Result<(), PtyError> {
        let mut entries = self.entries.lock().unwrap();
        let Some(live) = entries.get_mut(&id).and_then(|e| e.live.as_mut()) else { return Ok(()) };
        let result = live.killer.kill();
        // portable-pty 0.9 en Windows invierte el resultado de TerminateProcess:
        // devuelve Err cuando el proceso SÍ terminó. El hilo de espera confirma el fin.
        #[cfg(windows)]
        {
            let _ = result;
            Ok(())
        }
        #[cfg(not(windows))]
        result.map_err(err("kill"))
    }

    /// Termina el proceso y olvida la sesión y su búfer.
    pub fn close(&self, id: PtyId) -> Result<(), PtyError> {
        self.kill(id)?;
        self.entries.lock().unwrap().remove(&id);
        Ok(())
    }

    pub fn kill_all(&self) {
        let mut entries = self.entries.lock().unwrap();
        for live in entries.values_mut().filter_map(|e| e.live.as_mut()) {
            let _ = live.killer.kill();
        }
    }

    /// Procesos vivos.
    pub fn running(&self) -> usize {
        self.entries.lock().unwrap().values().filter(|e| e.live.is_some()).count()
    }

    fn output(&self, id: PtyId) -> Result<Arc<Mutex<Output>>, PtyError> {
        let entries = self.entries.lock().unwrap();
        entries.get(&id).map(|e| Arc::clone(&e.output)).ok_or_else(|| missing(id))
    }
}

impl Drop for PtyManager {
    fn drop(&mut self) {
        self.kill_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shell::{Shell, TAB_HANDLER_NAME};
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    fn echo(text: &str) -> SpawnOptions {
        #[cfg(windows)]
        let (program, args) = ("cmd.exe", vec!["/C".to_string(), format!("echo {text}")]);
        #[cfg(not(windows))]
        let (program, args) = ("/bin/sh", vec!["-c".to_string(), format!("echo {text}")]);
        SpawnOptions { program: program.into(), args, cwd: None, cols: 80, rows: 24 }
    }

    /// Conecta y devuelve (salida total compartida, receptor del código de salida).
    fn attach_collect(mgr: &PtyManager, id: PtyId) -> (Arc<Mutex<Vec<u8>>>, mpsc::Receiver<Option<u32>>) {
        let out = Arc::new(Mutex::new(Vec::new()));
        let out2 = Arc::clone(&out);
        let (tx, rx) = mpsc::channel();
        let snapshot = mgr
            .attach(id, Box::new(move |d| out2.lock().unwrap().extend_from_slice(d)), Box::new(move |c| tx.send(c).unwrap()))
            .expect("attach");
        out.lock().unwrap().splice(0..0, snapshot);
        (out, rx)
    }

    fn wait_for(out: &Mutex<Vec<u8>>, needle: &str, timeout: Duration) -> String {
        let start = Instant::now();
        loop {
            let text = String::from_utf8_lossy(&out.lock().unwrap()).to_string();
            if text.contains(needle) || start.elapsed() > timeout {
                return text;
            }
            thread::sleep(Duration::from_millis(100));
        }
    }

    #[test]
    fn runs_command_and_reports_exit() {
        let mgr = PtyManager::new();
        let id = mgr.spawn(None, echo("rascal-pty-ok"), vec![]).expect("spawn");
        let (out, rx) = attach_collect(&mgr, id);
        let code = rx.recv_timeout(Duration::from_secs(20)).expect("exit callback");
        let text = String::from_utf8_lossy(&out.lock().unwrap()).to_string();
        assert!(text.contains("rascal-pty-ok"), "salida: {text:?}");
        assert_eq!(code, Some(0));
        assert_eq!(mgr.running(), 0);
    }

    #[test]
    fn reattach_replays_output_and_exit() {
        let mgr = PtyManager::new();
        let id = mgr.spawn(Some("panel-a".into()), echo("antes-de-recargar"), b"historial\r\n".to_vec()).expect("spawn");
        let (_, rx) = attach_collect(&mgr, id);
        rx.recv_timeout(Duration::from_secs(20)).expect("exit");
        // Segunda conexión, como una ventana recargada.
        assert_eq!(mgr.find("panel-a"), Some(id));
        let (out, rx) = attach_collect(&mgr, id);
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)).expect("exit replay"), Some(0));
        let text = String::from_utf8_lossy(&out.lock().unwrap()).to_string();
        assert!(text.starts_with("historial\r\n"), "salida: {text:?}");
        assert!(text.contains("antes-de-recargar"), "salida: {text:?}");
        mgr.close(id).unwrap();
        assert_eq!(mgr.find("panel-a"), None);
    }

    #[test]
    fn duplicate_key_is_rejected() {
        let mgr = PtyManager::new();
        let id = mgr.spawn(Some("k".into()), echo("uno"), vec![]).expect("spawn");
        assert!(mgr.spawn(Some("k".into()), echo("dos"), vec![]).is_err());
        mgr.close(id).unwrap();
    }

    #[test]
    fn missing_cwd_is_an_error() {
        let mut opts = echo("x");
        opts.cwd = Some(PathBuf::from("Z:/no/existe/rascal"));
        assert!(PtyManager::new().spawn(None, opts, vec![]).is_err());
    }

    #[test]
    fn ring_trims_at_line_start() {
        let mut ring = Ring::new(10, vec![]);
        ring.push(b"aaaa\nbbbb\ncccc\nd");
        ring.trim();
        assert_eq!(ring.buf, b"cccc\nd");
    }

    #[test]
    fn kill_stops_interactive_shell() {
        let mgr = PtyManager::new();
        let id = mgr.spawn(None, SpawnOptions::default_shell(80, 24, None), vec![]).expect("spawn");
        let (_, rx) = attach_collect(&mgr, id);
        mgr.write(id, b"echo hola\r").expect("write");
        mgr.resize(id, 120, 40).expect("resize");
        mgr.kill(id).expect("kill");
        rx.recv_timeout(Duration::from_secs(20)).expect("exit after kill");
        assert_eq!(mgr.running(), 0);
    }

    #[test]
    fn cwd_is_applied() {
        let dir = std::env::temp_dir();
        let mgr = PtyManager::new();
        #[cfg(windows)]
        let opts = SpawnOptions { program: "cmd.exe".into(), args: vec!["/C".into(), "cd".into()], cwd: Some(dir.clone()), cols: 200, rows: 24 };
        #[cfg(not(windows))]
        let opts = SpawnOptions { program: "/bin/sh".into(), args: vec!["-c".into(), "pwd".into()], cwd: Some(dir.clone()), cols: 200, rows: 24 };
        let id = mgr.spawn(None, opts, vec![]).expect("spawn");
        let (out, rx) = attach_collect(&mgr, id);
        rx.recv_timeout(Duration::from_secs(20)).expect("exit");
        let text = String::from_utf8_lossy(&out.lock().unwrap()).to_lowercase();
        let want = dir.to_string_lossy().trim_end_matches(['\\', '/']).to_lowercase();
        assert!(text.contains(&want), "esperaba {want:?} en {text:?}");
    }

    /// El atajo Tab de Rascal queda registrado en PowerShell sin tocar el perfil.
    #[cfg(windows)]
    #[test]
    fn powershell_gets_rascal_tab_handler() {
        let mgr = PtyManager::new();
        let id = mgr.spawn(None, Shell::Default.into_options(200, 40, None), vec![]).expect("spawn");
        let (out, rx) = attach_collect(&mgr, id);
        let probe = "(Get-PSReadLineKeyHandler -Chord Tab).Function + '-ok'\r";
        // Esperar el prompt antes de escribir.
        wait_for(&out, ">", Duration::from_secs(20));
        mgr.write(id, probe.as_bytes()).unwrap();
        let text = wait_for(&out, &format!("{TAB_HANDLER_NAME}-ok"), Duration::from_secs(20));
        mgr.kill(id).unwrap();
        let _ = rx.recv_timeout(Duration::from_secs(20));
        assert!(text.contains(&format!("{TAB_HANDLER_NAME}-ok")), "salida: {text:?}");
    }

    /// Tab acepta la predicción si la hay; si no, autocompleta como antes.
    #[cfg(windows)]
    #[test]
    fn powershell_tab_accepts_prediction_or_completes() {
        let mgr = PtyManager::new();
        let id = mgr.spawn(None, Shell::Default.into_options(200, 40, None), vec![]).expect("spawn");
        let (out, rx) = attach_collect(&mgr, id);
        wait_for(&out, ">", Duration::from_secs(20));
        let send = |s: &str| {
            mgr.write(id, s.as_bytes()).unwrap();
            thread::sleep(Duration::from_millis(400));
        };
        // Historial solo en memoria: la prueba no escribe en el historial del usuario.
        send("Set-PSReadLineOption -HistorySaveStyle SaveNothing -PredictionSource History -PredictionViewStyle InlineView\r");
        send("echo rascal-pred-$(40+2)\r");
        wait_for(&out, "rascal-pred-42", Duration::from_secs(20));
        // Con sugerencia: Tab la acepta y se ejecuta de nuevo. Con la máquina cargada la
        // predicción tarda en pintarse: se espera a verla (`ed-$(` aparece una segunda vez).
        send("echo rascal-pr");
        let start = Instant::now();
        while String::from_utf8_lossy(&out.lock().unwrap()).matches("ed-$(").count() < 2 && start.elapsed() < Duration::from_secs(20) {
            thread::sleep(Duration::from_millis(100));
        }
        send("\t");
        send("\r");
        // Sin sugerencia: Tab completa el nombre del cmdlet.
        send("Write-Outp");
        send("\t");
        send(" rascal-fb-$(1+1)\r");
        let text = wait_for(&out, "rascal-fb-2", Duration::from_secs(20));
        mgr.kill(id).unwrap();
        let _ = rx.recv_timeout(Duration::from_secs(20));
        assert_eq!(text.matches("rascal-pred-42").count(), 2, "salida: {text:?}");
        assert!(text.contains("rascal-fb-2"), "salida: {text:?}");
    }
}
