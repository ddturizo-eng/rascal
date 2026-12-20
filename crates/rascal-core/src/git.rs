//! Git por línea de comandos (ADR-007: sin `libgit2`): worktree por intento y revisión con huella.
//!
//! Portado del prototipo v0.1 (`src/git.mjs`). Cada llamada desactiva los hooks del repo
//! (`core.hooksPath` a un dispositivo nulo): Rascal no ejecuta código del repositorio al crear
//! worktrees ni al revisar. El repo registrado y sus checks siguen siendo de confianza (README).

use std::collections::BTreeSet;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use sha2::{Digest, Sha256};

/// Tiempo máximo de una llamada a Git.
const GIT_TIMEOUT: Duration = Duration::from_secs(30);
/// Límite de bytes de archivos cambiados que se leen para revisar (como el prototipo).
pub const REVIEW_LIMIT: u64 = 16 * 1024 * 1024;
/// Límite de cada lado de un archivo que se muestra en el visor de diff.
pub const FILE_VIEW_LIMIT: u64 = 2 * 1024 * 1024;

#[cfg(windows)]
const NULL_DEVICE: &str = "NUL";
#[cfg(not(windows))]
const NULL_DEVICE: &str = "/dev/null";

/// Ejecuta `git -C cwd args…` y devuelve stdout en bytes. El error lleva el stderr de Git.
pub fn git_bytes(cwd: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let mut cmd = Command::new("git");
    cmd.args(["-c", &format!("core.hooksPath={NULL_DEVICE}"), "-c", "core.quotepath=false", "-c", "core.fsmonitor=false"])
        .arg("-C")
        .arg(cwd)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd.spawn().map_err(|e| format!("no se pudo ejecutar git: {e}"))?;
    let mut out = child.stdout.take().ok_or("git sin stdout")?;
    let mut err = child.stderr.take().ok_or("git sin stderr")?;
    let reader = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = out.read_to_end(&mut buf);
        buf
    });
    let err_reader = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = err.read_to_end(&mut buf);
        buf
    });
    let deadline = Instant::now() + GIT_TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(10)),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("git {} no terminó en {} s", args.first().unwrap_or(&""), GIT_TIMEOUT.as_secs()));
            }
            Err(e) => return Err(format!("git: {e}")),
        }
    };
    let stdout = reader.join().unwrap_or_default();
    let stderr = err_reader.join().unwrap_or_default();
    if status.success() {
        Ok(stdout)
    } else {
        let msg = String::from_utf8_lossy(&stderr).trim().chars().take(800).collect::<String>();
        Err(if msg.is_empty() { format!("git {} falló ({status})", args.first().unwrap_or(&"")) } else { msg })
    }
}

pub fn git(cwd: &Path, args: &[&str]) -> Result<String, String> {
    git_bytes(cwd, args).map(|b| String::from_utf8_lossy(&b).into_owned())
}

/// Raíz del repositorio que contiene `path`. Exige al menos un commit.
pub fn repo_root(path: &Path) -> Result<PathBuf, String> {
    let root = git(path, &["rev-parse", "--show-toplevel"])?;
    let root = PathBuf::from(root.trim());
    git(&root, &["rev-parse", "--verify", "HEAD^{commit}"]).map_err(|_| "el repositorio no tiene commits todavía".to_string())?;
    Ok(root)
}

/// Commit exacto al que apunta `reference` (rama, tag o hash).
pub fn resolve_commit(root: &Path, reference: &str) -> Result<String, String> {
    let spec = format!("{reference}^{{commit}}");
    let out = git(root, &["rev-parse", "--verify", "--end-of-options", &spec]).map_err(|e| format!("la referencia «{reference}» no existe: {e}"))?;
    Ok(out.trim().to_string())
}

