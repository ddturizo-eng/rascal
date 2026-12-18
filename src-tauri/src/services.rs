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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub env: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeout_secs: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
}

/// Reglas de una lista de servicios antes de guardarla: nombre y programa obligatorios, nombres
/// únicos (sin distinguir mayúsculas) y sin `/`, que separa proyecto y servicio en la clave.
pub fn validate(services: &[ServiceConfig]) -> Result<(), String> {
    let mut seen = std::collections::HashSet::new();
    for s in services {
        let name = s.name.trim();
        if name.is_empty() {
            return Err("cada servicio necesita un nombre".into());
        }
        if name != s.name || name.contains('/') {
            return Err(format!("«{}»: el nombre no puede tener «/» ni espacios al principio o al final", s.name));
        }
        if !seen.insert(name.to_lowercase()) {
            return Err(format!("hay dos servicios llamados «{name}»"));
        }
        if s.program.trim().is_empty() {
            return Err(format!("«{name}» necesita un programa"));
        }
        if s.timeout_secs == Some(0) {
            return Err(format!("«{name}»: el límite de espera tiene que ser mayor que 0"));
        }
        if s.port == Some(0) {
            return Err(format!("«{name}»: el puerto tiene que estar entre 1 y 65535"));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn svc(name: &str, program: &str) -> ServiceConfig {
        ServiceConfig { name: name.into(), program: program.into(), args: vec![], cwd: None, env: BTreeMap::new(), timeout_secs: None, port: None }
    }

    #[test]
    fn validate_rejects_bad_lists() {
        assert!(validate(&[svc("web", "pnpm"), svc("api", "cargo")]).is_ok());
        assert!(validate(&[]).is_ok());
        assert!(validate(&[svc("", "pnpm")]).unwrap_err().contains("nombre"));
        assert!(validate(&[svc("a/b", "pnpm")]).is_err());
        assert!(validate(&[svc(" web", "pnpm")]).is_err());
        assert!(validate(&[svc("web", "pnpm"), svc("Web", "x")]).unwrap_err().contains("dos servicios"));
        assert!(validate(&[svc("web", " ")]).unwrap_err().contains("programa"));
        assert!(validate(&[ServiceConfig { port: Some(0), ..svc("web", "pnpm") }]).is_err());
        assert!(validate(&[ServiceConfig { timeout_secs: Some(0), ..svc("web", "pnpm") }]).is_err());
    }

    #[test]
    fn empty_optional_fields_are_not_written() {
        let v = serde_json::to_value(svc("web", "pnpm")).unwrap();
        assert_eq!(v, serde_json::json!({ "name": "web", "program": "pnpm", "args": [] }));
    }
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
