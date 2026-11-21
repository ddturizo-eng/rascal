//! Terminales PTY reales (ConPTY en Windows) con `portable-pty`.
//!
//! Cada sesión tiene un hilo lector que entrega bytes crudos al callback `on_data`
//! y avisa con `on_exit` cuando el proceso termina. La UI decodifica UTF-8.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};

pub type PtyId = u32;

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

/// Qué lanzar en la terminal.
pub struct SpawnOptions {
    pub program: String,
    pub args: Vec<String>,
    pub cwd: Option<PathBuf>,
    pub cols: u16,
    pub rows: u16,
}

impl SpawnOptions {
    /// Shell por defecto: PowerShell 7 si existe, si no Windows PowerShell; `$SHELL` en Unix.
    pub fn default_shell(cols: u16, rows: u16, cwd: Option<PathBuf>) -> Self {
        #[cfg(windows)]
        let program = if which("pwsh.exe") { "pwsh.exe" } else { "powershell.exe" }.to_string();
        #[cfg(not(windows))]
        let program = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into());
        #[cfg(windows)]
        let args = vec!["-NoLogo".to_string()];
        #[cfg(not(windows))]
        let args = vec!["-l".to_string()];
        Self { program, args, cwd, cols, rows }
    }
}

#[cfg(windows)]
fn which(exe: &str) -> bool {
    std::env::var_os("PATH")
        .map(|paths| std::env::split_paths(&paths).any(|p| p.join(exe).is_file()))
        .unwrap_or(false)
}

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

/// Registro de sesiones PTY. Seguro para usar desde varios hilos.
#[derive(Default)]
pub struct PtyManager {
    next_id: AtomicU32,
    sessions: Arc<Mutex<HashMap<PtyId, Session>>>,
}

impl PtyManager {
    pub fn new() -> Self {
        Self::default()
    }

    /// Lanza un proceso en un PTY nuevo.
    /// `on_data` recibe la salida en bloques; `on_exit` se llama una vez con el código de salida.
    pub fn spawn<D, E>(&self, opts: SpawnOptions, on_data: D, on_exit: E) -> Result<PtyId, PtyError>
    where
        D: Fn(Vec<u8>) + Send + 'static,
        E: FnOnce(Option<u32>) + Send + 'static,
    {
        let pair = native_pty_system()
            .openpty(PtySize { rows: opts.rows.max(1), cols: opts.cols.max(1), pixel_width: 0, pixel_height: 0 })
            .map_err(err("openpty"))?;

        let mut cmd = CommandBuilder::new(&opts.program);
        cmd.args(&opts.args);
        if let Some(cwd) = &opts.cwd {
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

        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        self.sessions
            .lock()
            .unwrap()
            .insert(id, Session { master: pair.master, writer, killer });

        // Hilo lector: entrega bytes hasta EOF.
        let reader_thread = thread::Builder::new()
            .name(format!("pty-{id}-reader"))
            .spawn(move || {
                let mut buf = [0u8; 16 * 1024];
                loop {
                    match reader.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => on_data(buf[..n].to_vec()),
                    }
                }
            })
            .map_err(err("thread"))?;

        // Hilo de espera: cuando el hijo sale, se retira la sesión. Soltar el master
        // cierra el pseudoconsole (ConPTY no da EOF al lector hasta entonces).
        // Se espera al lector para entregar toda la salida antes de avisar del fin.
        let sessions = Arc::clone(&self.sessions);
        thread::Builder::new()
            .name(format!("pty-{id}-waiter"))
            .spawn(move || {
                let code = child.wait().ok().map(|status| status.exit_code());
                let removed = sessions.lock().unwrap().remove(&id);
                drop(removed);
                let _ = reader_thread.join();
                on_exit(code);
            })
            .map_err(err("thread"))?;

        Ok(id)
    }

    pub fn write(&self, id: PtyId, data: &[u8]) -> Result<(), PtyError> {
        let mut sessions = self.sessions.lock().unwrap();
        let s = sessions.get_mut(&id).ok_or_else(|| PtyError(format!("sesión {id} no existe")))?;
        s.writer.write_all(data).map_err(err("write"))?;
        s.writer.flush().map_err(err("flush"))
    }

    pub fn resize(&self, id: PtyId, cols: u16, rows: u16) -> Result<(), PtyError> {
        let sessions = self.sessions.lock().unwrap();
        let s = sessions.get(&id).ok_or_else(|| PtyError(format!("sesión {id} no existe")))?;
        s.master
            .resize(PtySize { rows: rows.max(1), cols: cols.max(1), pixel_width: 0, pixel_height: 0 })
            .map_err(err("resize"))
    }

    /// Termina el proceso. El hilo lector recibe EOF y llama a `on_exit`.
    pub fn kill(&self, id: PtyId) -> Result<(), PtyError> {
        let mut sessions = self.sessions.lock().unwrap();
        let Some(s) = sessions.get_mut(&id) else { return Ok(()) };
        let result = s.killer.kill();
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

    pub fn kill_all(&self) {
        let mut sessions = self.sessions.lock().unwrap();
        for s in sessions.values_mut() {
            let _ = s.killer.kill();
        }
    }

    pub fn len(&self) -> usize {
        self.sessions.lock().unwrap().len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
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
    use std::sync::mpsc;
    use std::time::Duration;

    #[test]
    fn runs_command_and_reports_exit() {
        let mgr = PtyManager::new();
        #[cfg(windows)]
        let opts = SpawnOptions {
            program: "cmd.exe".into(),
            args: vec!["/C".into(), "echo rascal-pty-ok".into()],
            cwd: None,
            cols: 80,
            rows: 24,
        };
        #[cfg(not(windows))]
        let opts = SpawnOptions {
            program: "/bin/sh".into(),
            args: vec!["-c".into(), "echo rascal-pty-ok".into()],
            cwd: None,
            cols: 80,
            rows: 24,
        };
        let out = Arc::new(Mutex::new(Vec::new()));
        let out2 = Arc::clone(&out);
        let (tx, rx) = mpsc::channel();
        mgr.spawn(opts, move |d| out2.lock().unwrap().extend(d), move |code| tx.send(code).unwrap())
            .expect("spawn");
        let code = rx.recv_timeout(Duration::from_secs(20)).expect("exit callback");
        let text = String::from_utf8_lossy(&out.lock().unwrap()).to_string();
        assert!(text.contains("rascal-pty-ok"), "salida: {text:?}");
        assert_eq!(code, Some(0));
        assert!(mgr.is_empty());
    }

    #[test]
    fn kill_stops_interactive_shell() {
        let mgr = PtyManager::new();
        let (tx, rx) = mpsc::channel();
        let id = mgr
            .spawn(SpawnOptions::default_shell(80, 24, None), |_| {}, move |code| tx.send(code).unwrap())
            .expect("spawn");
        mgr.write(id, b"echo hola\r").expect("write");
        mgr.resize(id, 120, 40).expect("resize");
        mgr.kill(id).expect("kill");
        rx.recv_timeout(Duration::from_secs(20)).expect("exit after kill");
        assert!(mgr.is_empty());
    }
}
