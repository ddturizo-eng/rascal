//! Job Object de Windows: agrupa un proceso y todos sus descendientes.
//!
//! Con `KILL_ON_JOB_CLOSE`, cerrar el último handle del Job (por ejemplo, porque Rascal
//! se cerró o se cayó) termina todos los procesos del grupo. `terminate` los termina
//! a la vez y `active_processes` confirma que el grupo quedó vacío.

use std::os::windows::io::RawHandle;

use windows_sys::Win32::Foundation::{CloseHandle, FALSE, FILETIME, HANDLE, INVALID_HANDLE_VALUE, STILL_ACTIVE};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, Thread32First, Thread32Next, PROCESSENTRY32W,
    TH32CS_SNAPPROCESS, TH32CS_SNAPTHREAD, THREADENTRY32,
};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectBasicAccountingInformation, JobObjectBasicProcessIdList,
    JobObjectExtendedLimitInformation, QueryInformationJobObject, SetInformationJobObject, TerminateJobObject,
    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::{
    GetExitCodeProcess, GetProcessTimes, OpenProcess, OpenThread, ResumeThread, TerminateProcess,
    PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE, THREAD_SUSPEND_RESUME,
};

pub struct Job(HANDLE);

// El handle de un Job Object se puede usar desde cualquier hilo.
unsafe impl Send for Job {}
unsafe impl Sync for Job {}

fn last_error(what: &str) -> String {
    format!("{what}: {}", std::io::Error::last_os_error())
}

impl Job {
    /// Crea un Job anónimo con `KILL_ON_JOB_CLOSE`.
    pub fn new() -> Result<Self, String> {
        unsafe {
            let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if handle.is_null() {
                return Err(last_error("CreateJobObjectW"));
            }
            let job = Job(handle);
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = SetInformationJobObject(
                job.0,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const _,
                std::mem::size_of_val(&info) as u32,
            );
            if ok == FALSE {
                return Err(last_error("SetInformationJobObject"));
            }
            Ok(job)
        }
    }

    pub fn assign(&self, process: RawHandle) -> Result<(), String> {
        if unsafe { AssignProcessToJobObject(self.0, process as HANDLE) } == FALSE {
            return Err(last_error("AssignProcessToJobObject"));
        }
        Ok(())
    }

    /// Termina todos los procesos del grupo.
    pub fn terminate(&self, exit_code: u32) -> Result<(), String> {
        if unsafe { TerminateJobObject(self.0, exit_code) } == FALSE {
            return Err(last_error("TerminateJobObject"));
        }
        Ok(())
    }

    /// Procesos vivos en el grupo.
    pub fn active_processes(&self) -> Result<u32, String> {
        unsafe {
            let mut info: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = std::mem::zeroed();
            let ok = QueryInformationJobObject(
                self.0,
                JobObjectBasicAccountingInformation,
                &mut info as *mut _ as *mut _,
                std::mem::size_of_val(&info) as u32,
                std::ptr::null_mut(),
            );
            if ok == FALSE {
                return Err(last_error("QueryInformationJobObject"));
            }
            Ok(info.ActiveProcesses)
        }
    }

    /// PIDs de los procesos del grupo (hasta 256).
    pub fn pids(&self) -> Result<Vec<u32>, String> {
        const MAX: usize = 256;
        // JOBOBJECT_BASIC_PROCESS_ID_LIST: dos u32 y luego un arreglo de usize.
        #[repr(C)]
        struct List {
            assigned: u32,
            in_list: u32,
            ids: [usize; MAX],
        }
        unsafe {
            let mut list: List = std::mem::zeroed();
            let ok = QueryInformationJobObject(
                self.0,
                JobObjectBasicProcessIdList,
                &mut list as *mut _ as *mut _,
                std::mem::size_of::<List>() as u32,
                std::ptr::null_mut(),
            );
            if ok == FALSE {
                return Err(last_error("QueryInformationJobObject"));
            }
            Ok(list.ids[..(list.in_list as usize).min(MAX)].iter().map(|&id| id as u32).collect())
        }
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        // Con KILL_ON_JOB_CLOSE, cerrar el handle termina lo que quede en el grupo.
        unsafe { CloseHandle(self.0) };
    }
}