/// `true` si `name` es un nombre de rama válido para Git.
pub fn valid_branch(root: &Path, name: &str) -> bool {
    git(root, &["check-ref-format", "--branch", name]).is_ok()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum WorktreeOutcome {
    Created,
    /// Ya existía con la rama esperada: un reintento tras una interrupción.
    Reused,
}

/// Normaliza una ruta para compararla con la que imprime Git (`C:/x/y` en Windows).
fn path_key(p: &Path) -> String {
    let s = p.to_string_lossy().replace('\\', "/");
    let s = s.trim_end_matches('/').to_string();
    if cfg!(windows) {
        s.to_lowercase()
    } else {
        s
    }
}

/// Worktree registrado en `dir`: su lista de atributos (`HEAD …`, `branch …`, `prunable …`).
fn registered_worktree(root: &Path, dir: &Path) -> Result<Option<Vec<String>>, String> {
    let list = git(root, &["worktree", "list", "--porcelain", "-z"])?;
    let want = path_key(dir);
    let fields: Vec<&str> = list.split('\0').collect();
    let mut i = 0;
    while i < fields.len() {
        if let Some(path) = fields[i].strip_prefix("worktree ") {
            let mut attrs = Vec::new();
            let mut j = i + 1;
            while j < fields.len() && !fields[j].is_empty() {
                attrs.push(fields[j].to_string());
                j += 1;
            }
            if path_key(Path::new(path)) == want {
                return Ok(Some(attrs));
            }
            i = j;
        }
        i += 1;
    }
    Ok(None)
}

/// Crea el worktree `dir` con la rama nueva `branch` en `commit`, o reutiliza uno que ya exista
/// con esa rama. Rechaza cualquier otro origen: carpeta ajena, rama existente u otra rama.
pub fn ensure_worktree(root: &Path, dir: &Path, branch: &str, commit: &str) -> Result<WorktreeOutcome, String> {
    if !valid_branch(root, branch) {
        return Err(format!("nombre de rama no válido: {branch}"));
    }
    if let Some(attrs) = registered_worktree(root, dir)? {
        if attrs.iter().any(|a| a.starts_with("prunable")) {
            return Err(format!("el worktree {} está registrado pero su carpeta no existe. Ejecuta `git worktree prune` en el repo y reintenta", dir.display()));
        }
        if !attrs.iter().any(|a| a == &format!("branch refs/heads/{branch}")) {
            return Err(format!("el worktree {} existe con otra rama", dir.display()));
        }
        return Ok(WorktreeOutcome::Reused);
    }
    if dir.exists() {
        return Err(format!("la carpeta {} ya existe y no es un worktree de este repo", dir.display()));
    }
    let branch_ref = format!("refs/heads/{branch}");
    if git(root, &["rev-parse", "--verify", "--quiet", &branch_ref]).is_ok() {
        return Err(format!("la rama {branch} ya existe sin worktree: revisa su origen antes de reutilizarla"));
    }
    if let Some(parent) = dir.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("no se pudo crear {}: {e}", parent.display()))?;
    }
    let dir_s = dir.to_string_lossy().into_owned();
    git(root, &["worktree", "add", "-b", branch, &dir_s, commit])?;
    Ok(WorktreeOutcome::Created)
}

/// Tipo de cambio respecto a la base.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ChangeKind {
    Added,
    Modified,
    Deleted,
    /// Cambio de tipo (archivo ↔ enlace) u otro estado de Git.
    Other,
    /// Archivo nuevo que Git aún no rastrea (fuera de `.gitignore`).
    Untracked,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub path: String,
    pub kind: ChangeKind,
    /// SHA-256 del contenido actual; `None` si se borró.
    pub sha256: Option<String>,
    pub binary: bool,
    pub size: u64,
}

/// Estado revisable de un worktree frente a su commit base (SPEC-003).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub base: String,
    pub files: Vec<FileChange>,
    /// Diff de lo rastreado más el contenido de los archivos nuevos (binarios, solo su hash).
    pub diff: String,
    /// Cambia si cambia la base, el diff rastreado o el contenido de cualquier archivo en alcance.
    pub fingerprint: String,
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

fn split_nul(bytes: &[u8]) -> Vec<String> {
    bytes.split(|b| *b == 0).filter(|s| !s.is_empty()).map(|s| String::from_utf8_lossy(s).into_owned()).collect()
}

