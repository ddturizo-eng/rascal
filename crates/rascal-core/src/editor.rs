//! Abrir una carpeta en VS Code (ADR-007: Rascal no es editor; se edita en VS Code).
//!
//! Se lanza `Code.exe` directamente con la carpeta como argumento, sin `cmd.exe`: `code.cmd`
//! pasaría la ruta por el intérprete de comandos, y una carpeta con `&` o `%` se interpretaría.
//! El editor no entra en ningún Job Object: debe seguir abierto aunque Rascal se cierre.
//!
//! Orden de búsqueda: `RASCAL_EDITOR` (ruta a un ejecutable, para otro editor o para pruebas),
//! `code.cmd`/`code` en el `PATH` (su `Code.exe` está en la carpeta padre de `bin`), y las
//! instalaciones habituales de usuario y de sistema.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// Busca el ejecutable del editor. `path_var` es el `PATH`; `dirs` son las carpetas de
/// instalación habituales (`%LOCALAPPDATA%\Programs`, `%ProgramFiles%`).
pub fn find_editor(override_exe: Option<&Path>, path_var: Option<&std::ffi::OsStr>, dirs: &[PathBuf]) -> Option<PathBuf> {
    if let Some(exe) = override_exe.filter(|p| !p.as_os_str().is_empty()) {
        return exe.is_file().then(|| exe.to_path_buf());
    }
    let exe_name = if cfg!(windows) { "Code.exe" } else { "code" };
    if let Some(path_var) = path_var {
        for dir in std::env::split_paths(path_var) {
            if cfg!(windows) {
                if dir.join("code.cmd").is_file() {
                    if let Some(exe) = dir.parent().map(|d| d.join(exe_name)).filter(|e| e.is_file()) {
                        return Some(exe);
                    }
                }
            } else if dir.join(exe_name).is_file() {
                return Some(dir.join(exe_name));
            }
        }
    }
    dirs.iter().map(|d| d.join("Microsoft VS Code").join(exe_name)).find(|e| e.is_file())
}

/// Editor de este equipo según las variables de entorno.
pub fn default_editor() -> Option<PathBuf> {
    let over = std::env::var_os("RASCAL_EDITOR").map(PathBuf::from);
    let mut dirs = Vec::new();
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        dirs.push(PathBuf::from(local).join("Programs"));
    }
    for var in ["ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(p) = std::env::var_os(var) {
            dirs.push(PathBuf::from(p));
        }
    }
    find_editor(over.as_deref(), std::env::var_os("PATH").as_deref(), &dirs)
}

/// Abre `folder` en el editor sin esperar a que se cierre.
pub fn open_folder(editor: &Path, folder: &Path) -> Result<(), String> {
    if !folder.is_dir() {
        return Err(format!("la carpeta no existe: {}", folder.display()));
    }
    let mut cmd = Command::new(editor);
    cmd.arg(folder).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP: sin consola y fuera del grupo de Rascal.
        cmd.creation_flags(0x0000_0008 | 0x0000_0200);
    }
    cmd.spawn().map(|_| ()).map_err(|e| format!("no se pudo abrir {}: {e}", editor.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("rascal-editor-{name}-{}-{}", std::process::id(), crate::attempt::now_ms()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn override_path_install_dirs_and_missing() {
        let root = tmp("find");
        let exe_name = if cfg!(windows) { "Code.exe" } else { "code" };
        // Instalación con `bin` en el PATH.
        let install = root.join("vscode");
        std::fs::create_dir_all(install.join("bin")).unwrap();
        std::fs::write(install.join(exe_name), "").unwrap();
        std::fs::write(install.join("bin").join(if cfg!(windows) { "code.cmd" } else { "code" }), "").unwrap();
        let path_var = std::env::join_paths([root.join("nada"), install.join("bin")]).unwrap();
        let found = find_editor(None, Some(&path_var), &[]).unwrap();
        if cfg!(windows) {
            assert_eq!(found, install.join("Code.exe"));
        }
        // Sin PATH: la carpeta de instalación habitual.
        let programs = root.join("Programs");
        std::fs::create_dir_all(programs.join("Microsoft VS Code")).unwrap();
        std::fs::write(programs.join("Microsoft VS Code").join(exe_name), "").unwrap();
        assert_eq!(find_editor(None, None, std::slice::from_ref(&programs)).unwrap(), programs.join("Microsoft VS Code").join(exe_name));
        // `RASCAL_EDITOR` manda, pero solo si existe.
        let other = root.join("otro.exe");
        std::fs::write(&other, "").unwrap();
        assert_eq!(find_editor(Some(&other), Some(&path_var), &[programs]).unwrap(), other);
        assert_eq!(find_editor(Some(&root.join("no-existe.exe")), Some(&path_var), &[]), None);
        assert_eq!(find_editor(None, None, &[root.join("vacio")]), None);
    }

    #[test]
    fn open_folder_rejects_missing_folder() {
        let root = tmp("open");
        assert!(open_folder(Path::new("cualquiera"), &root.join("no-existe")).unwrap_err().contains("no existe"));
    }
}
