//! Design: dos webviews hijos de la ventana principal, Referencias y Preview, colocados encima
//! de su panel del dock. Una página de terceros (Dribbble, Mobbin…) no deja meterse en un
//! `iframe`, y la Preview de un servidor local en `iframe` sería de otro origen: no se podría
//! capturar ni leer su consola. Por eso son webviews propios, y Rascal los maneja desde Rust con
//! el protocolo de DevTools de WebView2 (`CallDevToolsProtocolMethod`).
//!
//! Ninguna de esas páginas recibe acceso a Rascal: Tauri rechaza los comandos propios que llegan
//! desde un origen remoto si ninguna capacidad `remote` los permite (y no hay ninguna). Además se
//! rechaza abrir el origen de la propia interfaz de Rascal, que sí es local.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc;
use std::time::Duration;

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::ipc::Response;
use tauri::webview::{NewWindowFeatures, NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Rect, Url, WebviewBuilder, WebviewUrl, WebviewWindowBuilder};

/// Etiqueta del webview de cada vista. Solo hay dos.
fn label(kind: &str) -> Result<&'static str, String> {
    match kind {
        "refs" => Ok("design-refs"),
        "preview" => Ok("design-preview"),
        _ => Err(format!("vista de Design desconocida: {kind}")),
    }
}

fn kind_of(label: &str) -> &'static str {
    if label == "design-refs" { "refs" } else { "preview" }
}