/// Diff y huella de `worktree` respecto a `base`, sin tocar el índice (nada de `git add`).
/// Rechaza enlaces y entradas especiales que no se pueden verificar, y cambios de más de 16 MiB.
pub fn review(worktree: &Path, base: &str) -> Result<Review, String> {
    let opts = ["--no-ext-diff", "--no-textconv", "--no-renames"];
    let mut args: Vec<&str> = vec!["diff"];
    args.extend(opts);
    args.extend(["--binary", "--full-index", base, "--"]);
    let tracked = git_bytes(worktree, &args)?;

    let mut args: Vec<&str> = vec!["diff"];
    args.extend(opts);
    args.extend(["--name-status", "-z", base, "--"]);
    let status = split_nul(&git_bytes(worktree, &args)?);
    let mut kinds: Vec<(String, ChangeKind)> = status
        .chunks(2)
        .filter(|c| c.len() == 2)
        .map(|c| {
            let kind = match c[0].chars().next() {
                Some('A') => ChangeKind::Added,
                Some('M') => ChangeKind::Modified,
                Some('D') => ChangeKind::Deleted,
                _ => ChangeKind::Other,
            };
            (c[1].clone(), kind)
        })
        .collect();
    let untracked = split_nul(&git_bytes(worktree, &["ls-files", "--others", "--exclude-standard", "-z"])?);
    kinds.extend(untracked.iter().map(|p| (p.clone(), ChangeKind::Untracked)));
    kinds.sort_by(|a, b| a.0.cmp(&b.0));
    kinds.dedup_by(|a, b| a.0 == b.0);

    let canonical_root = std::fs::canonicalize(worktree).map_err(|e| format!("worktree inaccesible: {e}"))?;
    let untracked: BTreeSet<&String> = untracked.iter().collect();
    let mut files = Vec::new();
    let mut additions = Vec::new();
    let mut total = 0u64;
    for (path, kind) in kinds {
        let full = worktree.join(&path);
        let Ok(meta) = std::fs::symlink_metadata(&full) else {
            files.push(FileChange { path, kind: ChangeKind::Deleted, sha256: None, binary: false, size: 0 });
            continue;
        };
        let real = std::fs::canonicalize(&full).map_err(|e| format!("{path}: {e}"))?;
        if !meta.is_file() || meta.file_type().is_symlink() || !real.starts_with(&canonical_root) {
            return Err(format!("Git encontró un enlace o una entrada especial que Rascal no puede verificar: {path}"));
        }
        total += meta.len();
        if total > REVIEW_LIMIT {
            return Err("los cambios exceden el límite de revisión de 16 MiB".into());
        }
        let bytes = std::fs::read(&full).map_err(|e| format!("{path}: {e}"))?;
        let hash = sha256_hex(&bytes);
        let binary = bytes.contains(&0);
        if untracked.contains(&path) {
            let body = if binary { format!("[binario · SHA-256 {hash}]") } else { String::from_utf8_lossy(&bytes).into_owned() };
            additions.push(format!("+++ {path} (archivo nuevo)\n{body}"));
        }
        files.push(FileChange { path, kind, sha256: Some(hash), binary, size: meta.len() });
    }

    let mut diff = String::from_utf8_lossy(&tracked).into_owned();
    for a in additions {
        if !diff.is_empty() {
            diff.push_str("\n\n");
        }
        diff.push_str(&a);
    }
    let prints: Vec<(&str, Option<&str>)> = files.iter().map(|f| (f.path.as_str(), f.sha256.as_deref())).collect();
    let mut material = Vec::new();
    material.extend_from_slice(base.as_bytes());
    material.push(0);
    material.extend_from_slice(&tracked);
    material.push(0);
    material.extend_from_slice(serde_json::to_string(&prints).map_err(|e| e.to_string())?.as_bytes());
    Ok(Review { base: base.to_string(), files, diff, fingerprint: sha256_hex(&material) })
}

