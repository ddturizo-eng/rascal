use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use rascal_core::pty::{PtyId, PtyManager};
use rascal_core::shell::Shell;
use serde::{Deserialize, Serialize};
use tauri::ipc::{Channel, InvokeBody, InvokeResponseBody, Request, Response};
use tauri::{AppHandle, Manager, RunEvent, State};

mod agent;
mod checks;
mod design;
mod notify;
mod services;
mod task_tools;
mod tasks;

#[derive(Clone, Serialize)]
struct ExitEvent {
    code: Option<u32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Opened {
    id: PtyId,
    /// `true` si el shell ya estaba vivo (la ventana se recargó).
    reattached: bool,
    /// `true` si se cargó el scrollback de una ejecución anterior.
    restored: bool,
}

/// Proyecto con su carpeta y su shell. Por ahora se leen de `projects.json`
/// en la carpeta de datos de la app.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Project {
    id: String,
    name: String,
    root: String,
    #[serde(default)]
    shell: Option<String>,
    #[serde(default)]
    services: Vec<services::ServiceConfig>,
    /// Check obligatorio para cerrar intentos (SPEC-004).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    check: Option<checks::CheckConfig>,
    /// Perfil y modo de permisos de Claude Code. Sin él: aislado y `default`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    claude: Option<rascal_core::adapter::ClaudeOptions>,
    /// Modelo y esfuerzo de OpenCode. Sin él: los de la configuración de OpenCode.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    opencode: Option<rascal_core::opencode::OpenCodeOptions>,
}

/// Último scrollback serializado por xterm para cada panel. Se escribe en disco al
/// cerrar la app. Es texto con secuencias SGR, sin posiciones absolutas de cursor, así
/// que se puede repetir en otra ejecución y con otro tamaño de terminal.
#[derive(Default)]
struct Scrollback(Mutex<HashMap<String, String>>);

/// Carpeta de datos: `projects.json`, el registro de intentos, scrollback. `RASCAL_DATA_DIR`
/// la cambia, para que las pruebas de extremo a extremo no toquen los datos del usuario.
pub(crate) fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(dir) = std::env::var_os("RASCAL_DATA_DIR").filter(|d| !d.is_empty()) {
        return Ok(PathBuf::from(dir));
    }
    app.path().app_data_dir().map_err(|e| e.to_string())
}

/// Archivo de scrollback de un panel. La clave se limpia para usarla como nombre.
fn scrollback_path(app: &AppHandle, key: &str) -> Result<PathBuf, String> {
    let safe: String = key.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect();
    Ok(data_dir(app)?.join("scrollback").join(format!("{safe}.vt")))
}

/// Va entre el scrollback guardado y el shell nuevo. Sale de la pantalla alternativa
/// por si acaso (`?1047l` y no `?1049l`, que movería el cursor), empuja el historial al scrollback con saltos de línea y deja la pantalla vacía con el
/// cursor arriba a la izquierda. ConPTY asume ese estado al arrancar; si no se cumple,
/// pinta encima del historial. Gris (`90m`) y no atenuado: WebGL pinta fondo negro con `2m`.
fn restore_separator(rows: u16) -> Vec<u8> {
    let mut sep = b"\x1b[?1047l\x1b[0m\r\n\x1b[90m\xe2\x94\x80\xe2\x94\x80 scrollback de la sesi\xc3\xb3n anterior \xe2\x94\x80\xe2\x94\x80\x1b[0m\r\n".to_vec();
    sep.extend(std::iter::repeat_n(b"\r\n".as_slice(), rows as usize).flatten());
    // Por si `rows` era menor que la pantalla real: se borra lo que quede visible.
    sep.extend_from_slice(b"\x1b[2J\x1b[H");
    sep
}

/// Abre el shell del panel `key` o lo encuentra si sigue vivo.
/// La salida se recibe después con `pty_attach`.
#[tauri::command]
fn pty_open(
    app: AppHandle,
    pty: State<'_, PtyManager>,
    key: String,
    cols: u16,
    rows: u16,
    cwd: Option<String>,
    shell: Option<String>,
) -> Result<Opened, String> {
    if let Some(id) = pty.find(&key) {
        if pty.is_running(id) {
            let _ = pty.resize(id, cols, rows);
        }
        return Ok(Opened { id, reattached: true, restored: false });
    }
    // Vacío o "~" es la carpeta de usuario.
    let home = || std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from);
    let cwd = match cwd.as_deref().map(str::trim) {
        None | Some("") | Some("~") => home(),
        Some(c) => Some(PathBuf::from(c)),
    };
    let mut preload = std::fs::read(scrollback_path(&app, &key)?).unwrap_or_default();
    let restored = !preload.is_empty();
    if restored {
        preload.extend(restore_separator(rows));
    }
    let opts = Shell::parse(shell.as_deref()).into_options(cols, rows, cwd);
    let id = pty.spawn(Some(key), opts, preload).map_err(|e| e.to_string())?;
    Ok(Opened { id, reattached: false, restored })
}