/// Solo http(s), y nunca el origen de la interfaz de Rascal (en desarrollo, `devUrl`).
fn checked_url(app: &AppHandle, raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw.trim()).map_err(|_| format!("dirección no válida: {raw}"))?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err("solo se abren direcciones http o https".into());
    }
    if let Some(dev) = app.config().build.dev_url.as_ref() {
        if dev.origin() == url.origin() {
            return Err("esa es la dirección de la propia interfaz de Rascal".into());
        }
    }
    if url.host_str().is_some_and(|h| h == "tauri.localhost" || h == "ipc.localhost") {
        return Err("esa es una dirección interna de Rascal".into());
    }
    Ok(url)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PageEvent {
    kind: &'static str,
    url: String,
    loading: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TitleEvent {
    kind: &'static str,
    title: String,
}

/// Abre una dirección en la vista; la crea oculta la primera vez. La UI la coloca después con
/// [`design_bounds`].
#[tauri::command]
pub async fn design_open(app: AppHandle, kind: String, url: String) -> Result<(), String> {
    let label = label(&kind)?;
    let url = checked_url(&app, &url)?;
    if let Some(wv) = app.get_webview(label) {
        return wv.navigate(url).map_err(|e| e.to_string());
    }
    let window = app.get_window("main").ok_or("no hay ventana principal")?;
    let handle = app.clone();
    let builder = WebviewBuilder::new(label, WebviewUrl::External(url))
        .on_new_window(move |url, features| new_window(&handle, label, url, features))
        .on_page_load(|wv, p| {
            let _ = wv.emit("design://page", PageEvent { kind: kind_of(wv.label()), url: p.url().to_string(), loading: p.event() == PageLoadEvent::Started });
        })
        .on_document_title_changed(|wv, title| {
            let _ = wv.emit("design://title", TitleEvent { kind: kind_of(wv.label()), title });
        });
    let wv = window.add_child(builder, PhysicalPosition::new(0, 0), PhysicalSize::new(1, 1)).map_err(|e| e.to_string())?;
    let _ = wv.hide();
    #[cfg(windows)]
    cdp::listen_console(&app, &wv);
    Ok(())
}

static POPUPS: AtomicU32 = AtomicU32::new(0);

/// `window.open` desde una vista. Con tamaño pedido (lo que hacen los inicios de sesión con
/// Google, GitHub o Apple: `window.open(url, nombre, "width=…,height=…")`) es una ventana
/// emergente de verdad: mismo entorno de WebView2 y `window.opener` intacto, para que la página
/// reciba el resultado y la ventana se cierre sola. Sin tamaño (`target=_blank`), se abre en la
/// misma vista en vez de soltar ventanas.
fn new_window(app: &AppHandle, label: &str, url: Url, features: NewWindowFeatures) -> NewWindowResponse<tauri::Wry> {
    if features.size().is_none() {
        if let (Some(wv), Ok(url)) = (app.get_webview(label), checked_url(app, url.as_str())) {
            let _ = wv.navigate(url);
        }
        return NewWindowResponse::Deny;
    }
    match popup(app, &url, features) {
        Ok(window) => {
            #[cfg(windows)]
            cdp::close_on_request(&window);
            NewWindowResponse::Create { window }
        }
        Err(_) => NewWindowResponse::Deny,
    }
}

fn popup(app: &AppHandle, url: &Url, features: NewWindowFeatures) -> tauri::Result<tauri::WebviewWindow> {
    let n = POPUPS.fetch_add(1, Ordering::Relaxed);
    let centered = features.position().is_none();
    // Sin URL inicial: WebView2 carga la petición en el webview que se le entrega.
    let mut b = WebviewWindowBuilder::new(app, format!("design-popup-{n}"), WebviewUrl::External("about:blank".parse().expect("about:blank")))
        .window_features(features)
        .title(url.host_str().unwrap_or("Rascal"))
        .min_inner_size(320.0, 240.0)
        .on_document_title_changed(|w, title| {
            let _ = w.set_title(&title);
        })
        // Una emergente que abre otra: en la misma ventana.
        .on_new_window(|_, _| NewWindowResponse::Deny);
    if centered {
        b = b.center();
    }
    if let Some(main) = app.get_webview_window("main") {
        b = b.parent(&main)?;
    }
    b.build()
}

/// Coloca la vista en píxeles físicos del área cliente, o la oculta.
#[tauri::command]
pub fn design_bounds(app: AppHandle, kind: String, x: f64, y: f64, width: f64, height: f64, visible: bool) -> Result<(), String> {
    let Some(wv) = app.get_webview(label(&kind)?) else { return Ok(()) };
    if !visible || width < 2.0 || height < 2.0 {
        return wv.hide().map_err(|e| e.to_string());
    }
    let bounds = Rect { position: PhysicalPosition::new(x.round() as i32, y.round() as i32).into(), size: PhysicalSize::new(width.round() as u32, height.round() as u32).into() };
    wv.set_bounds(bounds).map_err(|e| e.to_string())?;
    wv.show().map_err(|e| e.to_string())
}

/// Atrás, adelante o recargar.
#[tauri::command]
pub fn design_nav(app: AppHandle, kind: String, action: String) -> Result<(), String> {
    let Some(wv) = app.get_webview(label(&kind)?) else { return Ok(()) };
    match action.as_str() {
        "back" => wv.eval("history.back()"),
        "forward" => wv.eval("history.forward()"),
        "reload" => wv.reload(),
        _ => return Err(format!("acción desconocida: {action}")),
    }
    .map_err(|e| e.to_string())
}

/// Dirección actual de la vista, si existe.
#[tauri::command]
pub fn design_url(app: AppHandle, kind: String) -> Result<Option<String>, String> {
    Ok(app.get_webview(label(&kind)?).and_then(|wv| wv.url().ok()).map(|u| u.to_string()))
}

/// Llama a un método del protocolo de DevTools en la vista y devuelve su resultado.
#[tauri::command]
pub async fn design_cdp(app: AppHandle, kind: String, method: String, params: Option<Value>) -> Result<Value, String> {
    call(&app, &kind, &method, params.unwrap_or_else(|| json!({}))).await
}

async fn call(app: &AppHandle, kind: &str, method: &str, params: Value) -> Result<Value, String> {
    let wv = app.get_webview(label(kind)?).ok_or("la vista no está abierta")?;
    #[cfg(windows)]
    {
        let rx = cdp::call(&wv, method.to_string(), params.to_string());
        let out = tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(Duration::from_secs(20)))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|_| format!("{method}: la vista no respondió"))??;
        serde_json::from_str(&out).map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    {
        let _ = (wv, method, params);
        Err("Design solo funciona en Windows por ahora".into())
    }
}

