//! OpenCode real por ACP a través del adaptador de Rascal: abre una sesión en un repo temporal,
//! pide crear un archivo y ejecutar un comando, aprueba lo que pida, reanuda la conversación
//! y prueba cancelar. Gasta un turno corto del modelo elegido.
//!
//! `cargo run -p rascal-core --example opencode_spike -- [modelo]`
//! (por defecto `opencode/deepseek-v4.1-flash-free`, gratuito).

use std::time::{Duration, Instant};

use rascal_core::adapter::{self, AgentEvent, AgentKind, CancelOutcome, ClaudeOptions, Decision, OpenSpec};
use rascal_core::opencode::OpenCodeOptions;

fn main() {
    let model = std::env::args().nth(1).unwrap_or_else(|| "opencode/deepseek-v4.1-flash-free".into());
    let repo = std::env::temp_dir().join(format!("rascal-opencode-{}", std::process::id()));
    std::fs::create_dir_all(&repo).unwrap();
    std::process::Command::new("git").args(["init", "-q"]).current_dir(&repo).status().unwrap();
    let spec = |resume: Option<String>| OpenSpec {
        cwd: repo.clone(),
        ledger: None,
        resume,
        claude: ClaudeOptions::default(),
        opencode: OpenCodeOptions { model: Some(model.clone()), ..Default::default() },
        tools: None,
    };

    let opened = adapter::open(AgentKind::OpenCode, &spec(None)).expect("abrir OpenCode");
    let s = opened.session;
    let id = s.session_ref().expect("id de sesión");
    println!("sesión {id}");
    s.send("Crea el archivo hola.txt con el texto 'hola'. Después ejecuta exactamente: git status --short. Responde en una línea.").unwrap();
    let (approvals, ended) = drive(&*s, true);
    assert!(ended, "el turno no terminó");
    assert!(approvals >= 1, "el comando debía pedir permiso");
    assert_eq!(std::fs::read_to_string(repo.join("hola.txt")).unwrap_or_default().trim(), "hola");
    let shut = s.shutdown(Duration::from_secs(5));
    println!("cierre confirmado: {}", shut.confirmed);
    assert!(shut.confirmed);

    // Reanudar: misma conversación, sin repetir el historial.
    let opened = adapter::open(AgentKind::OpenCode, &spec(Some(id.clone()))).expect("reanudar");
    assert_eq!(opened.resumed, Some(true));
    let s = opened.session;
    s.send("Ejecuta exactamente: ping -n 30 127.0.0.1").unwrap();
    // Se espera la aprobación, se acepta y se cancela con el comando vivo.
    let deadline = Instant::now() + Duration::from_secs(90);
    let mut accepted = false;
    while Instant::now() < deadline && !accepted {
        if let Some(AgentEvent::Approval(a)) = s.next_event(Duration::from_millis(500)) {
            println!("aprobación: {:?}", a.command);
            s.decide(&a.request_id, Decision::Accept).unwrap();
            accepted = true;
        }
    }
    assert!(accepted, "no llegó la aprobación del ping");
    std::thread::sleep(Duration::from_secs(3));
    let outcome = s.cancel();
    println!("cancelar: {outcome:?}");
    let (_, ended) = drive(&*s, false);
    println!("turno cerrado tras cancelar: {ended}");
    let shut = s.shutdown(Duration::from_secs(5));
    println!("cierre confirmado: {}", shut.confirmed);
    assert!(shut.confirmed);
    assert!(matches!(outcome, CancelOutcome::Interrupted | CancelOutcome::Restart));
    let _ = std::fs::remove_dir_all(&repo);
    println!("OK");
}

/// Lleva el turno hasta su fin. Devuelve cuántas aprobaciones hubo y si terminó.
fn drive(s: &dyn adapter::AgentSession, accept: bool) -> (u32, bool) {
    let deadline = Instant::now() + Duration::from_secs(180);
    let mut approvals = 0;
    while Instant::now() < deadline {
        let Some(ev) = s.next_event(Duration::from_millis(500)) else { continue };
        match ev {
            AgentEvent::Approval(a) => {
                approvals += 1;
                println!("aprobación {}: {:?}", a.kind, a.command);
                s.decide(&a.request_id, if accept { Decision::Accept } else { Decision::Decline }).unwrap();
            }
            AgentEvent::Item(i) => println!("item {} {} {:?} {:?} {}", i.kind, i.status, i.tool, i.command, i.text.chars().take(80).collect::<String>()),
            AgentEvent::Stats(st) => println!("stats {st:?}"),
            AgentEvent::TurnEnded { error, interrupted } => {
                println!("fin: error={error:?} interrumpido={interrupted}");
                return (approvals, true);
            }
            AgentEvent::Delta { .. } => {}
            other => println!("{other:?}"),
        }
    }
    (approvals, false)
}