/// Archivos que cambian entre `base` y `rev` (un commit), ordenados por ruta, para comprobar que
/// un commit contiene exactamente lo revisado: mismas rutas y mismos contenidos que [`review`].
///
/// [`review`] hashea los bytes del worktree; el commit guarda esos bytes tras los filtros de Git
/// (`core.autocrlf`, `.gitattributes`): con `autocrlf=true`, lo normal en Windows, el worktree
/// tiene CRLF y el commit LF. Por eso cada archivo da el SHA-256 de su versión en el worktree
/// (`repo`) solo si el blob del commit es justo lo que Git guarda de ella (`hash-object`, con los
/// mismos filtros que `add`); si no, un valor que nunca coincide con una revisión. `None` si se borró.
pub fn committed_files(repo: &Path, base: &str, rev: &str) -> Result<Vec<(String, Option<String>)>, String> {
    let status = split_nul(&git_bytes(repo, &["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--name-status", "-z", base, rev, "--"])?);
    let mut out = Vec::new();
    for c in status.chunks(2).filter(|c| c.len() == 2) {
        let path = c[1].clone();
        let sha = if c[0].starts_with('D') {
            None
        } else {
            let blob = git(repo, &["rev-parse", &format!("{rev}:{path}")])?.trim().to_string();
            let file = repo.join(&path);
            let stored = if file.is_file() { git(repo, &["hash-object", "--", &path])?.trim().to_string() } else { String::new() };
            Some(if stored == blob { sha256_hex(&std::fs::read(&file).map_err(|e| format!("no se pudo leer {path}: {e}"))?) } else { format!("commit:{blob}") })
        };
        out.push((path, sha));
    }
    out.sort();
    Ok(out)
}

/// Prepara todo el worktree (`add -A`, respeta `.gitignore`) y hace un commit con `message`.
/// Devuelve el hash nuevo. Usa la identidad y la firma que el usuario tenga configuradas en Git.
pub fn commit_all(worktree: &Path, message: &str) -> Result<String, String> {
    git(worktree, &["add", "-A", "--", "."])?;
    git(worktree, &["commit", "-q", "--no-verify", "-m", message]).map_err(|e| {
        if e.contains("Author identity unknown") || e.contains("Please tell me who you are") {
            "Git no tiene tu nombre y correo: configura user.name y user.email (git config --global) y vuelve a aprobar".to_string()
        } else {
            format!("no se pudo hacer el commit: {e}")
        }
    })?;
    Ok(git(worktree, &["rev-parse", "HEAD"])?.trim().to_string())
}

/// Rama que tiene el checkout principal, o error si está en un commit suelto.
pub fn current_branch(root: &Path) -> Result<String, String> {
    git(root, &["symbolic-ref", "--quiet", "--short", "HEAD"])
        .map(|b| b.trim().to_string())
        .map_err(|_| "el repositorio principal no está en una rama (HEAD suelto): cámbiate a una rama para integrar".to_string())
}

/// Integra `branch` en la rama actual del checkout principal con un commit de merge.
///
/// El merge se calcula en memoria (`merge-tree --write-tree`): un conflicto no toca el checkout
/// ni el índice, así que los cambios locales del usuario nunca pasan por `merge --abort` (que
/// no siempre los puede reconstruir). Sin conflicto, el commit de merge se crea con
/// `commit-tree` y se aplica con `merge --ff-only`, que se niega antes de tocar nada si pisaría
/// un archivo con cambios locales. Devuelve el commit del merge.
pub fn merge_branch(root: &Path, branch: &str, message: &str) -> Result<String, String> {
    if git(root, &["rev-parse", "-q", "--verify", "MERGE_HEAD"]).is_ok() {
        return Err("el repositorio principal tiene un merge a medias: termínalo o abórtalo antes de integrar".into());
    }
    let target = current_branch(root)?;
    let ours = git(root, &["rev-parse", "HEAD"])?.trim().to_string();
    let theirs = resolve_commit(root, branch)?;
    if git(root, &["merge-base", "--is-ancestor", &theirs, &ours]).is_ok() {
        return Err(format!("{branch} ya está integrada en {target}"));
    }
    // Salida: árbol en la primera línea; con conflicto, código 1 y las rutas en conflicto.
    let out = match git(root, &["merge-tree", "--write-tree", "--name-only", "--no-messages", &ours, &theirs]) {
        Ok(o) => o,
        Err(e) => {
            let files: Vec<String> = git_conflicts(root, &ours, &theirs);
            return Err(if files.is_empty() {
                format!("no se pudo calcular el merge: {e}")
            } else {
                format!("conflicto con {target} en {}: no se tocó nada. Crea un intento nuevo desde {target} o integra a mano", files.join(", "))
            });
        }
    };
    let tree = out.lines().next().unwrap_or("").trim().to_string();
    if tree.is_empty() {
        return Err("git merge-tree no devolvió un árbol".into());
    }
    let merge = git(root, &["commit-tree", &tree, "-p", &ours, "-p", &theirs, "-m", message])
        .map_err(|e| {
            if e.contains("Author identity unknown") || e.contains("Please tell me who you are") {
                "Git no tiene tu nombre y correo: configura user.name y user.email (git config --global)".to_string()
            } else {
                format!("no se pudo crear el commit de merge: {e}")
            }
        })?
        .trim()
        .to_string();
    git(root, &["merge", "--ff-only", "--no-verify", "--end-of-options", &merge]).map_err(|e| {
        if e.contains("would be overwritten") || e.contains("sobrescrit") {
            format!("tienes cambios locales en archivos que la integración toca; guárdalos o haz commit y vuelve a integrar. Git: {e}")
        } else {
            format!("no se pudo aplicar el merge en {target}: {e}")
        }
    })?;
    Ok(merge)
}

