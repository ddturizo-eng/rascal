//! Proceso de agente contenido: el mismo cerco para `codex app-server` y `claude -p`.
//!
//! En Windows el proceso vive en su propio Job Object (creado suspendido, asignado y
//! reanudado), así que lo que lance queda en el mismo grupo. El Job no alcanza solo: en el
//! spike 4, un comando con permisos ampliados aprobado una vez quedó fuera del Job aunque su
//! padre aparente era `codex.exe`, y sobrevivió a `TerminateJobObject`. Por eso un hilo
//! rastrea además el árbol de descendientes (PID padre + hora de creación) y `shutdown`
//! termina los que quedaron fuera.
//!
//! `shutdown` cierra stdin, espera, termina lo que quede en el Job y solo informa
//! `confirmed` cuando el grupo llegó a cero procesos y ningún rastreado sigue vivo.
//! Con `ledger`, el registro en disco existe desde el arranque y solo se borra si la
//! detención se confirmó (ver [`crate::ledger`]).

#[cfg(windows)]
use std::collections::HashSet;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;

/// Espera máxima para confirmar que el Job quedó vacío tras terminarlo.
const CONFIRM_WAIT: Duration = Duration::from_secs(5);
/// Cada cuánto se revisa el árbol de procesos en busca de descendientes fuera del Job.
#[cfg(windows)]
const TRACK_EVERY: Duration = Duration::from_millis(200);

/// Resultado de cerrar el proceso.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shutdown {
    /// El proceso salió solo al cerrar stdin, dentro del plazo.
    pub exited_on_close: bool,
    /// Quedaban procesos en el grupo y se terminó el Job.
    pub terminated: bool,
    /// Descendientes que estaban fuera del Job y se terminaron uno a uno.
    pub strays: u32,
    /// El grupo de procesos quedó vacío y no queda vivo ningún descendiente conocido.
    pub confirmed: bool,
}

pub struct Contained {
    child: Mutex<Child>,
    stdin: Mutex<Option<ChildStdin>>,
    pid: u32,
    #[cfg(windows)]
    job: Arc<crate::job::Job>,
    /// Descendientes vistos fuera del Job.
    #[cfg(windows)]
    strays: Arc<Mutex<HashSet<crate::job::ProcId>>>,
    tracking: Arc<AtomicBool>,
    tracker: Mutex<Option<thread::JoinHandle<()>>>,
    #[cfg(windows)]
    root_id: crate::job::ProcId,
    /// Registro en disco; existe mientras la detención no esté confirmada.
    ledger: Option<PathBuf>,
}

impl Contained {
    /// Lanza `cmd` con stdio por tubería. Devuelve también stdout y stderr para que el
    /// llamador los lea con su propio protocolo.
    pub fn spawn(mut cmd: Command, ledger: Option<PathBuf>) -> Result<(Self, ChildStdout, ChildStderr), String> {
        cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(windows)]
        let (mut child, job) = crate::job::spawn_contained(&mut cmd)?;
        #[cfg(not(windows))]
        let mut child = cmd.spawn().map_err(|e| format!("no se pudo iniciar {:?}: {e}", cmd.get_program()))?;

        let pid = child.id();
        let stdin = child.stdin.take();
        let stdout = child.stdout.take().ok_or("sin stdout")?;
        let stderr = child.stderr.take().ok_or("sin stderr")?;
        let proc = Contained {
            child: Mutex::new(child),
            stdin: Mutex::new(stdin),
            pid,
            #[cfg(windows)]
            job: Arc::new(job),
            #[cfg(windows)]
            strays: Arc::default(),
            tracking: Arc::new(AtomicBool::new(true)),
            tracker: Mutex::new(None),
            #[cfg(windows)]
            root_id: crate::job::ProcId { pid, created: crate::job::creation_time(pid).unwrap_or(0) },
            ledger,
        };
        #[cfg(windows)]
        {
            // El registro existe desde el arranque: si Rascal cae, su presencia marca el intento como incierto.
            if let Some(path) = &proc.ledger {
                let record = crate::ledger::Record::new(proc.root_id, std::iter::empty());
                if let Err(e) = crate::ledger::write(path, &record) {
                    let _ = proc.shutdown(Duration::ZERO);
                    return Err(e);
                }
            }
            let (job, strays, tracking) = (proc.job.clone(), proc.strays.clone(), proc.tracking.clone());
            let (id, ledger) = (proc.root_id, proc.ledger.clone());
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
            *proc.tracker.lock().unwrap() = Some(tracker);
        }
        Ok((proc, stdout, stderr))
    }

    pub fn pid(&self) -> u32 {
        self.pid
    }

    /// Código de salida si el proceso raíz ya terminó (`Some(None)`: terminó sin código).
    pub fn try_wait(&self) -> Option<Option<i32>> {
        match self.child.lock().unwrap().try_wait() {
            Ok(Some(status)) => Some(status.code()),
            _ => None,
        }
    }

    /// Descendientes vistos fuera del Job hasta ahora.
    #[cfg(windows)]
    pub fn strays(&self) -> Vec<crate::job::ProcId> {
        self.strays.lock().unwrap().iter().copied().collect()
    }

    /// PIDs del grupo: el proceso y todo lo que lanzó.
    #[cfg(windows)]
    pub fn job_pids(&self) -> Vec<u32> {
        self.job.pids().unwrap_or_default()
    }

    #[cfg(windows)]
    pub fn job_active(&self) -> Option<u32> {
        self.job.active_processes().ok()
    }

    /// Escribe `line` y un salto de línea en stdin.
    pub fn send_line(&self, line: &[u8]) -> Result<(), String> {
        let mut guard = self.stdin.lock().unwrap();
        let stdin = guard.as_mut().ok_or("stdin del proceso ya está cerrado")?;
        stdin
            .write_all(line)
            .and_then(|_| stdin.write_all(b"\n"))
            .and_then(|_| stdin.flush())
            .map_err(|e| format!("no se pudo escribir al proceso: {e}"))
    }

    /// Cierra stdin sin esperar (el proceso ve EOF).
    pub fn close_stdin(&self) {
        self.stdin.lock().unwrap().take();
    }

    /// Cierra stdin, espera `grace` a que el proceso salga y termina lo que quede del grupo.
    pub fn shutdown(&self, grace: Duration) -> Shutdown {
        #[cfg(windows)]
        scan_strays(self.root_id, &self.job, &self.strays);
        self.close_stdin();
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
            let _ = crate::ledger::write(path, &crate::ledger::Record::new(self.root_id, strays.iter().copied()));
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
        // Sin grupo de procesos todavía: solo el proceso raíz. Falta antes del nodo Linux.
        let _ = CONFIRM_WAIT;
        let mut child = self.child.lock().unwrap();
        let alive = matches!(child.try_wait(), Ok(None));
        if alive {
            let _ = child.kill();
        }
        (alive, child.wait().is_ok())
    }
}

/// Registra los descendientes de la raíz (y de los ya registrados) que no están en el Job.
/// Devuelve `true` si el conjunto registrado cambió.
#[cfg(windows)]
fn scan_strays(root: crate::job::ProcId, job: &crate::job::Job, strays: &Mutex<HashSet<crate::job::ProcId>>) -> bool {
    let known: Vec<_> = strays.lock().unwrap().iter().copied().filter(|id| crate::job::same_alive(*id)).collect();
    let root_alive = crate::job::same_alive(root);
    let roots: Vec<u32> = root_alive.then_some(root.pid).into_iter().chain(known.iter().map(|id| id.pid)).collect();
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
