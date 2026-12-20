//! Claude real usando herramientas que sirve Rascal (`rascal_core::host`) por el canal de control.
//!
//! Uso: `cargo run -p rascal-core --example claude_tools`. Abre una sesión con el adaptador de
//! Rascal en un repo descartable de `%USERPROFILE%\.rascal-lab`, con tareas en memoria, y pide
//! a Claude que liste, cree y bloquee tareas. Comprueba que las herramientas se llamaron sin
//! pedir permiso. Modelo: `RASCAL_CLAUDE_MODEL` o `haiku`. Un turno corto: gasta poco uso.

use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use rascal_core::adapter::{self, AgentEvent, AgentKind, ClaudeOptions, OpenSpec};
use rascal_core::host::{HostTools, ToolDef, Tools};
use serde_json::{json, Value};

#[derive(Default)]
struct Board {
    tasks: Mutex<Vec<(String, String, String)>>,
    calls: Mutex<Vec<String>>,
}

impl HostTools for Board {
    fn tools(&self) -> Vec<ToolDef> {
        vec![
            ToolDef { name: "tasks_list", description: "Lista las tareas del proyecto", input_schema: json!({ "type": "object", "properties": {} }), read_only: true },
            ToolDef {
                name: "task_create",
                description: "Crea una tarea con título y criterio de aceptación",
                input_schema: json!({ "type": "object", "properties": { "title": { "type": "string" }, "acceptance": { "type": "string" } }, "required": ["title", "acceptance"] }),
                read_only: false,
            },
            ToolDef {
                name: "task_set_state",
                description: "Marca una tarea: blocked (con note), done, discarded o pending",
                input_schema: json!({ "type": "object", "properties": { "key": { "type": "string" }, "state": { "type": "string" }, "note": { "type": "string" } }, "required": ["key", "state"] }),
                read_only: false,
            },
        ]
    }

    fn call(&self, name: &str, args: &Value) -> Result<String, String> {
        self.calls.lock().unwrap().push(format!("{name} {args}"));
        let mut tasks = self.tasks.lock().unwrap();
        let s = |k: &str| args.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
        match name {
            "tasks_list" => Ok(tasks.iter().map(|(k, t, st)| format!("{k} [{st}] {t}")).collect::<Vec<_>>().join("\n")),
            "task_create" => {
                let key = format!("LAB-{}", tasks.len() + 1);
                tasks.push((key.clone(), s("title"), "pending".into()));
                Ok(format!("Creada {key}"))
            }
            "task_set_state" => {
                let key = s("key");
                let t = tasks.iter_mut().find(|t| t.0 == key).ok_or(format!("no existe {key}"))?;
                t.2 = s("state");
                Ok(format!("{key} queda {}", t.2))
            }
            other => Err(format!("desconocida: {other}")),
        }
    }

    fn instructions(&self) -> Option<String> {
        Some("Trabajas dentro de Rascal. Las tareas del proyecto se gestionan con las herramientas mcp__rascal__.".into())
    }
}

fn main() {
    let id = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis();
    let repo = std::path::PathBuf::from(std::env::var("USERPROFILE").unwrap()).join(".rascal-lab").join(format!("tools-{id}"));
    std::fs::create_dir_all(&repo).unwrap();
    assert!(Command::new("git").arg("-C").arg(&repo).args(["init", "-q"]).status().unwrap().success());

    let board = Arc::new(Board::default());
    board.tasks.lock().unwrap().push(("LAB-0".into(), "Configurar CI".into(), "pending".into()));
    if std::env::var("RASCAL_CLAUDE_MODEL").is_err() {
        std::env::set_var("RASCAL_CLAUDE_MODEL", "haiku");
    }
    let spec = OpenSpec { cwd: repo.clone(), ledger: None, resume: None, claude: ClaudeOptions::default(), opencode: Default::default(), tools: Some(Tools(board.clone())) };
    let opened = adapter::open(AgentKind::Claude, &spec).expect("abrir Claude");
    let s = opened.session;
    s.send("Con las herramientas de Rascal: crea la tarea «Exportar CSV» (criterio: el test de CSV pasa), márcala bloqueada con el motivo «falta la API» y dime cuántas tareas hay en total. Responde en una línea.").unwrap();
    let deadline = Instant::now() + Duration::from_secs(180);
    let mut approvals = 0;
    let mut reply = String::new();
    while Instant::now() < deadline {
        match s.next_event(Duration::from_millis(500)) {
            Some(AgentEvent::Approval(a)) => {
                approvals += 1;
                println!("APROBACIÓN inesperada: {:?}", a.tool);
                let _ = s.decide(&a.request_id, adapter::Decision::Decline);
            }
            Some(AgentEvent::Item(i)) if i.kind == "tool" => println!("herramienta [{}] {}", i.status, i.command.unwrap_or_default()),
            Some(AgentEvent::Item(i)) if i.kind == "agent" => reply = i.text,
            Some(AgentEvent::Notice(n)) => println!("aviso: {n}"),
            Some(AgentEvent::TurnEnded { error, .. }) => {
                println!("fin del turno, error: {error:?}");
                break;
            }
            _ => {}
        }
    }
    println!("respuesta: {reply}");
    println!("llamadas: {:#?}", board.calls.lock().unwrap());
    println!("tareas: {:?}", board.tasks.lock().unwrap());
    let _ = s.shutdown(Duration::from_secs(3));
    let tasks = board.tasks.lock().unwrap();
    let ok = approvals == 0 && tasks.iter().any(|t| t.1.contains("CSV") && t.2 == "blocked");
    let _ = std::fs::remove_dir_all(&repo);
    println!("{}", if ok { "OK" } else { "FALLÓ" });
    std::process::exit(if ok { 0 } else { 1 });
}