/// Rutas en conflicto entre dos commits, según `merge-tree` (vacío si no las hay o si falla).
fn git_conflicts(root: &Path, ours: &str, theirs: &str) -> Vec<String> {
    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(root).args(["merge-tree", "--write-tree", "--name-only", "--no-messages", ours, theirs]).stdin(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    match cmd.output() {
        Ok(o) => String::from_utf8_lossy(&o.stdout).lines().skip(1).map(str::trim).filter(|l| !l.is_empty()).map(String::from).collect(),
        Err(_) => vec![],
    }
}

/// Las dos versiones de un archivo para el visor de diff: la del commit base y la del worktree.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilePair {
    pub path: String,
    /// Texto en la base; `None` si el archivo no existía o es binario.
    pub original: Option<String>,
    /// Texto en el worktree; `None` si se borró o es binario.
    pub modified: Option<String>,
    /// Algún lado tiene bytes nulos: no se muestra como texto.
    pub binary: bool,
    /// Los lados solo difieren en los finales de línea (el texto se muestra con `\n`).
    pub eol_only: bool,
}

/// Una ruta relativa al repo, sin `..`, raíz ni prefijos de unidad.
pub(crate) fn plain_relative(path: &str) -> bool {
    use std::path::Component;
    !path.is_empty() && Path::new(path).components().all(|c| matches!(c, Component::Normal(_)))
}

fn view_text(bytes: Vec<u8>) -> (Option<String>, bool) {
    if bytes.contains(&0) {
        (None, true)
    } else {
        (Some(String::from_utf8_lossy(&bytes).into_owned()), false)
    }
}