/// Conecta la UI. Devuelve la salida acumulada como bytes (ArrayBuffer en JS);
/// la salida nueva llega por `on_data` y el fin del proceso por `on_exit`.
#[tauri::command]
fn pty_attach(pty: State<'_, PtyManager>, id: PtyId, on_data: Channel, on_exit: Channel<ExitEvent>) -> Result<Response, String> {
    let snapshot = pty
        .attach(
            id,
            Box::new(move |bytes| {
                let _ = on_data.send(InvokeResponseBody::Raw(bytes.to_vec()));
            }),
            Box::new(move |code| {
                let _ = on_exit.send(ExitEvent { code });
            }),
        )
        .map_err(|e| e.to_string())?;
    Ok(Response::new(snapshot))
}

/// La ventana se cargó de nuevo: las conexiones anteriores ya no tienen receptor.
#[tauri::command]
fn pty_detach_all(pty: State<'_, PtyManager>) {
    pty.detach_all();
}

/// La UI manda el scrollback serializado de un panel (con retardo tras cada salida).
#[tauri::command]
fn pty_scrollback_set(store: State<'_, Scrollback>, key: String, data: String) {
    store.0.lock().unwrap().insert(key, data);
}

#[tauri::command]
fn pty_write(pty: State<'_, PtyManager>, id: PtyId, data: String) -> Result<(), String> {
    pty.write(id, data.as_bytes()).map_err(|e| e.to_string())
}

#[tauri::command]
fn pty_resize(pty: State<'_, PtyManager>, id: PtyId, cols: u16, rows: u16) -> Result<(), String> {
    pty.resize(id, cols, rows).map_err(|e| e.to_string())
}

