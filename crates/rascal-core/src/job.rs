//! Job Object de Windows: agrupa un proceso y todos sus descendientes.
//!
//! Con `KILL_ON_JOB_CLOSE`, cerrar el último handle del Job (por ejemplo, porque Rascal
//! se cerró o se cayó) termina todos los procesos del grupo. `terminate` los termina
//! a la vez y `active_processes` confirma que el grupo quedó vacío.

use std::os::windows::io::RawHandle;

use windows_sys::Win32::Foundation::{CloseHandle, FALSE, HANDLE, INVALID_HANDLE_VALUE, STILL_ACTIVE};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD, THREADENTRY32,
};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectBasicAccountingInformation, JobObjectBasicProcessIdList,
    JobObjectExtendedLimitInformation, QueryInformationJobObject, SetInformationJobObject, TerminateJobObject,
    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::{
    GetExitCodeProcess, OpenProcess, OpenThread, ResumeThread, PROCESS_QUERY_LIMITED_INFORMATION,
    THREAD_SUSPEND_RESUME,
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