/// Reanuda los hilos de un proceso creado con `CREATE_SUSPENDED`.
/// Se usa para asignar el proceso al Job antes de que pueda lanzar hijos.
pub fn resume_process(pid: u32) -> Result<usize, String> {
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
        if snap == INVALID_HANDLE_VALUE {
            return Err(last_error("CreateToolhelp32Snapshot"));
        }
        let mut entry: THREADENTRY32 = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<THREADENTRY32>() as u32;
        let mut resumed = 0;
        let mut more = Thread32First(snap, &mut entry) != FALSE;
        while more {
            if entry.th32OwnerProcessID == pid {
                let thread = OpenThread(THREAD_SUSPEND_RESUME, FALSE, entry.th32ThreadID);
                if !thread.is_null() {
                    if ResumeThread(thread) != u32::MAX {
                        resumed += 1;
                    }
                    CloseHandle(thread);
                }
            }
            more = Thread32Next(snap, &mut entry) != FALSE;
        }
        CloseHandle(snap);
        if resumed == 0 {
            return Err(format!("no se encontró ningún hilo del proceso {pid}"));
        }
        Ok(resumed)
    }
}

/// Lanza `cmd` dentro de un Job nuevo, sin ventana. El proceso se crea suspendido,
/// se asigna al Job y solo entonces se reanuda: ningún descendiente queda fuera del grupo.
pub fn spawn_contained(cmd: &mut std::process::Command) -> Result<(std::process::Child, Job), String> {
    use std::os::windows::io::AsRawHandle;
    use std::os::windows::process::CommandExt;
    const CREATE_SUSPENDED: u32 = 0x0000_0004;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let job = Job::new()?;
    cmd.creation_flags(CREATE_SUSPENDED | CREATE_NO_WINDOW);
    let program = cmd.get_program().to_string_lossy().into_owned();
    let mut child = cmd.spawn().map_err(|e| format!("no se pudo iniciar {program}: {e}"))?;
    if let Err(e) = job.assign(child.as_raw_handle()).and_then(|_| resume_process(child.id())) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(e);
    }
    Ok((child, job))
}

/// Proceso identificado por PID y hora de creación (FILETIME), para no confundirlo
/// con otro que reciba el mismo PID después.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
pub struct ProcId {
    pub pid: u32,
    pub created: u64,
}

/// Hora de creación del proceso, o `None` si ya no existe o no se puede abrir.
pub fn creation_time(pid: u32) -> Option<u64> {
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
        if handle.is_null() {
            return None;
        }
        let mut times: [FILETIME; 4] = std::mem::zeroed();
        let [created, exited, kernel, user] = &mut times;
        let ok = GetProcessTimes(handle, created, exited, kernel, user);
        CloseHandle(handle);
        (ok != FALSE).then(|| (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime))
    }
}

/// Descendientes vivos de `root` según el PID padre. Un hijo cuenta solo si se creó después
/// de su padre: así un PID reutilizado no hace pasar por hijo a un proceso ajeno.
/// No ve a los descendientes cuyo padre ya terminó.
pub fn descendants(root: u32) -> Vec<ProcId> {
    let mut parent_of = Vec::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE {
            return Vec::new();
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut more = Process32FirstW(snap, &mut entry) != FALSE;
        while more {
            parent_of.push((entry.th32ProcessID, entry.th32ParentProcessID));
            more = Process32NextW(snap, &mut entry) != FALSE;
        }
        CloseHandle(snap);
    }
    let Some(root_created) = creation_time(root) else { return Vec::new() };
    let mut found = Vec::new();
    let mut frontier = vec![ProcId { pid: root, created: root_created }];
    while let Some(parent) = frontier.pop() {
        for &(pid, ppid) in &parent_of {
            if ppid != parent.pid || pid == parent.pid || found.iter().any(|p: &ProcId| p.pid == pid) {
                continue;
            }
            let Some(created) = creation_time(pid) else { continue };
            if created >= parent.created {
                let id = ProcId { pid, created };
                found.push(id);
                frontier.push(id);
            }
        }
    }
    found
}

