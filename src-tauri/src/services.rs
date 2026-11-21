//! Servicios del proyecto (dev servers, APIs) supervisados con Job Objects.
//! La configuración vive en `projects.json`, dentro de cada proyecto.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::time::Duration;

use rascal_core::process::{Event, LogLine, RunInfo, ServiceSpec, Supervisor};
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{AppHandle, State};

/// Un servicio tal como se escribe en `projects.json`. Se lanza con argumentos
/// estructurados, sin pasar por un shell salvo que el usuario lo configure así.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceConfig {
    pub name: String,
    pub program: String,
    #[serde(default)]
    pub args: Vec<String>,
    /// Relativa a la raíz del proyecto o absoluta.
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default)]
    pub timeout_secs: Option<u64>,
    #[serde(default)]
    pub port: Option<u16>,
}

fn key(project: &str, service: &str) -> String {
    format!("{project}/{service}")
}

/// La UI se suscribe al cargar la página; reemplaza a la suscripción anterior.
#[tauri::command]
pub fn services_subscribe(sup: State<'_, Supervisor>, on_event: Channel<Event>) {
    sup.set_sink(Some(Box::new(move |e| {
        let _ = on_event.send(e);
    })));
}

#[tauri::command]
pub fn services_list(sup: State<'_, Supervisor>) -> Vec<RunInfo> {
    sup.list()
}

#[tauri::command]
pub fn service_logs(sup: State<'_, Supervisor>, key: String) -> Vec<LogLine> {
    sup.logs(&key)
}

/// Arranca un servicio configurado. La configuración se lee del archivo en cada
/// arranque: la UI solo nombra el servicio, no manda el comando.
#[tauri::command]
pub fn service_start(app: AppHandle, sup: State<'_, Supervisor>, project: String, service: String) -> Result<String, String> {
    let projects = crate::load_projects(&app)?;
    let p = projects.iter().find(|p| p.id == project).ok_or_else(|| format!("proyecto {project} no existe"))?;
    let cfg = p.services.iter().find(|s| s.name == service).ok_or_else(|| format!("servicio {service} no existe"))?;
    let root = PathBuf::from(&p.root);
    let cwd = match cfg.cwd.as_deref() {
        Some(c) if !c.is_empty() => root.join(c),
        _ => root,
    };
    let spec = ServiceSpec {
        program: cfg.program.clone(),
        args: cfg.args.clone(),
        cwd: Some(cwd),
        env: cfg.env.iter().map(|(k, v)| (k.clone(), v.clone())).collect(),
        timeout: cfg.timeout_secs.map(Duration::from_secs),
        port: cfg.port,
    };
    let k = key(&project, &service);
    sup.start(&k, spec)?;
    Ok(k)
}

#[tauri::command]
pub fn service_stop(sup: State<'_, Supervisor>, key: String) -> Result<(), String> {
    sup.stop(&key)
}
