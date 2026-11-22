//! Registro en disco de los procesos de un intento que no mueren con el Job.
//!
//! El Job Object usa `KILL_ON_JOB_CLOSE`: si Rascal cae, Windows termina lo que hay en el
//! grupo. Los comandos con permisos ampliados quedan fuera del Job (spike 4), así que
//! sobreviven a esa red. `AppServer` los anota aquí (PID + hora de creación) mientras los
//! rastrea, y borra el archivo solo cuando confirma la detención.
//!
//! Tras reiniciar, [`reconcile`] lee el archivo, termina lo que siga vivo y lo borra solo
//! si ya no queda nada. Mientras el archivo exista, el worktree del intento sigue bloqueado.

use std::io::ErrorKind;
use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::job::ProcId;

/// Espera máxima para confirmar que murieron los procesos terminados.
const CONFIRM_WAIT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Record {
    /// El App Server del intento.
    pub server: ProcId,
    /// Descendientes vistos fuera del Job.
    pub strays: Vec<ProcId>,
}

impl Record {
    pub fn new(server: ProcId, strays: impl IntoIterator<Item = ProcId>) -> Self {
        let mut strays: Vec<_> = strays.into_iter().collect();
        strays.sort_by_key(|p| (p.created, p.pid));
        Record { server, strays }
    }
}

/// Escribe el registro de forma atómica (archivo temporal + renombrado).
pub fn write(path: &Path, record: &Record) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("no se pudo crear {}: {e}", dir.display()))?;
    }
    let tmp = path.with_extension("tmp");
    let data = serde_json::to_vec_pretty(record).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, data).map_err(|e| format!("no se pudo escribir {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("no se pudo guardar {}: {e}", path.display()))
}

/// Lee el registro. `None` si no existe.
pub fn read(path: &Path) -> Result<Option<Record>, String> {
    match std::fs::read(path) {
        Ok(data) => serde_json::from_slice(&data).map(Some).map_err(|e| format!("registro ilegible {}: {e}", path.display())),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("no se pudo leer {}: {e}", path.display())),
    }
}

/// Borra el registro. No falla si ya no existe.
pub fn remove(path: &Path) -> Result<(), String> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("no se pudo borrar {}: {e}", path.display())),
    }
}

/// Resultado de reconciliar un registro tras reiniciar.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
pub struct Reconcile {
    /// Había un registro: el intento no terminó con la detención confirmada.
    pub found: bool,
    /// Procesos registrados (o sus descendientes) que seguían vivos y se terminaron.
    pub terminated: u32,
    /// No queda vivo nada del registro; el archivo se borró y el worktree se puede liberar.
    pub confirmed: bool,
}

/// Termina lo que siga vivo del registro y lo borra si no queda nada.
/// Con `confirmed: false`, el archivo se conserva con los supervivientes.
pub fn reconcile(path: &Path) -> Result<Reconcile, String> {
    let Some(record) = read(path)? else {
        return Ok(Reconcile { found: false, terminated: 0, confirmed: true });
    };
    let roots: Vec<_> = std::iter::once(record.server).chain(record.strays.iter().copied()).collect();
    let (terminated, survivors) = crate::job::terminate_tree(&roots, CONFIRM_WAIT);
    if survivors.is_empty() {
        remove(path)?;
        return Ok(Reconcile { found: true, terminated, confirmed: true });
    }
    let server = survivors.iter().copied().find(|p| *p == record.server).unwrap_or(record.server);
    write(path, &Record::new(server, survivors.into_iter().filter(|p| *p != record.server)))?;
    Ok(Reconcile { found: true, terminated, confirmed: false })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::job::{creation_time, same_alive};
    use std::process::{Command, Stdio};

    fn temp_path(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("rascal-ledger-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir.join("attempt.json")
    }

    /// Proceso fuera de cualquier Job de Rascal, como un comando escapado.
    fn loose_process() -> (std::process::Child, ProcId) {
        let child = Command::new("powershell.exe")
            .args(["-NoProfile", "-Command", "Start-Sleep 30"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let id = ProcId { pid: child.id(), created: creation_time(child.id()).unwrap() };
        (child, id)
    }

    #[test]
    fn roundtrip_and_missing_file() {
        let path = temp_path("roundtrip");
        assert_eq!(read(&path).unwrap(), None);
        let record = Record::new(ProcId { pid: 1, created: 2 }, [ProcId { pid: 3, created: 4 }]);
        write(&path, &record).unwrap();
        assert_eq!(read(&path).unwrap(), Some(record));
        remove(&path).unwrap();
        remove(&path).unwrap();
        assert_eq!(reconcile(&path).unwrap(), Reconcile { found: false, terminated: 0, confirmed: true });
    }

    #[test]
    fn reconcile_terminates_survivors_and_clears_the_record() {
        let path = temp_path("survivor");
        let (mut child, id) = loose_process();
        // El servidor ya no existe: su PID con otra hora de creación no debe tocarse.
        let gone_server = ProcId { pid: std::process::id(), created: 1 };
        write(&path, &Record::new(gone_server, [id])).unwrap();
        let result = reconcile(&path).unwrap();
        assert_eq!(result, Reconcile { found: true, terminated: 1, confirmed: true });
        assert!(!same_alive(id));
        assert!(same_alive(ProcId { pid: std::process::id(), created: creation_time(std::process::id()).unwrap() }));
        assert_eq!(read(&path).unwrap(), None);
        let _ = child.wait();
    }

    #[test]
    fn reconcile_ignores_reused_pids() {
        let path = temp_path("reused");
        let (mut child, id) = loose_process();
        write(&path, &Record::new(ProcId { pid: 0, created: 0 }, [ProcId { pid: id.pid, created: id.created + 1 }])).unwrap();
        let result = reconcile(&path).unwrap();
        assert_eq!(result, Reconcile { found: true, terminated: 0, confirmed: true });
        assert!(same_alive(id), "un PID reutilizado no se termina");
        let _ = child.kill();
        let _ = child.wait();
    }
}
