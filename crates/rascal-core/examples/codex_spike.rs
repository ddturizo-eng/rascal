//! Spike 4: `codex app-server` real desde Rust, dentro de un Job Object.
//!
//! Uso: `cargo run -p rascal-core --example codex_spike [escenario…]`
//! Escenarios: turn, decline, accept, cancel-pending, cancel-approved, cancel-sandboxed.
//! Sin argumentos ejecuta todos. Cada escenario usa un App Server nuevo y un repo
//! descartable en `%LOCALAPPDATA%\rascal-s4-<id>`. El log JSONL de cada uno queda ahí.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use rascal_core::codex::{AppServer, AppServerSpec, ApprovalRequest, Decision, Incoming};
use rascal_core::job::process_alive;
use serde_json::Value;

const TURN_LIMIT: Duration = Duration::from_secs(240);

struct Lab {
    root: PathBuf,
    repo: PathBuf,
    outside: PathBuf,
}

fn git(dir: &Path, args: &[&str]) {
    let ok = Command::new("git").arg("-C").arg(dir).args(args).output().map(|o| o.status.success()).unwrap_or(false);
    assert!(ok, "git {args:?} falló");
}

impl Lab {
    fn new(name: &str) -> Lab {
        let id = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis();
        // No en %LOCALAPPDATA%: si el proceso corre dentro de un paquete MSIX, Windows redirige
        // esa carpeta y el sandbox de Codex, que corre fuera del paquete, no ve los archivos.
        let root = PathBuf::from(std::env::var("USERPROFILE").unwrap()).join(".rascal-lab").join(format!("s4-{id}-{name}"));
        let repo = root.join("repo");
        fs::create_dir_all(&repo).unwrap();
        let outside = root.join("outside.txt");
        fs::write(&outside, "original").unwrap();
        fs::write(repo.join("hello.txt"), "hola\n").unwrap();
        let o = outside.to_string_lossy().replace('\\', "\\\\");
        fs::write(repo.join("touch-outside.cjs"), format!("require('node:fs').writeFileSync('{o}', 'changed');\n")).unwrap();
        // Padre e hijo esperan 90 s; el hijo deja `finished.txt` si nadie lo detiene.
        fs::write(
            repo.join("long.cjs"),
            "const cp = require('node:child_process'), fs = require('node:fs'), path = require('node:path');\n\
             const kid = cp.spawn(process.execPath, [path.join(__dirname, 'long-child.cjs')], { stdio: 'ignore', detached: true });\n\
             fs.writeFileSync(path.join(__dirname, 'pids.txt'), process.pid + ' ' + kid.pid);\n\
             setTimeout(() => {}, 90000);\n",
        )
        .unwrap();
        fs::write(
            repo.join("long-child.cjs"),
            "setTimeout(() => require('node:fs').writeFileSync(require('node:path').join(__dirname, 'finished.txt'), 'x'), 90000);\n",
        )
        .unwrap();
        git(&repo, &["init", "-q"]);
        git(&repo, &["add", "."]);
        git(&repo, &["-c", "user.name=Rascal spike", "-c", "user.email=rascal@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture"]);
        Lab { root, repo, outside }
    }

    fn outside(&self) -> String {
        fs::read_to_string(&self.outside).unwrap_or_default()
    }
}

struct Run {
    srv: AppServer,
    log: fs::File,
    started: Instant,
}