/// `true` si el proceso sigue vivo y es el mismo (misma hora de creación).
pub fn same_alive(id: ProcId) -> bool {
    process_alive(id.pid) && creation_time(id.pid) == Some(id.created)
}

/// Termina el proceso si sigue siendo el mismo. `true` si lo terminó.
pub fn terminate_process(id: ProcId) -> bool {
    unsafe {
        let handle = OpenProcess(PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, id.pid);
        if handle.is_null() {
            return false;
        }
        let ok = creation_time(id.pid) == Some(id.created) && TerminateProcess(handle, 1) != FALSE;
        CloseHandle(handle);
        ok
    }
}

/// Termina `roots` y sus descendientes (los que sigan siendo los mismos procesos) y espera
/// hasta `wait` a que mueran. Devuelve cuántos terminó y los que siguen vivos.
pub fn terminate_tree(roots: &[ProcId], wait: std::time::Duration) -> (u32, Vec<ProcId>) {
    let mut known: Vec<ProcId> = roots.to_vec();
    let mut i = 0;
    while i < known.len() {
        let parent = known[i];
        if same_alive(parent) {
            for d in descendants(parent.pid) {
                if !known.contains(&d) {
                    known.push(d);
                }
            }
        }
        i += 1;
    }
    let killed = known.iter().filter(|id| same_alive(**id) && terminate_process(**id)).count() as u32;
    let start = std::time::Instant::now();
    loop {
        known.retain(|id| same_alive(*id));
        if known.is_empty() || start.elapsed() >= wait {
            return (killed, known);
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
}

/// `true` si el proceso sigue vivo.
pub fn process_alive(pid: u32) -> bool {
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
        if handle.is_null() {
            return false;
        }
        let mut code = 0u32;
        let ok = GetExitCodeProcess(handle, &mut code);
        CloseHandle(handle);
        ok != FALSE && code == STILL_ACTIVE as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::process::{Command, Stdio};

    /// Lanza `program` dentro de un Job, lee el PID que imprime y dice si quedó en el grupo.
    fn child_pid_in_job(program: &str, args: &[&str]) -> (u32, bool, Job) {
        let mut cmd = Command::new(program);
        cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
        let (mut child, job) = spawn_contained(&mut cmd).unwrap();
        let mut line = String::new();
        BufReader::new(child.stdout.take().unwrap()).read_line(&mut line).unwrap();
        let pid: u32 = line.trim().parse().unwrap();
        let inside = job.pids().unwrap().contains(&pid);
        (pid, inside, job)
    }

    #[test]
    fn regular_executable_stays_in_job() {
        let (pid, inside, job) = child_pid_in_job("powershell.exe", &["-NoProfile", "-Command", "$PID; Start-Sleep 30"]);
        assert!(inside);
        drop(job);
        std::thread::sleep(std::time::Duration::from_millis(500));
        assert!(!process_alive(pid));
    }

    #[test]
    fn descendants_follow_the_tree_and_terminate_checks_identity() {
        let (pid, _inside, job) = child_pid_in_job("powershell.exe", &["-NoProfile", "-Command", "$PID; Start-Sleep 30"]);
        let me = std::process::id();
        let tree = descendants(me);
        let id = *tree.iter().find(|p| p.pid == pid).expect("powershell es descendiente de este proceso");
        assert!(same_alive(id));
        assert!(!terminate_process(ProcId { pid, created: id.created + 1 }), "otra hora de creación: no se toca");
        assert!(terminate_process(id));
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert!(!same_alive(id));
        drop(job);
    }
}