/// Cierra el panel `key`: mata el shell, olvida la sesión y borra su scrollback.
#[tauri::command]
fn pty_close(app: AppHandle, pty: State<'_, PtyManager>, store: State<'_, Scrollback>, key: String) -> Result<(), String> {
    store.0.lock().unwrap().remove(&key);
    if let Some(id) = pty.find(&key) {
        pty.close(id).map_err(|e| e.to_string())?;
    }
    match std::fs::remove_file(scrollback_path(&app, &key)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

/// Lista de proyectos. Si no existe el archivo, se crea con este repositorio.
#[tauri::command]
fn projects_list(app: AppHandle) -> Result<Vec<Project>, String> {
    load_projects(&app)
}

fn load_projects(app: &AppHandle) -> Result<Vec<Project>, String> {
    let path = data_dir(app)?.join("projects.json");
    if let Ok(raw) = std::fs::read_to_string(&path) {
        return serde_json::from_str(&raw).map_err(|e| format!("{}: {e}", path.display()));
    }
    let seed = vec![Project { id: "rascal".into(), name: "Rascal".into(), root: repo_root(), shell: None, services: vec![], check: None, claude: None, opencode: None }];
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, serde_json::to_string_pretty(&seed).unwrap()).map_err(|e| e.to_string())?;
    Ok(seed)
}

/// Cambia las opciones de Claude de un proyecto. Edita solo la clave `claude` de
/// `projects.json`, para no perder lo que Rascal no conoce. Valen desde la próxima sesión.
#[tauri::command]
fn project_set_claude(app: AppHandle, project: String, options: rascal_core::adapter::ClaudeOptions) -> Result<(), String> {
    save_claude_options(&app, &project, &options)
}

pub(crate) fn save_opencode_options(app: &AppHandle, project: &str, options: &rascal_core::opencode::OpenCodeOptions) -> Result<(), String> {
    set_project_key(app, project, "opencode", Some(serde_json::to_value(options).map_err(|e| e.to_string())?))
}

pub(crate) fn save_claude_options(app: &AppHandle, project: &str, options: &rascal_core::adapter::ClaudeOptions) -> Result<(), String> {
    set_project_key(app, project, "claude", Some(serde_json::to_value(options).map_err(|e| e.to_string())?))
}

/// Shell de las terminales nuevas del proyecto: `pwsh`, `powershell`, `cmd`, un ejecutable, o
/// nada para el predeterminado. Las terminales abiertas siguen con el suyo.
#[tauri::command]
fn project_set_shell(app: AppHandle, project: String, shell: Option<String>) -> Result<(), String> {
    let shell = shell.map(|s| s.trim().to_string()).filter(|s| !s.is_empty() && s != "default");
    set_project_key(&app, &project, "shell", shell.map(serde_json::Value::String))
}

/// Reemplaza los servicios del proyecto. Solo con todos detenidos: renombrar o quitar uno en
/// marcha dejaría su proceso sin entrada en el panel.
#[tauri::command]
fn project_set_services(
    app: AppHandle,
    sup: State<'_, rascal_core::process::Supervisor>,
    project: String,
    services: Vec<services::ServiceConfig>,
) -> Result<(), String> {
    services::validate(&services)?;
    let prefix = format!("{project}/");
    if sup.list().iter().any(|r| r.key.starts_with(&prefix) && r.status.is_active()) {
        return Err("detén los servicios de este proyecto antes de cambiarlos".into());
    }
    let value = if services.is_empty() { None } else { Some(serde_json::to_value(&services).map_err(|e| e.to_string())?) };
    set_project_key(&app, &project, "services", value)
}

/// Cambia (o quita, con `None`) una clave de un proyecto en `projects.json`, sin tocar el resto
/// del archivo. Escribe en un temporal y lo renombra.
fn set_project_key(app: &AppHandle, project: &str, key: &str, value: Option<serde_json::Value>) -> Result<(), String> {
    let (path, mut doc) = read_projects_doc(app)?;
    let entry = doc
        .as_array_mut()
        .and_then(|list| list.iter_mut().find(|p| p.get("id").and_then(|v| v.as_str()) == Some(project)))
        .and_then(|p| p.as_object_mut())
        .ok_or_else(|| format!("proyecto {project} no existe"))?;
    match value {
        Some(v) => entry.insert(key.into(), v),
        None => entry.remove(key),
    };
    write_projects_doc(&path, &doc)
}

/// Lee `projects.json` como JSON genérico, para editarlo sin perder claves que Rascal no conoce.
fn read_projects_doc(app: &AppHandle) -> Result<(PathBuf, serde_json::Value), String> {
    load_projects(app)?;
    let path = data_dir(app)?.join("projects.json");
    let raw = std::fs::read_to_string(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    let doc = serde_json::from_str(&raw).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok((path, doc))
}

/// Escribe en un temporal y lo renombra: una caída no deja el archivo a medias.
fn write_projects_doc(path: &Path, doc: &serde_json::Value) -> Result<(), String> {
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_string_pretty(doc).unwrap()).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

/// Registra un proyecto (SPEC-001). `path` puede ser cualquier carpeta del repositorio: se
/// guarda su raíz. Rechaza carpetas que no son un checkout principal con commits y repos ya
/// registrados por otra ruta. Sin nombre, usa el de la carpeta.
#[tauri::command(async)]
fn project_add(app: AppHandle, agents: State<'_, agent::Agents>, path: String, name: Option<String>) -> Result<Project, String> {
    use rascal_core::project::{new_id, resolve_new, same_path};
    let projects = load_projects(&app)?;
    let existing: Vec<(String, PathBuf)> = projects.iter().map(|p| (p.name.clone(), PathBuf::from(&p.root))).collect();
    let root = resolve_new(Path::new(path.trim()), &existing)?;
    let name = name.map(|n| n.trim().to_string()).filter(|n| !n.is_empty()).unwrap_or_else(|| {
        root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "Proyecto".into())
    });
    // Un id con intentos o tareas de otro repositorio (un proyecto quitado antes) no se reutiliza:
    // sus datos aparecerían en el nuevo.
    let store = agents.attempts().ok();
    let taken = |id: &str| {
        projects.iter().any(|p| p.id == id)
            || store.as_ref().is_some_and(|s| {
                let attempts = s.list(id).unwrap_or_default();
                let foreign = attempts.iter().any(|a| !same_path(&a.repo, &root));
                foreign || (attempts.is_empty() && !s.tasks(id).unwrap_or_default().is_empty())
            })
    };
    let id = new_id(&name, taken);
    let project = Project { id, name, root: root.to_string_lossy().into_owned(), shell: None, services: vec![], check: None, claude: None, opencode: None };
    let (file, mut doc) = read_projects_doc(&app)?;
    doc.as_array_mut().ok_or("projects.json no es una lista")?.push(serde_json::to_value(&project).map_err(|e| e.to_string())?);
    write_projects_doc(&file, &doc)?;
    Ok(project)
}

/// Quita un proyecto de la lista. No borra nada del disco: el repositorio, los worktrees, los
/// intentos y las tareas quedan; al volver a registrarlo se recuperan. Solo sin sesión de
/// agente ni servicios activos en el proyecto.
#[tauri::command]
fn project_remove(app: AppHandle, agents: State<'_, agent::Agents>, sup: State<'_, rascal_core::process::Supervisor>, id: String) -> Result<(), String> {
    if agents.session_open(&id) {
        return Err("cierra la sesión del agente de este proyecto antes de quitarlo".into());
    }
    let prefix = format!("{id}/");
    if sup.list().iter().any(|r| r.key.starts_with(&prefix) && r.status.is_active()) {
        return Err("detén los servicios de este proyecto antes de quitarlo".into());
    }
    let (file, mut doc) = read_projects_doc(&app)?;
    let list = doc.as_array_mut().ok_or("projects.json no es una lista")?;
    let before = list.len();
    list.retain(|p| p.get("id").and_then(|v| v.as_str()) != Some(id.as_str()));
    if list.len() == before {
        return Err(format!("proyecto {id} no existe"));
    }
    write_projects_doc(&file, &doc)
}

/// Abre en VS Code la raíz del proyecto o, con `attempt`, el worktree de ese intento. La ruta
/// se resuelve aquí: la UI no manda rutas.
#[tauri::command(async)]
fn open_in_editor(app: AppHandle, agents: State<'_, agent::Agents>, project: String, attempt: Option<i64>) -> Result<(), String> {
    let folder = match attempt {
        Some(id) => {
            let a = agents.attempts()?.get(id)?;
            if a.project != project {
                return Err(format!("el intento {} no es de este proyecto", a.name));
            }
            a.worktree
        }
        None => agent::project_root(&app, &project)?,
    };
    let editor = rascal_core::editor::default_editor().ok_or("no se encontró VS Code: instálalo, añade `code` al PATH o define RASCAL_EDITOR con la ruta del editor")?;
    rascal_core::editor::open_folder(&editor, &folder)
}

/// Rama actual del checkout principal del proyecto, o el commit corto si no hay rama.
#[tauri::command(async)]
fn project_branch(app: AppHandle, id: String) -> Result<String, String> {
    let root = agent::project_root(&app, &id)?;
    let branch = rascal_core::git::git(&root, &["rev-parse", "--abbrev-ref", "HEAD"])?.trim().to_string();
    if branch == "HEAD" {
        return Ok(rascal_core::git::git(&root, &["rev-parse", "--short", "HEAD"])?.trim().to_string());
    }
    Ok(branch)
}

/// Ramas locales del checkout principal, para elegir la base de un intento nuevo. Sin las de
/// Rascal (`rascal/…`), que son de intentos. La actual va primero.
#[tauri::command(async)]
fn project_branches(app: AppHandle, id: String) -> Result<Vec<String>, String> {
    let root = agent::project_root(&app, &id)?;
    let current = rascal_core::git::git(&root, &["symbolic-ref", "--quiet", "--short", "HEAD"]).map(|b| b.trim().to_string()).ok();
    let out = rascal_core::git::git(&root, &["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/heads"])?;
    let mut branches: Vec<String> = out.lines().map(str::trim).filter(|b| !b.is_empty() && !b.starts_with("rascal/")).map(String::from).collect();
    if let Some(cur) = current {
        branches.retain(|b| *b != cur);
        branches.insert(0, cur);
    }
    Ok(branches)
}

/// Raíz del repositorio en desarrollo (`src-tauri/..`).
fn repo_root() -> String {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap_or(Path::new("."));
    root.to_string_lossy().into_owned()
}

/// Guarda el scrollback de cada terminal abierta para mostrarlo al volver a abrir la app.
fn save_scrollback(app: &AppHandle) {
    let pty = app.state::<PtyManager>();
    let saved = std::mem::take(&mut *app.state::<Scrollback>().0.lock().unwrap());
    for (key, text) in saved.into_iter().filter(|(k, _)| pty.find(k).is_some()) {
        if let Ok(path) = scrollback_path(app, &key) {
            if let Some(dir) = path.parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            let _ = std::fs::write(path, text);
        }
    }
}

/// Fondo de pantalla elegido por el usuario, guardado en la carpeta de datos.
fn wallpaper_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join("wallpaper"))
}