// ---------------------------------------------------------------------------------------------
// Referencias guardadas: una captura PNG por referencia y un índice `refs.json` por proyecto.

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignRef {
    pub id: String,
    /// "refs" (referencia de fuera) o "preview" (captura de la propia app).
    pub source: String,
    pub url: String,
    #[serde(default)]
    pub title: String,
    pub created_at: u64,
    #[serde(default)]
    pub task: Option<String>,
    #[serde(default)]
    pub attempt: Option<String>,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub palette: Vec<String>,
    pub width: u32,
    pub height: u32,
    /// Ruta absoluta del PNG: es lo que se adjunta a la petición del agente.
    pub path: String,
}

/// Contexto que la UI añade al guardar una captura.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureMeta {
    #[serde(default)]
    title: String,
    #[serde(default)]
    task: Option<String>,
    #[serde(default)]
    attempt: Option<String>,
}

fn refs_dir(app: &AppHandle, project: &str) -> Result<PathBuf, String> {
    if project.is_empty() {
        return Err("falta el proyecto".into());
    }
    let safe: String = project.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect();
    Ok(crate::data_dir(app)?.join("design").join(safe))
}

fn load_refs(app: &AppHandle, project: &str) -> Result<Vec<DesignRef>, String> {
    match std::fs::read(refs_dir(app, project)?.join("refs.json")) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| format!("refs.json: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(e.to_string()),
    }
}