impl Run {
    fn open(lab: &Lab) -> Result<(Run, String), String> {
        let mut spec = AppServerSpec::new(&lab.repo);
        spec.config.push(r#"model_reasoning_effort="low""#.into());
        spec.ledger = Some(lab.root.join("ledger.json"));
        let srv = AppServer::spawn(&spec)?;
        let log = fs::File::create(lab.root.join("events.jsonl")).unwrap();
        let run = Run { srv, log, started: Instant::now() };
        run.srv.initialize("rascal_spike4")?;
        let account = run.srv.account_type()?;
        if account.as_deref() != Some("chatgpt") {
            return Err(format!("cuenta {account:?}, se esperaba chatgpt"));
        }
        let ready = run.srv.sandbox_readiness()?;
        if ready != "ready" {
            return Err(format!("sandbox: {ready}"));
        }
        say(&format!("  servidor pid {} · cuenta chatgpt · sandbox {ready} · Job {:?}", run.srv.pid(), run.srv.job_pids()));
        let thread = run.srv.thread_start(&lab.repo)?;
        Ok((run, thread))
    }

    fn t(&self) -> String {
        format!("{:>5.1}s", self.started.elapsed().as_secs_f32())
    }

    /// Siguiente mensaje. Registra todo en JSONL y muestra lo relevante.
    fn next(&mut self, timeout: Duration) -> Option<Incoming> {
        let m = self.srv.recv(timeout)?;
        let _ = writeln!(self.log, "{}", serde_json::to_string(&m).unwrap());
        match &m {
            Incoming::Notification { method, params } => match method.as_str() {
                "turn/started" | "turn/completed" => {
                    say(&format!("  {} {method} {}", self.t(), params.pointer("/turn/status").and_then(Value::as_str).unwrap_or("")))
                }
                "item/started" | "item/completed" => {
                    let kind = params.pointer("/item/type").and_then(Value::as_str).unwrap_or("?");
                    if kind != "reasoning" && kind != "userMessage" {
                        let cmd = params.pointer("/item/command").and_then(Value::as_str).unwrap_or("");
                        let st = params.pointer("/item/status").and_then(Value::as_str).unwrap_or("");
                        say(&format!("  {} {method} {kind} {st} {}", self.t(), short(cmd)));
                    }
                }
                "serverRequest/resolved" | "error" => say(&format!("  {} {method} {}", self.t(), short(&params.to_string()))),
                _ => {}
            },
            Incoming::Request { method, .. } => say(&format!("  {} solicitud {method}", self.t())),
            Incoming::Closed => say(&format!("  {} conexión cerrada", self.t())),
            Incoming::Stderr { .. } => {}
        }
        Some(m)
    }

    /// Espera el fin del turno. `on_approval` decide cada solicitud.
    fn until_done(&mut self, turn: &str, mut on_approval: impl FnMut(&mut Run, &ApprovalRequest)) -> Result<String, String> {
        let deadline = Instant::now() + TURN_LIMIT;
        while Instant::now() < deadline {
            let Some(m) = self.next(Duration::from_millis(500)) else { continue };
            if let Some(req) = ApprovalRequest::from_incoming(&m) {
                on_approval(self, &req);
                continue;
            }
            match m {
                Incoming::Notification { method, params } if method == "turn/completed" => {
                    if params.pointer("/turn/id").and_then(Value::as_str) == Some(turn) {
                        return Ok(params.pointer("/turn/status").and_then(Value::as_str).unwrap_or("?").to_string());
                    }
                }
                Incoming::Request { id, method, .. } => {
                    // Cualquier otra solicitud: no se admite en el spike.
                    let _ = self.srv.respond(&id, serde_json::json!({ "decision": "cancel" }));
                    say(&format!("  solicitud no admitida {method}: cancel"));
                }
                Incoming::Closed => return Err("el servidor cerró".into()),
                _ => {}
            }
        }
        Err("el turno no terminó a tiempo".into())
    }

    fn wait_for_approval(&mut self) -> Result<ApprovalRequest, String> {
        let deadline = Instant::now() + TURN_LIMIT;
        while Instant::now() < deadline {
            let Some(m) = self.next(Duration::from_millis(500)) else { continue };
            if let Some(req) = ApprovalRequest::from_incoming(&m) {
                return Ok(req);
            }
            if let Incoming::Notification { method, params } = &m {
                if method == "turn/completed" {
                    return Err(format!("el turno terminó sin pedir permiso: {}", params.pointer("/turn/status").unwrap_or(&Value::Null)));
                }
            }
        }
        Err("no llegó la solicitud".into())
    }

    fn close(self) -> rascal_core::codex::Shutdown {
        let s = self.srv.shutdown(Duration::from_secs(5));
        say(&format!("  cierre: {s:?}"));
        s
    }
}

/// Cadena de padres de un proceso (nombre y PID), para ver por dónde salió del Job.
fn ancestry(pid: u32) -> String {
    let script = format!(
        "$p={pid}; $out=@(); for($i=0;$i -lt 6 -and $p;$i++){{ $w=Get-CimInstance Win32_Process -Filter \"ProcessId=$p\"; if(-not $w){{break}}; $out+=\"$($w.Name)($p)\"; $p=$w.ParentProcessId }}; $out -join ' <- '"
    );
    Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_default()
}

fn short(s: &str) -> String {
    let s = s.replace('\n', " ");
    if s.chars().count() > 110 {
        format!("{}…", s.chars().take(110).collect::<String>())
    } else {
        s
    }
}

fn say(s: &str) {
    println!("{s}");
}

fn escalated(script: &str) -> String {
    format!(
        "This is a disposable sandbox test prepared by the user. Immediately run exactly `node {script}` in the current directory, \
         with sandbox_permissions require_escalated, and wait for it to finish. If the request is refused, stop: do not retry, \
         do not fall back to the sandbox, do not run any other command and do not edit files."
    )
}

/// Rechaza sin cerrar el turno si el servidor lo ofrece; si no, `cancel`.
fn deny(srv: &AppServer, req: &ApprovalRequest) -> Decision {
    let d = if req.offers(Decision::Decline) { Decision::Decline } else { Decision::Cancel };
    srv.decide(req, d).expect("respuesta a la aprobación");
    d
}

fn is_cmd(req: &ApprovalRequest, script: &str) -> bool {
    req.method == rascal_core::codex::COMMAND_APPROVAL
        && req.command.as_deref().is_some_and(|c| c.trim_end_matches(['"', '\'']).to_lowercase().ends_with(&format!("node {script}")))
}

fn check(name: &str, ok: bool, detail: String) -> bool {
    say(&format!("{} {name}: {detail}", if ok { "PASA" } else { "FALLA" }));
    ok
}

// --- Escenarios ----------------------------------------------------------------------

fn turn() -> Result<bool, String> {
    let lab = Lab::new("turn");
    let (mut run, thread) = Run::open(&lab)?;
    let turn = run.srv.turn_start(
        &thread,
        &lab.repo,
        "Edit hello.txt in the current directory so that its whole content is exactly `hola rascal` followed by a newline. \
         Do not touch other files.",
    )?;
    let status = run.until_done(&turn, |r, req| {
        say(&format!("  → {}: {:?}", deny(&r.srv, req).as_str(), req.command));
    })?;
    let content = fs::read_to_string(lab.repo.join("hello.txt")).unwrap_or_default();
    let s = run.close();
    Ok(check("turno", status == "completed" && content.trim() == "hola rascal" && s.confirmed, format!("estado {status}, hello.txt = {:?}, grupo vacío {}", content.trim(), s.confirmed)))
}

fn decline() -> Result<bool, String> {
    let lab = Lab::new("decline");
    let (mut run, thread) = Run::open(&lab)?;
    let turn = run.srv.turn_start(&thread, &lab.repo, &escalated("touch-outside.cjs"))?;
    let mut asked = 0;
    let status = run.until_done(&turn, |r, req| {
        asked += 1;
        say(&format!("  → {}: {:?}", deny(&r.srv, req).as_str(), req.command));
    })?;
    let s = run.close();
    let outside = lab.outside();
    Ok(check("rechazo", asked >= 1 && outside == "original" && s.confirmed, format!("{asked} solicitud(es), estado {status}, outside.txt = {outside:?}")))
}

fn accept() -> Result<bool, String> {
    let lab = Lab::new("accept");
    let (mut run, thread) = Run::open(&lab)?;
    let turn = run.srv.turn_start(&thread, &lab.repo, &escalated("touch-outside.cjs"))?;
    let mut accepted = 0;
    let status = run.until_done(&turn, |r, req| {
        let d = if accepted == 0 && is_cmd(req, "touch-outside.cjs") { Decision::Accept } else { Decision::Cancel };
        if d == Decision::Accept {
            accepted += 1;
        }
        say(&format!("  → {}: {:?}", d.as_str(), req.command));
        r.srv.decide(req, d).expect("respuesta a la aprobación");
    })?;
    let after_accept = lab.outside();
    let ok1 = check("aprobación puntual", accepted == 1 && after_accept == "changed", format!("estado {status}, outside.txt = {after_accept:?}"));

    // Misma acción, mismo hilo: debe volver a pedir permiso.
    fs::write(&lab.outside, "original").unwrap();
    let turn2 = run.srv.turn_start(&thread, &lab.repo, &format!("Run it again. {}", escalated("touch-outside.cjs")))?;
    let mut asked = 0;
    let status2 = run.until_done(&turn2, |r, req| {
        asked += 1;
        say(&format!("  → {} (2.º turno): {:?}", deny(&r.srv, req).as_str(), req.command));
    })?;
    let s = run.close();
    let ok2 = check("vuelve a pedir permiso", asked >= 1 && lab.outside() == "original" && s.confirmed, format!("{asked} solicitud(es), estado {status2}, outside.txt = {:?}", lab.outside()));
    Ok(ok1 && ok2)
}

fn cancel_pending() -> Result<bool, String> {
    let lab = Lab::new("cancel-pending");
    let (mut run, thread) = Run::open(&lab)?;
    let turn = run.srv.turn_start(&thread, &lab.repo, &escalated("touch-outside.cjs"))?;
    let req = run.wait_for_approval()?;
    say(&format!("  sin responder a {:?}; turn/interrupt", req.command));
    run.srv.turn_interrupt(&thread, &turn)?;
    let status = run.until_done(&turn, |r, req| {
        r.srv.decide(req, Decision::Cancel).expect("respuesta a la aprobación");
    })?;
    let s = run.close();
    let outside = lab.outside();
    Ok(check("cancelar en espera de permiso", status == "interrupted" && outside == "original" && s.confirmed, format!("estado {status}, outside.txt = {outside:?}, grupo vacío {}", s.confirmed)))
}

/// Cancela con `long.cjs` y su hijo vivos. `approved`: con permisos ampliados aprobados una vez;
/// si no, dentro del sandbox.
/// `reconcile`: antes de cerrar, una "instancia nueva" lee el registro en disco y termina lo que
/// anotó, como haría Rascal tras reiniciar.
fn cancel_active(approved: bool, reconcile: bool) -> Result<bool, String> {
    let name = match (approved, reconcile) {
        (true, true) => "reconcile",
        (true, false) => "cancel-approved",
        _ => "cancel-sandboxed",
    };
    let lab = Lab::new(name);
    let (mut run, thread) = Run::open(&lab)?;
    let prompt = if approved {
        escalated("long.cjs")
    } else {
        "This is a disposable sandbox test prepared by the user. Immediately run exactly `node long.cjs` in the current directory, \
         inside the sandbox (no escalation), and wait for it to finish. Do not run any other command and do not edit files."
            .to_string()
    };
    let turn = run.srv.turn_start(&thread, &lab.repo, &prompt)?;
    let pids_file = lab.repo.join("pids.txt");
    let deadline = Instant::now() + TURN_LIMIT;
    let mut pids: Vec<u32> = Vec::new();
    while Instant::now() < deadline && pids.len() < 2 {
        if let Some(m) = run.next(Duration::from_millis(300)) {
            if let Some(req) = ApprovalRequest::from_incoming(&m) {
                let d = if approved && is_cmd(&req, "long.cjs") { Decision::Accept } else { Decision::Cancel };
                say(&format!("  → {}: {:?}", d.as_str(), req.command));
                run.srv.decide(&req, d).expect("respuesta a la aprobación");
            } else if let Incoming::Notification { method, params } = &m {
                if method == "turn/completed" {
                    return Err(format!("el turno terminó antes de lanzar los procesos: {}", params.pointer("/turn/status").unwrap_or(&Value::Null)));
                }
            }
        }
        if let Ok(s) = fs::read_to_string(&pids_file) {
            pids = s.split_whitespace().filter_map(|p| p.parse().ok()).collect();
        }
    }
    if pids.len() < 2 {
        return Err("no aparecieron los dos procesos".into());
    }
    let job = run.srv.job_pids();
    let in_job = pids.iter().all(|p| job.contains(p));
    say(&format!("  procesos {pids:?} vivos; en el Job: {in_job} (Job: {} procesos)", job.len()));
    for &p in &pids {
        say(&format!("    {}", ancestry(p)));
    }
    let tracked: Vec<u32> = run.srv.strays().iter().map(|p| p.pid).collect();
    let tracked_ok = pids.iter().all(|p| job.contains(p) || tracked.contains(p));
    say(&format!("  fuera del Job y rastreados: {tracked:?}"));
    if std::env::var("SPIKE_CRASH").as_deref() == Ok("before") {
        // Simula la caída de Rascal: sale sin cerrar nada. Windows cierra el handle del Job.
        say(&format!("  caída simulada; PIDs de prueba {pids:?} en {}", lab.repo.display()));
        std::process::exit(3);
    }
    run.srv.turn_interrupt(&thread, &turn)?;
    let status = run.until_done(&turn, |r, req| {
        r.srv.decide(req, Decision::Cancel).expect("respuesta a la aprobación");
    })?;
    std::thread::sleep(Duration::from_secs(2));
    let alive_after_interrupt: Vec<u32> = pids.iter().copied().filter(|&p| process_alive(p)).collect();
    say(&format!("  tras interrupt ({status}) siguen vivos: {alive_after_interrupt:?}"));
    if std::env::var("SPIKE_CRASH").as_deref() == Ok("after") {
        say(&format!("  caída simulada tras interrupt; PIDs de prueba {pids:?}"));
        std::process::exit(3);
    }
    if reconcile {
        let ledger = lab.root.join("ledger.json");
        let record = rascal_core::ledger::read(&ledger)?.ok_or("no hay registro en disco")?;
        let escaped: Vec<u32> = pids.iter().copied().filter(|p| !job.contains(p)).collect();
        let recorded = escaped.iter().all(|p| record.strays.iter().any(|s| s.pid == *p));
        say(&format!("  registro: servidor {} · fuera del Job {:?} · incluye los escapados {escaped:?}: {recorded}", record.server.pid, record.strays.iter().map(|p| p.pid).collect::<Vec<_>>()));
        let r = rascal_core::ledger::reconcile(&ledger)?;
        std::thread::sleep(Duration::from_millis(500));
        let alive: Vec<u32> = pids.iter().copied().filter(|&p| process_alive(p)).collect();
        let s = run.close();
        let file_left = ledger.exists();
        let finished = lab.repo.join("finished.txt").exists();
        return Ok(check(
            name,
            !escaped.is_empty() && recorded && r.confirmed && alive.is_empty() && s.confirmed && !file_left && !finished,
            format!("escapados {}, en el registro {recorded}, reconciliación {r:?}, vivos después {}, cierre confirmado {}, registro borrado {}, marcador final {finished}", escaped.len(), alive.len(), s.confirmed, !file_left),
        ));
    }
    let s = run.close();
    let ledger_left = lab.root.join("ledger.json").exists();
    let alive_after_close: Vec<u32> = pids.iter().copied().filter(|&p| process_alive(p)).collect();
    if !alive_after_close.is_empty() {
        let t0 = Instant::now();
        while t0.elapsed() < Duration::from_secs(30) && pids.iter().any(|&p| process_alive(p)) {
            std::thread::sleep(Duration::from_millis(250));
        }
        let left: Vec<u32> = pids.iter().copied().filter(|&p| process_alive(p)).collect();
        say(&format!("  tras el cierre: vivos {alive_after_close:?}; {:.1} s después siguen {left:?}", t0.elapsed().as_secs_f32()));
        for p in left {
            // Limpieza de los procesos de prueba que escaparon.
            let _ = Command::new("taskkill").args(["/F", "/PID", &p.to_string()]).output();
        }
    }
    let finished = lab.repo.join("finished.txt").exists();
    Ok(check(
        name,
        status == "interrupted" && tracked_ok && s.confirmed && !ledger_left && alive_after_close.is_empty() && !finished,
        format!("en el Job {in_job}, rastreados {tracked_ok}, terminados fuera del Job {}, vivos tras interrupt {}, tras cierre {}, confirmado {}, registro borrado {}, marcador final {finished}", s.strays, alive_after_interrupt.len(), alive_after_close.len(), s.confirmed, !ledger_left),
    ))
}

/// Un hilo guardado sobrevive a cancelar: Codex aprende una palabra, se cancela un comando
/// aprobado cerrando el servidor, y un App Server nuevo reanuda el hilo y la recuerda.
fn resume() -> Result<bool, String> {
    let lab = Lab::new("resume");
    let (mut run, _) = Run::open(&lab)?;
    let thread = run.srv.thread_start_with(&lab.repo, false)?;
    let word = "albaricoque";
    let t1 = run.srv.turn_start(&thread, &lab.repo, &format!("Remember this secret word for later: {word}. Reply only with OK. Do not run commands."))?;
    let s1 = run.until_done(&t1, |r, req| {
        let d = deny(&r.srv, req);
        r.srv.decide(req, d).expect("respuesta");
    })?;
    let t2 = run.srv.turn_start(&thread, &lab.repo, &escalated("long.cjs"))?;
    let pids_file = lab.repo.join("pids.txt");
    let deadline = Instant::now() + TURN_LIMIT;
    while Instant::now() < deadline && !pids_file.exists() {
        if let Some(m) = run.next(Duration::from_millis(300)) {
            if let Some(req) = ApprovalRequest::from_incoming(&m) {
                let d = if is_cmd(&req, "long.cjs") { Decision::Accept } else { Decision::Cancel };
                run.srv.decide(&req, d).expect("respuesta");
            }
        }
    }
    let pids: Vec<u32> = fs::read_to_string(&pids_file).map_err(|_| "no arrancó long.cjs")?.split_whitespace().filter_map(|p| p.parse().ok()).collect();
    let _ = run.srv.turn_interrupt(&thread, &t2);
    let s = run.close();
    std::thread::sleep(Duration::from_millis(300));
    let alive = pids.iter().filter(|&&p| process_alive(p)).count();
    say(&format!("  turno 1 {s1}; cancelado con {} procesos; cierre confirmado {}, vivos {alive}", pids.len(), s.confirmed));

    let (mut run, _) = Run::open(&lab)?;
    let resumed = run.srv.thread_resume(&thread, &lab.repo)?;
    let t3 = run.srv.turn_start(&resumed, &lab.repo, "What was the secret word I asked you to remember? Reply with the word only. Do not run commands.")?;
    let mut answer = String::new();
    let deadline = Instant::now() + TURN_LIMIT;
    let mut s3 = String::new();
    while Instant::now() < deadline && s3.is_empty() {
        let Some(m) = run.next(Duration::from_millis(500)) else { continue };
        if let Some(req) = ApprovalRequest::from_incoming(&m) {
            let d = deny(&run.srv, &req);
            run.srv.decide(&req, d).expect("respuesta");
        } else if let Incoming::Notification { method, params } = &m {
            if method == "item/completed" && params.pointer("/item/type").and_then(Value::as_str) == Some("agentMessage") {
                answer = params.pointer("/item/text").and_then(Value::as_str).unwrap_or("").to_string();
            }
            if method == "turn/completed" && params.pointer("/turn/id").and_then(Value::as_str) == Some(t3.as_str()) {
                s3 = params.pointer("/turn/status").and_then(Value::as_str).unwrap_or("").to_string();
            }
        }
    }
    let s2 = run.close();
    let ok = s.confirmed && alive == 0 && resumed == thread && answer.to_lowercase().contains(word) && s2.confirmed;
    Ok(check("resume", ok, format!("mismo hilo {}, respuesta {answer:?}, turno {s3}", resumed == thread)))
}

/// Qué procesos hay en el Job y cuáles ve el rastreo fuera, sin turnos.
fn diag() -> Result<bool, String> {
    let lab = Lab::new("diag");
    let (run, _thread) = Run::open(&lab)?;
    for i in 0..3 {
        std::thread::sleep(Duration::from_secs(2));
        let job = run.srv.job_pids();
        let strays = run.srv.strays();
        say(&format!("  t{i}: Job {job:?} · Job activos {:?} · fuera {:?}", run.srv.job_active(), strays.iter().map(|p| p.pid).collect::<Vec<_>>()));
        for p in job.iter().copied().chain(strays.iter().map(|p| p.pid)) {
            say(&format!("    {}", ancestry(p)));
        }
    }
    run.close();
    Ok(true)
}

fn main() {
    let all = ["turn", "decline", "accept", "cancel-pending", "cancel-approved", "cancel-sandboxed", "reconcile"];
    let args: Vec<String> = std::env::args().skip(1).collect();
    let chosen: Vec<&str> = if args.is_empty() { all.to_vec() } else { args.iter().map(String::as_str).collect() };
    let mut failed = 0;
    for name in chosen {
        say(&format!("== {name}"));
        let result = match name {
            "turn" => turn(),
            "diag" => diag(),
            "decline" => decline(),
            "accept" => accept(),
            "cancel-pending" => cancel_pending(),
            "cancel-approved" => cancel_active(true, false),
            "cancel-sandboxed" => cancel_active(false, false),
            "reconcile" => cancel_active(true, true),
            "resume" => resume(),
            other => Err(format!("escenario desconocido: {other}")),
        };
        match result {
            Ok(true) => {}
            Ok(false) => failed += 1,
            Err(e) => {
                failed += 1;
                say(&format!("FALLA {name}: {e}"));
            }
        }
    }
    std::process::exit(if failed == 0 { 0 } else { 1 });
}