/// Guarda la imagen de fondo. El cuerpo de la petición son los bytes crudos.
#[tauri::command]
fn wallpaper_set(app: AppHandle, request: Request<'_>) -> Result<(), String> {
    let InvokeBody::Raw(bytes) = request.body() else { return Err("se esperaban bytes".into()) };
    const MAX: usize = 25 * 1024 * 1024;
    if bytes.is_empty() || bytes.len() > MAX {
        return Err("la imagen debe pesar entre 1 byte y 25 MB".into());
    }
    let path = wallpaper_path(&app)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(path, bytes).map_err(|e| e.to_string())
}

/// Devuelve la imagen de fondo, o cero bytes si no hay.
#[tauri::command]
fn wallpaper_get(app: AppHandle) -> Result<Response, String> {
    Ok(Response::new(std::fs::read(wallpaper_path(&app)?).unwrap_or_default()))
}

#[tauri::command]
fn wallpaper_clear(app: AppHandle) -> Result<(), String> {
    match std::fs::remove_file(wallpaper_path(&app)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

/// Aplica el efecto de vidrio de Windows 11 a la ventana principal.
/// Devuelve "mica", "acrylic" o "none" para que la UI elija su fondo.
#[tauri::command]
fn window_vibrancy(app: AppHandle) -> String {
    #[cfg(windows)]
    {
        if let Some(win) = app.get_webview_window("main") {
            let mode = std::env::var("RASCAL_VIBRANCY").unwrap_or_else(|_| "mica".into());
            let applied = match mode.as_str() {
                "acrylic" => window_vibrancy::apply_acrylic(&win, Some((16, 16, 18, 140))).map(|_| "acrylic"),
                "none" => Ok("none"),
                _ => window_vibrancy::apply_mica(&win, Some(true)).map(|_| "mica"),
            };
            return applied.unwrap_or("none").to_string();
        }
    }
    let _ = app;
    "none".into()
}

pub fn run() {
    let app = tauri::Builder::default()
        // Selector de carpeta para registrar proyectos.
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .manage(notify::Notifier::default())
        .manage(PtyManager::new())
        .manage(Scrollback::default())
        .manage(rascal_core::process::Supervisor::new())
        .manage(agent::Agents::default())
        .manage(checks::Checks::default())
        .setup(|app| {
            // Registro de intentos y procesos de agentes que una ejecución anterior no confirmó como detenidos.
            let handle = app.handle().clone();
            std::thread::spawn(move || agent::init(&handle));
            tasks::start_export_loop(app.handle().clone());
            notify::init(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            pty_open,
            pty_attach,
            pty_detach_all,
            pty_scrollback_set,
            pty_write,
            pty_resize,
            pty_close,
            projects_list,
            project_set_claude,
            project_set_shell,
            project_set_services,
            project_add,
            project_remove,
            project_branch,
            project_branches,
            open_in_editor,
            checks::project_set_check,
            wallpaper_set,
            wallpaper_get,
            wallpaper_clear,
            services::services_subscribe,
            services::services_list,
            services::service_start,
            services::service_stop,
            services::service_logs,
            agent::agent_subscribe,
            agent::agent_list,
            agent::agent_start,
            agent::agent_send,
            agent::agent_account,
            agent::agent_decide,
            agent::agent_cancel,
            agent::agent_stop,
            agent::agent_set_mode,
            agent::agent_set_model,
            agent::agent_set_effort,
            agent::claude_catalog,
            agent::opencode_catalog,
            agent::opencode_set_model,
            agent::opencode_set_effort,
            agent::opencode_set_mode,
            agent::attempt_list,
            agent::attempt_select,
            agent::attempt_review,
            agent::attempt_file,
            checks::check_status,
            checks::check_run,
            checks::check_cancel,
            checks::attempt_close,
            checks::attempt_integrate,
            notify::notifications_get,
            notify::notifications_set,
            tasks::tasks_list,
            tasks::task_create,
            tasks::task_update,
            tasks::task_mark,
            tasks::attempt_set_task,
            tasks::tasks_export,
            agent::agent_image,
            design::design_open,
            design::design_bounds,
            design::design_nav,
            design::design_url,
            design::design_cdp,
            design::design_capture,
            design::design_refs,
            design::design_ref_image,
            design::design_ref_update,
            design::design_ref_delete,
            window_vibrancy
        ])
        .build(tauri::generate_context!())
        .expect("error al construir Rascal");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            // Primero se guarda el scrollback; después ningún shell queda vivo.
            save_scrollback(handle);
            handle.state::<PtyManager>().kill_all();
            // Los servicios mueren con sus Job Objects; aquí se detienen de forma ordenada.
            handle.state::<rascal_core::process::Supervisor>().stop_all();
            // Las sesiones de Codex se cierran confirmando; lo que no se confirme queda en su registro.
            agent::stop_all(handle);
        }
    });
}