fn save_refs(app: &AppHandle, project: &str, refs: &[DesignRef]) -> Result<(), String> {
    let dir = refs_dir(app, project)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let tmp = dir.join("refs.json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(refs).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, dir.join("refs.json")).map_err(|e| e.to_string())
}

/// PNG: el ancho y el alto van en la cabecera IHDR, bytes 16..24.
fn png_size(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 24 || &bytes[..8] != b"\x89PNG\r\n\x1a\n" {
        return None;
    }
    Some((u32::from_be_bytes(bytes[16..20].try_into().ok()?), u32::from_be_bytes(bytes[20..24].try_into().ok()?)))
}

/// Captura la vista (entera o el recorte `clip` en píxeles CSS de la página) y la guarda.
#[tauri::command]
pub async fn design_capture(app: AppHandle, project: String, kind: String, clip: Option<Value>, meta: CaptureMeta) -> Result<DesignRef, String> {
    let mut params = json!({ "format": "png", "captureBeyondViewport": false });
    if let Some(c) = clip {
        params["clip"] = json!({ "x": c["x"], "y": c["y"], "width": c["width"], "height": c["height"], "scale": 1 });
    }
    let shot = call(&app, &kind, "Page.captureScreenshot", params).await?;
    let data = shot["data"].as_str().ok_or("la captura vino vacía")?;
    let bytes = base64::engine::general_purpose::STANDARD.decode(data).map_err(|e| e.to_string())?;
    let (width, height) = png_size(&bytes).ok_or("la captura no es un PNG")?;
    let url = app.get_webview(label(&kind)?).and_then(|wv| wv.url().ok()).map(|u| u.to_string()).unwrap_or_default();

    let created_at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    let id = format!("{created_at:x}");
    let dir = refs_dir(&app, &project)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(format!("{id}.png"));
    std::fs::write(&path, &bytes).map_err(|e| e.to_string())?;
    let r = DesignRef {
        id,
        source: kind,
        url,
        title: meta.title,
        created_at,
        task: meta.task,
        attempt: meta.attempt,
        note: String::new(),
        palette: Vec::new(),
        width,
        height,
        path: path.to_string_lossy().into_owned(),
    };
    let mut refs = load_refs(&app, &project)?;
    refs.insert(0, r.clone());
    save_refs(&app, &project, &refs)?;
    Ok(r)
}

#[tauri::command]
pub fn design_refs(app: AppHandle, project: String) -> Result<Vec<DesignRef>, String> {
    load_refs(&app, &project)
}

/// Bytes del PNG de una referencia (la UI hace un `blob:` con ellos).
#[tauri::command]
pub fn design_ref_image(app: AppHandle, project: String, id: String) -> Result<Response, String> {
    let r = load_refs(&app, &project)?.into_iter().find(|r| r.id == id).ok_or("no existe esa referencia")?;
    std::fs::read(&r.path).map(Response::new).map_err(|e| e.to_string())
}

/// Cambia la nota o la paleta de una referencia.
#[tauri::command]
pub fn design_ref_update(app: AppHandle, project: String, id: String, note: Option<String>, palette: Option<Vec<String>>) -> Result<DesignRef, String> {
    let mut refs = load_refs(&app, &project)?;
    let r = refs.iter_mut().find(|r| r.id == id).ok_or("no existe esa referencia")?;
    if let Some(n) = note {
        r.note = n;
    }
    if let Some(p) = palette {
        r.palette = p.into_iter().take(8).collect();
    }
    let out = r.clone();
    save_refs(&app, &project, &refs)?;
    Ok(out)
}

#[tauri::command]
pub fn design_ref_delete(app: AppHandle, project: String, id: String) -> Result<(), String> {
    let mut refs = load_refs(&app, &project)?;
    let Some(i) = refs.iter().position(|r| r.id == id) else { return Ok(()) };
    let r = refs.remove(i);
    save_refs(&app, &project, &refs)?;
    match std::fs::remove_file(&r.path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

// ---------------------------------------------------------------------------------------------
// Puente con el protocolo de DevTools de WebView2.

#[cfg(windows)]
mod cdp {
    use super::*;
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2;
    use webview2_com::{take_pwstr, CallDevToolsProtocolMethodCompletedHandler, DevToolsProtocolEventReceivedEventHandler, WindowCloseRequestedEventHandler};
    use windows::core::{HSTRING, PWSTR};

    fn core(pw: &tauri::webview::PlatformWebview) -> windows::core::Result<ICoreWebView2> {
        unsafe { pw.controller().CoreWebView2() }
    }

    /// Lanza la llamada en el hilo de la interfaz; la respuesta llega por el canal.
    pub fn call(wv: &tauri::Webview, method: String, params: String) -> mpsc::Receiver<Result<String, String>> {
        let (tx, rx) = mpsc::channel();
        let fail = tx.clone();
        let sent = wv.with_webview(move |pw| {
            let name = HSTRING::from(method.as_str());
            let r = (|| -> windows::core::Result<()> {
                let core = core(&pw)?;
                let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |hr, json| {
                    let _ = tx.send(hr.map(|_| json).map_err(|e| format!("{method}: {}", e.message())));
                    Ok(())
                }));
                unsafe { core.CallDevToolsProtocolMethod(&name, &HSTRING::from(params), &handler) }
            })();
            if let Err(e) = r {
                let _ = fail.send(Err(e.message().to_string()));
            }
        });
        if let Err(e) = sent {
            let (tx, rx) = mpsc::channel();
            let _ = tx.send(Err(e.to_string()));
            return rx;
        }
        rx
    }

    /// `window.close()` en una emergente (lo hacen al terminar el inicio de sesión): WebView2 lo
    /// avisa con `WindowCloseRequested` y Tauri no lo atiende en estas ventanas; se cierra aquí.
    pub fn close_on_request(window: &tauri::WebviewWindow) {
        let w = window.clone();
        let _ = window.with_webview(move |pw| {
            let Ok(core) = core(&pw) else { return };
            let handler = WindowCloseRequestedEventHandler::create(Box::new(move |_, _| {
                // Fuera del manejador: cerrar dentro destruiría el webview que lo está llamando.
                let w = w.clone();
                std::thread::spawn(move || {
                    let _ = w.destroy();
                });
                Ok(())
            }));
            let mut token = 0i64;
            unsafe {
                let _ = core.add_WindowCloseRequested(&handler, &mut token);
            }
        });
    }

    /// Consola de la página → evento `design://console` con nivel y texto.
    pub fn listen_console(app: &AppHandle, wv: &tauri::Webview) {
        let app = app.clone();
        let kind = kind_of(wv.label());
        let _ = wv.with_webview(move |pw| {
            let Ok(core) = core(&pw) else { return };
            for event in ["Runtime.consoleAPICalled", "Runtime.exceptionThrown", "Log.entryAdded"] {
                let app = app.clone();
                let handler = DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
                    let Some(args) = args else { return Ok(()) };
                    let mut raw = PWSTR::null();
                    unsafe { args.ParameterObjectAsJson(&mut raw)? };
                    let params: Value = serde_json::from_str(&take_pwstr(raw)).unwrap_or(Value::Null);
                    if let Some(line) = console_line(event, &params) {
                        let _ = app.emit("design://console", json!({ "kind": kind, "level": line.0, "text": line.1 }));
                    }
                    Ok(())
                }));
                unsafe {
                    if let Ok(rx) = core.GetDevToolsProtocolEventReceiver(&HSTRING::from(event)) {
                        let mut token = 0i64;
                        let _ = rx.add_DevToolsProtocolEventReceived(&handler, &mut token);
                    }
                }
            }
            for method in ["Runtime.enable", "Log.enable"] {
                let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
                unsafe {
                    let _ = core.CallDevToolsProtocolMethod(&HSTRING::from(method), &HSTRING::from("{}"), &handler);
                }
            }
        });
    }
}