/// Lee `path` en `base` y en `worktree` para mostrarlo, con las mismas reglas que `review`:
/// ni enlaces ni entradas especiales, nada fuera del worktree, y un límite por lado.
pub fn file_pair(worktree: &Path, base: &str, path: &str) -> Result<FilePair, String> {
    if !plain_relative(path) {
        return Err(format!("ruta no válida: {path}"));
    }
    let too_big = || format!("{path} pasa de {} MiB: no se muestra en el visor", FILE_VIEW_LIMIT / 1024 / 1024);

    // Base: `ls-tree` dice si existe y qué es, sin confundir "no existe" con un fallo de Git.
    let entry = git(worktree, &["ls-tree", "-z", "-l", base, "--", path])?;
    let original = match entry.split('\0').find(|e| !e.is_empty()) {
        None => None,
        Some(e) => {
            // `<modo> <tipo> <objeto> <tamaño>\t<ruta>`
            let meta: Vec<&str> = e.split('\t').next().unwrap_or("").split_whitespace().collect();
            if meta.len() != 4 || meta[1] != "blob" || meta[0] == "120000" {
                return Err(format!("{path} es un enlace o una entrada especial en la base"));
            }
            if meta[3].parse::<u64>().unwrap_or(u64::MAX) > FILE_VIEW_LIMIT {
                return Err(too_big());
            }
            Some(git_bytes(worktree, &["cat-file", "blob", meta[2]])?)
        }
    };

    let full = worktree.join(path);
    let modified = match std::fs::symlink_metadata(&full) {
        Err(_) => None,
        Ok(meta) => {
            let root = std::fs::canonicalize(worktree).map_err(|e| format!("worktree inaccesible: {e}"))?;
            let real = std::fs::canonicalize(&full).map_err(|e| format!("{path}: {e}"))?;
            if !meta.is_file() || meta.file_type().is_symlink() || !real.starts_with(&root) {
                return Err(format!("{path} es un enlace o una entrada especial que Rascal no puede verificar"));
            }
            if meta.len() > FILE_VIEW_LIMIT {
                return Err(too_big());
            }
            Some(std::fs::read(&full).map_err(|e| format!("{path}: {e}"))?)
        }
    };
    if original.is_none() && modified.is_none() {
        return Err(format!("{path} no existe ni en la base ni en el worktree"));
    }

    let raw_differ = original != modified;
    let (original, bin_a) = original.map(view_text).unwrap_or((None, false));
    let (modified, bin_b) = modified.map(view_text).unwrap_or((None, false));
    let lf = |t: Option<String>| t.map(|t| t.replace("\r\n", "\n"));
    let (original, modified) = (lf(original), lf(modified));
    let eol_only = raw_differ && original.is_some() && original == modified;
    Ok(FilePair { path: path.to_string(), original, modified, binary: bin_a || bin_b, eol_only })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::fs;

    /// Repo descartable con un commit: `a.txt`, `del.txt` y `bin.dat`.
    pub(crate) fn temp_repo(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("rascal-git-{name}-{}-{}", std::process::id(), crate::attempt::now_ms()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("a.txt"), "uno\n").unwrap();
        fs::write(dir.join("del.txt"), "borrar\n").unwrap();
        fs::write(dir.join("bin.dat"), [0u8, 1, 2, 3]).unwrap();
        git(&dir, &["init", "-q", "-b", "main"]).unwrap();
        git(&dir, &["config", "core.autocrlf", "false"]).unwrap();
        git(&dir, &["config", "user.name", "t"]).unwrap();
        git(&dir, &["config", "user.email", "t@example.invalid"]).unwrap();
        git(&dir, &["config", "commit.gpgsign", "false"]).unwrap();
        git(&dir, &["add", "."]).unwrap();
        git(&dir, &["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "base"]).unwrap();
        dir
    }

    #[test]
    fn worktree_is_created_then_reused_and_foreign_origins_are_rejected() {
        let repo = temp_repo("wt");
        let root = repo_root(&repo).unwrap();
        let base = resolve_commit(&root, "HEAD").unwrap();
        // Un cambio sin commit en el checkout principal no debe moverse.
        fs::write(repo.join("a.txt"), "local\n").unwrap();
        let wt = repo.with_extension("wt").join("t-1");
        assert_eq!(ensure_worktree(&root, &wt, "rascal/t-1", &base).unwrap(), WorktreeOutcome::Created);
        assert_eq!(fs::read_to_string(wt.join("a.txt")).unwrap(), "uno\n");
        assert_eq!(fs::read_to_string(repo.join("a.txt")).unwrap(), "local\n");
        assert_eq!(ensure_worktree(&root, &wt, "rascal/t-1", &base).unwrap(), WorktreeOutcome::Reused, "reintento sin duplicar");
        assert!(ensure_worktree(&root, &wt, "rascal/otra", &base).unwrap_err().contains("otra rama"));
        let other = repo.with_extension("wt").join("t-2");
        assert!(ensure_worktree(&root, &other, "rascal/t-1", &base).unwrap_err().contains("ya existe"), "rama ya usada");
        fs::create_dir_all(repo.with_extension("wt").join("ajena")).unwrap();
        assert!(ensure_worktree(&root, &repo.with_extension("wt").join("ajena"), "rascal/t-3", &base).unwrap_err().contains("no es un worktree"));
        assert!(resolve_commit(&root, "no-existe").is_err());
    }

    #[test]
    fn review_sees_edits_additions_deletions_and_binaries() {
        let repo = temp_repo("review");
        let base = resolve_commit(&repo, "HEAD").unwrap();
        let clean = review(&repo, &base).unwrap();
        assert!(clean.files.is_empty() && clean.diff.is_empty());

        fs::write(repo.join("a.txt"), "dos\n").unwrap();
        fs::write(repo.join("nuevo.txt"), "hola\n").unwrap();
        fs::remove_file(repo.join("del.txt")).unwrap();
        fs::write(repo.join("bin.dat"), [0u8, 9, 9]).unwrap();
        let r1 = review(&repo, &base).unwrap();
        let kinds: Vec<_> = r1.files.iter().map(|f| (f.path.as_str(), f.kind)).collect();
        assert_eq!(
            kinds,
            [("a.txt", ChangeKind::Modified), ("bin.dat", ChangeKind::Modified), ("del.txt", ChangeKind::Deleted), ("nuevo.txt", ChangeKind::Untracked)]
        );
        assert!(r1.files.iter().find(|f| f.path == "bin.dat").unwrap().binary);
        assert!(r1.diff.contains("+++ nuevo.txt (archivo nuevo)\nhola"));
        assert_ne!(r1.fingerprint, clean.fingerprint);

        // Cambiar solo el contenido de un archivo nuevo cambia la huella.
        fs::write(repo.join("nuevo.txt"), "adiós\n").unwrap();
        let r2 = review(&repo, &base).unwrap();
        assert_ne!(r1.fingerprint, r2.fingerprint);
        // Sin cambios, la huella es estable.
        assert_eq!(review(&repo, &base).unwrap().fingerprint, r2.fingerprint);
        // Revisar no prepara nada en el índice.
        assert!(git(&repo, &["diff", "--cached", "--name-only"]).unwrap().trim().is_empty());
    }

    #[test]
    fn approval_commit_matches_the_review_with_autocrlf() {
        // Git para Windows trae core.autocrlf=true: el worktree tiene CRLF y el commit guarda LF.
        let repo = temp_repo("crlf");
        git(&repo, &["config", "core.autocrlf", "true"]).unwrap();
        let base = resolve_commit(&repo, "HEAD").unwrap();
        let wt = repo.with_extension("wt").join("c-1");
        ensure_worktree(&repo, &wt, "rascal/c-1", &base).unwrap();
        fs::write(wt.join("a.txt"), "uno\r\ndos\r\n").unwrap();
        // Un agente que escribe LF en un checkout CRLF: también se guarda tal cual en el commit.
        fs::write(wt.join("nuevo.txt"), "hola\n").unwrap();
        let r = review(&wt, &base).unwrap();
        let head = commit_all(&wt, "c-1: prueba").unwrap();
        let reviewed: Vec<_> = r.files.iter().map(|f| (f.path.clone(), f.sha256.clone())).collect();
        assert_eq!(committed_files(&wt, &base, &head).unwrap(), reviewed);
        assert_eq!(git_bytes(&wt, &["cat-file", "blob", &format!("{head}:a.txt")]).unwrap(), b"uno\ndos\n", "el commit guarda LF");

        // Si el archivo cambia después de revisar, el commit ya no es lo revisado.
        fs::write(wt.join("a.txt"), "uno\r\ntres\r\n").unwrap();
        assert_ne!(committed_files(&wt, &base, &head).unwrap(), reviewed);
    }

    #[test]
    fn commit_and_merge_carry_exactly_the_reviewed_files() {
        let repo = temp_repo("merge");
        let base = resolve_commit(&repo, "HEAD").unwrap();
        let wt = repo.with_extension("wt").join("m-1");
        ensure_worktree(&repo, &wt, "rascal/m-1", &base).unwrap();
        fs::write(wt.join("a.txt"), "dos\n").unwrap();
        fs::write(wt.join("nuevo.txt"), "hola\n").unwrap();
        fs::remove_file(wt.join("del.txt")).unwrap();
        let r = review(&wt, &base).unwrap();
        let head = commit_all(&wt, "m-1: prueba").unwrap();
        let reviewed: Vec<_> = r.files.iter().map(|f| (f.path.clone(), f.sha256.clone())).collect();
        assert_eq!(committed_files(&wt, &base, &head).unwrap(), reviewed);
        assert!(git(&wt, &["status", "--porcelain"]).unwrap().trim().is_empty());

        // Un cambio local sin relación en el checkout principal se respeta.
        fs::write(repo.join("bin.dat"), [7u8, 7]).unwrap();
        assert_eq!(current_branch(&repo).unwrap(), "main");
        let merge = merge_branch(&repo, "rascal/m-1", "Integra m-1").unwrap();
        assert_eq!(fs::read_to_string(repo.join("nuevo.txt")).unwrap(), "hola\n");
        assert_eq!(fs::read(repo.join("bin.dat")).unwrap(), [7u8, 7]);
        assert_eq!(git(&repo, &["rev-parse", "HEAD^2"]).unwrap().trim(), head);
        assert_ne!(merge, head);

        // Conflicto: se aborta y el checkout queda limpio en el commit del merge anterior.
        let wt2 = repo.with_extension("wt").join("m-2");
        ensure_worktree(&repo, &wt2, "rascal/m-2", &base).unwrap();
        fs::write(wt2.join("a.txt"), "tres\n").unwrap();
        commit_all(&wt2, "m-2").unwrap();
        let e = merge_branch(&repo, "rascal/m-2", "Integra m-2").unwrap_err();
        assert!(e.contains("conflicto") && e.contains("a.txt"), "{e}");
        assert!(git(&repo, &["rev-parse", "-q", "--verify", "MERGE_HEAD"]).is_err());
        assert_eq!(git(&repo, &["rev-parse", "HEAD"]).unwrap().trim(), merge);
        assert_eq!(fs::read_to_string(repo.join("a.txt")).unwrap(), "dos\n");
        assert_eq!(fs::read(repo.join("bin.dat")).unwrap(), [7u8, 7], "el cambio local sobrevive al conflicto");
        assert!(merge_branch(&repo, "rascal/m-1", "otra vez").unwrap_err().contains("ya está integrada"));

        // Un cambio local en un archivo que la integración toca: se niega sin tocar nada.
        let wt3 = repo.with_extension("wt").join("m-3");
        ensure_worktree(&repo, &wt3, "rascal/m-3", &merge).unwrap();
        fs::write(wt3.join("nuevo.txt"), "otro\n").unwrap();
        commit_all(&wt3, "m-3").unwrap();
        fs::write(repo.join("nuevo.txt"), "mío\n").unwrap();
        assert!(merge_branch(&repo, "rascal/m-3", "Integra m-3").unwrap_err().contains("cambios locales"));
        assert_eq!(fs::read_to_string(repo.join("nuevo.txt")).unwrap(), "mío\n");
        assert_eq!(git(&repo, &["rev-parse", "HEAD"]).unwrap().trim(), merge);
    }

    #[test]
    fn file_pair_reads_both_sides_and_refuses_unsafe_paths() {
        let repo = temp_repo("pair");
        let base = resolve_commit(&repo, "HEAD").unwrap();
        fs::write(repo.join("a.txt"), "dos\n").unwrap();
        fs::remove_file(repo.join("del.txt")).unwrap();
        fs::write(repo.join("nuevo.txt"), "hola\n").unwrap();

        let p = file_pair(&repo, &base, "a.txt").unwrap();
        assert_eq!((p.original.as_deref(), p.modified.as_deref(), p.binary, p.eol_only), (Some("uno\n"), Some("dos\n"), false, false));
        let p = file_pair(&repo, &base, "del.txt").unwrap();
        assert_eq!((p.original.as_deref(), p.modified), (Some("borrar\n"), None));
        let p = file_pair(&repo, &base, "nuevo.txt").unwrap();
        assert_eq!((p.original, p.modified.as_deref()), (None, Some("hola\n")));
        let p = file_pair(&repo, &base, "bin.dat").unwrap();
        assert!(p.binary && p.original.is_none() && p.modified.is_none());

        // Solo finales de línea: mismo texto, marcado.
        fs::write(repo.join("a.txt"), "uno\r\n").unwrap();
        let p = file_pair(&repo, &base, "a.txt").unwrap();
        assert!(p.eol_only);
        assert_eq!(p.original, p.modified);

        assert!(file_pair(&repo, &base, "no-existe.txt").is_err());
        for bad in ["../fuera.txt", "", "/abs.txt", "a/../../b"] {
            assert!(file_pair(&repo, &base, bad).unwrap_err().contains("no válida"), "{bad}");
        }
        fs::write(repo.join("grande.txt"), vec![b'x'; FILE_VIEW_LIMIT as usize + 1]).unwrap();
        assert!(file_pair(&repo, &base, "grande.txt").unwrap_err().contains("MiB"));
    }
}
