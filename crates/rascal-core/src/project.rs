//! Registro de proyectos (SPEC-001): validar la carpeta que elige el usuario y no registrar dos
//! veces el mismo repositorio bajo rutas equivalentes.
//!
//! Un proyecto es la raíz de un checkout principal de Git con al menos un commit. Se acepta
//! cualquier carpeta dentro del repositorio y se registra su raíz. Se rechazan:
//!
//! - carpetas que no existen o no están en un repositorio, y repositorios sin commits;
//! - worktrees enlazados (incluidos los de los intentos de Rascal): se registra el principal;
//! - un repositorio ya registrado, aunque llegue por otra ruta: subcarpeta, mayúsculas distintas
//!   en Windows, barras `/` o `\`, enlaces simbólicos o uniones (se compara la ruta canónica).

use std::path::{Path, PathBuf};

use crate::git;

/// Ruta canónica sin el prefijo `\\?\` de Windows, para mostrarla y guardarla.
pub fn display_path(path: &Path) -> PathBuf {
    let canon = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let s = canon.to_string_lossy();
    let s = s.strip_prefix(r"\\?\UNC\").map(|r| format!(r"\\{r}")).unwrap_or_else(|| s.strip_prefix(r"\\?\").unwrap_or(&s).to_string());
    PathBuf::from(s)
}

/// Clave para comparar rutas: canónica, con `\`, sin barra final y, en Windows, en minúsculas.
pub fn path_key(path: &Path) -> String {
    let s = display_path(path).to_string_lossy().replace('/', "\\");
    let s = s.trim_end_matches('\\').to_string();
    if cfg!(windows) {
        s.to_lowercase()
    } else {
        s
    }
}

pub fn same_path(a: &Path, b: &Path) -> bool {
    path_key(a) == path_key(b)
}

/// Valida `path` como proyecto nuevo frente a los ya registrados (`(nombre, raíz)`), y
/// devuelve la raíz del repositorio que se debe guardar.
pub fn resolve_new(path: &Path, existing: &[(String, PathBuf)]) -> Result<PathBuf, String> {
    if path.as_os_str().is_empty() {
        return Err("elige una carpeta".into());
    }
    if !path.is_dir() {
        return Err(format!("la carpeta no existe: {}", path.display()));
    }
    git::git(path, &["rev-parse", "--show-toplevel"]).map_err(|_| "la carpeta no es un repositorio Git ni está dentro de uno".to_string())?;
    let root = git::repo_root(path)?;
    let dirs = git::git(&root, &["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"])?;
    let mut lines = dirs.lines().map(str::trim);
    if let (Some(dir), Some(common)) = (lines.next(), lines.next()) {
        if !same_path(Path::new(dir), Path::new(common)) {
            let main = Path::new(common).parent().map(display_path).unwrap_or_default();
            return Err(format!("es un worktree enlazado: registra el repositorio principal ({})", main.display()));
        }
    }
    let root = display_path(&root);
    if let Some((name, _)) = existing.iter().find(|(_, r)| same_path(r, &root)) {
        return Err(format!("este repositorio ya está registrado como «{name}»"));
    }
    Ok(root)
}

/// Id para un proyecto nuevo a partir de su nombre: minúsculas, cifras y guiones; con un
/// sufijo si `taken` lo descarta.
pub fn new_id(name: &str, taken: impl Fn(&str) -> bool) -> String {
    let base: String = name.trim().to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    let base = base.split('-').filter(|s| !s.is_empty()).collect::<Vec<_>>().join("-");
    let base = if base.is_empty() { "proyecto".to_string() } else { base };
    if !taken(&base) {
        return base;
    }
    (2..).map(|n| format!("{base}-{n}")).find(|c| !taken(c)).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::tests::temp_repo;

    #[test]
    fn subfolders_and_spellings_resolve_to_the_same_root() {
        let repo = temp_repo("proj-dup");
        std::fs::create_dir_all(repo.join("src").join("sub")).unwrap();
        let root = resolve_new(&repo.join("src").join("sub"), &[]).unwrap();
        assert!(same_path(&root, &repo));
        assert!(!root.to_string_lossy().starts_with(r"\\?\"));
        let existing = vec![("Demo".to_string(), root.clone())];
        let err = resolve_new(&repo, &existing).unwrap_err();
        assert!(err.contains("«Demo»"), "{err}");
        let slashes = PathBuf::from(format!("{}/src/", repo.to_string_lossy().replace('\\', "/")));
        assert!(resolve_new(&slashes, &existing).is_err());
        #[cfg(windows)]
        assert!(resolve_new(&PathBuf::from(repo.to_string_lossy().to_uppercase()), &existing).is_err());
    }

    #[test]
    fn rejects_missing_non_git_empty_and_linked_worktrees() {
        let tmp = std::env::temp_dir().join(format!("rascal-proj-bad-{}-{}", std::process::id(), crate::attempt::now_ms()));
        std::fs::create_dir_all(&tmp).unwrap();
        assert!(resolve_new(&tmp.join("no-existe"), &[]).unwrap_err().contains("no existe"));
        assert!(resolve_new(&tmp, &[]).unwrap_err().contains("no es un repositorio"));
        git::git(&tmp, &["init", "-q"]).unwrap();
        assert!(resolve_new(&tmp, &[]).unwrap_err().contains("commits"));

        let repo = temp_repo("proj-wt");
        let wt = repo.with_extension("wt");
        let _ = std::fs::remove_dir_all(&wt);
        git::git(&repo, &["worktree", "add", "-q", "-b", "otra", &wt.to_string_lossy()]).unwrap();
        let err = resolve_new(&wt, &[]).unwrap_err();
        assert!(err.contains("worktree enlazado"), "{err}");
    }

    #[test]
    fn ids_are_slugs_with_suffixes() {
        assert_eq!(new_id("Mi App (web)", |_| false), "mi-app-web");
        assert_eq!(new_id("  ", |_| false), "proyecto");
        assert_eq!(new_id("Averyn", |id| id == "averyn" || id == "averyn-2"), "averyn-3");
    }
}