/// Nivel y texto de un evento de consola del protocolo de DevTools. Solo avisos y errores
/// (y `console.log`/`info` como "info"); lo demás se ignora.
fn console_line(event: &str, p: &Value) -> Option<(&'static str, String)> {
    let level = |s: &str| match s {
        "error" | "assert" => Some("error"),
        "warning" | "warn" => Some("warning"),
        "log" | "info" => Some("info"),
        _ => None,
    };
    match event {
        "Runtime.consoleAPICalled" => {
            let lvl = level(p["type"].as_str()?)?;
            let text = p["args"]
                .as_array()?
                .iter()
                .map(|a| a["value"].as_str().map(str::to_string).or_else(|| a.get("value").filter(|v| !v.is_null()).map(|v| v.to_string())).or_else(|| a["description"].as_str().map(str::to_string)).unwrap_or_default())
                .collect::<Vec<_>>()
                .join(" ");
            Some((lvl, text))
        }
        "Runtime.exceptionThrown" => {
            let d = &p["exceptionDetails"];
            let text = d["exception"]["description"].as_str().or_else(|| d["text"].as_str()).unwrap_or("excepción").to_string();
            Some(("error", text))
        }
        "Log.entryAdded" => {
            let e = &p["entry"];
            let lvl = level(e["level"].as_str()?).filter(|l| *l != "info")?;
            let mut text = e["text"].as_str().unwrap_or_default().to_string();
            if let Some(url) = e["url"].as_str().filter(|u| !u.is_empty()) {
                text = format!("{text} ({url})");
            }
            Some((lvl, text))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn console_lines_keep_level_and_text() {
        let log = json!({ "type": "error", "args": [{ "type": "string", "value": "falló" }, { "type": "number", "value": 3 }] });
        assert_eq!(console_line("Runtime.consoleAPICalled", &log), Some(("error", "falló 3".into())));
        let dbg = json!({ "type": "debug", "args": [] });
        assert_eq!(console_line("Runtime.consoleAPICalled", &dbg), None);
        let exc = json!({ "exceptionDetails": { "text": "Uncaught", "exception": { "description": "TypeError: x is undefined" } } });
        assert_eq!(console_line("Runtime.exceptionThrown", &exc), Some(("error", "TypeError: x is undefined".into())));
        let net = json!({ "entry": { "level": "error", "text": "Failed to load resource", "url": "http://x/a.css" } });
        assert_eq!(console_line("Log.entryAdded", &net), Some(("error", "Failed to load resource (http://x/a.css)".into())));
        let verbose = json!({ "entry": { "level": "info", "text": "x" } });
        assert_eq!(console_line("Log.entryAdded", &verbose), None);
    }

    #[test]
    fn png_size_reads_ihdr() {
        let mut png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        png.extend_from_slice(&390u32.to_be_bytes());
        png.extend_from_slice(&844u32.to_be_bytes());
        assert_eq!(png_size(&png), Some((390, 844)));
        assert_eq!(png_size(b"GIF89a"), None);
    }
}
