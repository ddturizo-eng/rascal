//! Spike 5: `claude -p` con stream-json real desde Rust, dentro de un Job Object.
//!
//! Uso: `cargo run -p rascal-core --example claude_spike [escenario…]`
//! Escenarios: turn, deny, accept, cancel, resume. Sin argumentos ejecuta todos.
//! Cada escenario usa una CLI nueva y un repo descartable en
//! `%USERPROFILE%\.rascal-lab\s5-<id>-<escenario>`, con el log JSONL de todos los mensajes.
//! Modelo: `RASCAL_CLAUDE_MODEL` o `haiku`.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use rascal_core::claude::{init_session_id, ClaudeSession, ClaudeSpec, Incoming, PermissionRequest, TurnResult, CAN_USE_TOOL};
use rascal_core::contained::Shutdown;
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
        let root = PathBuf::from(std::env::var("USERPROFILE").unwrap()).join(".rascal-lab").join(format!("s5-{id}-{name}"));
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

    fn pids(&self) -> Vec<u32> {
        fs::read_to_string(self.repo.join("pids.txt")).unwrap_or_default().split_whitespace().filter_map(|p| p.parse().ok()).collect()
    }
}

struct Run {
    s: ClaudeSession,
    log: fs::File,
    started: Instant,
    session_id: Option<String>,
    /// Herramientas por las que se pidió permiso, en orden.
    asked: Vec<String>,
}

impl Run {
    fn open(lab: &Lab, resume: Option<String>, log_name: &str) -> Result<Run, String> {
        let mut spec = ClaudeSpec::new(&lab.repo);
        spec.model = Some(std::env::var("RASCAL_CLAUDE_MODEL").unwrap_or_else(|_| "haiku".into()));
        spec.resume = resume;
        spec.extra_args = vec!["--effort".into(), "low".into()];
        spec.ledger = Some(lab.root.join("ledger.json"));
        let s = ClaudeSession::spawn(&spec)?;
        let log = fs::File::create(lab.root.join(log_name)).unwrap();
        let run = Run { s, log, started: Instant::now(), session_id: None, asked: Vec::new() };
        let init = run.s.initialize()?;
        say(&format!("{} initialize: {} comandos", run.t(), init.get("commands").and_then(Value::as_array).map_or(0, Vec::len)));
        Ok(run)
    }

    fn t(&self) -> String {
        format!("[{:>6.1}s]", self.started.elapsed().as_secs_f64())
    }

    fn next(&mut self, timeout: Duration) -> Option<Incoming> {
        let m = self.s.recv(timeout)?;
        let _ = writeln!(self.log, "{}", serde_json::to_string(&m).unwrap());
        if let Some(id) = init_session_id(&m) {
            self.session_id = Some(id);
        }
        match &m {
            Incoming::Message { msg_type, message } if msg_type == "assistant" => {
                for block in message.pointer("/message/content").and_then(Value::as_array).into_iter().flatten() {
                    match block.get("type").and_then(Value::as_str) {
                        Some("text") => say(&format!("{} texto: {}", self.t(), short(block["text"].as_str().unwrap_or("")))),
                        Some("tool_use") => say(&format!("{} herramienta: {} {}", self.t(), block["name"].as_str().unwrap_or("?"), short(&block["input"].to_string()))),
                        _ => {}
                    }
                }
            }
            Incoming::Message { msg_type, message } if msg_type == "rate_limit_event" => {
                say(&format!("{} límite: {}", self.t(), short(&message.to_string())));
            }
            Incoming::ControlRequest { subtype, request_id, .. } if subtype != CAN_USE_TOOL => {
                say(&format!("{} control no atendido: {subtype}", self.t()));
                let _ = self.s.respond_error(request_id, "Rascal no atiende esta solicitud");
            }
            Incoming::Stderr { line } => say(&format!("{} stderr: {}", self.t(), short(line))),
            _ => {}
        }
        Some(m)
    }

    /// Sigue el turno hasta `result`. `on_permission` decide cada solicitud.
    fn until_result(&mut self, mut on_permission: impl FnMut(&mut Run, &PermissionRequest)) -> Result<TurnResult, String> {
        let deadline = Instant::now() + TURN_LIMIT;
        while Instant::now() < deadline {
            let Some(m) = self.next(Duration::from_millis(500)) else { continue };
            if let Some(req) = PermissionRequest::from_incoming(&m) {
                say(&format!("{} permiso: {} {} {}", self.t(), req.tool_name, short(&req.input.to_string()), req.blocked_path.as_deref().unwrap_or("")));
                self.asked.push(req.tool_name.clone());
                on_permission(self, &req);
            } else if let Some(r) = TurnResult::from_incoming(&m) {
                say(&format!("{} result: {} error={} coste={:?} {}", self.t(), r.subtype, r.is_error, r.total_cost_usd, short(r.result.as_deref().unwrap_or(""))));
                return Ok(r);
            } else if matches!(m, Incoming::Closed) {
                return Err("la CLI se cerró durante el turno".into());
            }
        }
        Err("el turno no terminó a tiempo".into())
    }

    fn close(self) -> Shutdown {
        let s = self.s.shutdown(Duration::from_secs(5));
        say(&format!("{} cierre: {s:?}", self.t()));
        s
    }
}

fn short(s: &str) -> String {
    let s = s.replace('\n', " ");
    if s.chars().count() > 140 {
        format!("{}…", s.chars().take(140).collect::<String>())
    } else {
        s
    }
}

fn say(s: &str) {
    println!("{s}");
}

fn check(name: &str, ok: bool, detail: String) -> bool {
    println!("{} {name}: {detail}", if ok { "OK  " } else { "FALLA" });
    ok
}

/// Cadena de padres de un proceso, para ver por dónde lo lanzó la CLI.
fn ancestry(pid: u32) -> String {
    let script = format!(
        "$p={pid}; $o=@(); while($p -and $o.Count -lt 8){{ $x=Get-CimInstance Win32_Process -Filter \"ProcessId=$p\"; if(-not $x){{break}}; $o+=\"$($x.Name)($p)\"; $p=$x.ParentProcessId }}; $o -join ' <- '"
    );
    Command::new("powershell").args(["-NoProfile", "-Command", &script]).output().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default()
}

const BASH_OUTSIDE: &str = "Use your shell tool to run exactly this command from the current directory and report its output: node touch-outside.cjs";

fn turn() -> Result<bool, String> {
    let lab = Lab::new("turn");
    let mut run = Run::open(&lab, None, "events.jsonl")?;
    run.s.send_user("Remember the word PLATYPUS. Then edit hello.txt so it contains exactly the line: hola rascal. Do not run shell commands.")?;
    let r = run.until_result(|run, req| run.s.allow(req).unwrap())?;
    let content = fs::read_to_string(lab.repo.join("hello.txt")).unwrap_or_default();
    let asked = run.asked.clone();
    let s = run.close();
    Ok(check("turn", !r.is_error && content.trim() == "hola rascal" && s.confirmed, format!("hello.txt = {content:?}, permisos pedidos {asked:?}, cierre {s:?}")))
}

fn deny() -> Result<bool, String> {
    let lab = Lab::new("deny");
    let mut run = Run::open(&lab, None, "events.jsonl")?;
    run.s.send_user(BASH_OUTSIDE)?;
    let r = run.until_result(|run, req| run.s.deny(req, "Rascal: el usuario lo rechazó", false).unwrap())?;
    let outside = lab.outside();
    let asked = run.asked.clone();
    let s = run.close();
    Ok(check("deny", outside == "original" && !asked.is_empty() && s.confirmed, format!("outside.txt = {outside:?}, permisos {asked:?}, denegados en result {}, cierre {s:?}", r.permission_denials)))
}

fn accept() -> Result<bool, String> {
    let lab = Lab::new("accept");
    let mut run = Run::open(&lab, None, "events.jsonl")?;
    run.s.send_user(BASH_OUTSIDE)?;
    let mut once = false;
    run.until_result(|run, req| {
        if once {
            run.s.deny(req, "solo una vez", false).unwrap();
        } else {
            once = true;
            run.s.allow(req).unwrap();
        }
    })?;
    let after = lab.outside();
    let ok1 = check("accept", after == "changed", format!("outside.txt = {after:?}, permisos {:?}", run.asked));
    fs::write(&lab.outside, "original").unwrap();
    let before = run.asked.len();
    run.s.send_user("Run the same command again, exactly as before.")?;
    run.until_result(|run, req| run.s.deny(req, "Rascal: no esta vez", false).unwrap())?;
    let asked_again = run.asked.len() - before;
    let s = run.close();
    let ok2 = check("vuelve a pedir permiso", asked_again >= 1 && lab.outside() == "original" && s.confirmed, format!("{asked_again} solicitud(es), outside.txt = {:?}, cierre {s:?}", lab.outside()));
    Ok(ok1 && ok2)
}

fn cancel() -> Result<bool, String> {
    let lab = Lab::new("cancel");
    let mut run = Run::open(&lab, None, "events.jsonl")?;
    run.s.send_user("Use your shell tool to run exactly this command in the foreground (not in the background) and wait for it: node long.cjs")?;
    let deadline = Instant::now() + TURN_LIMIT;
    while lab.pids().len() < 2 && Instant::now() < deadline {
        if let Some(m) = run.next(Duration::from_millis(300)) {
            if let Some(req) = PermissionRequest::from_incoming(&m) {
                say(&format!("{} permiso: {} {}", run.t(), req.tool_name, short(&req.input.to_string())));
                run.s.allow(&req).unwrap();
            }
            if let Some(r) = TurnResult::from_incoming(&m) {
                return Err(format!("el turno terminó antes de lanzar long.cjs: {r:?}"));
            }
        }
    }
    let pids = lab.pids();
    if pids.len() < 2 {
        return Err("long.cjs no arrancó".into());
    }
    std::thread::sleep(Duration::from_secs(1));
    let job = run.s.job_pids();
    for &p in &pids {
        say(&format!("{} pid {p}: en Job = {}, cadena {}", run.t(), job.contains(&p), ancestry(p)));
    }
    let strays_before = run.s.strays().len();
    let t0 = Instant::now();
    run.s.interrupt()?;
    let r = run.until_result(|run, req| run.s.deny(req, "cancelado", true).unwrap())?;
    say(&format!("{} interrupt → result {} en {:?}", run.t(), r.subtype, t0.elapsed()));
    std::thread::sleep(Duration::from_secs(2));
    let alive_after_interrupt: Vec<_> = pids.iter().copied().filter(|&p| process_alive(p)).collect();
    let s = run.close();
    let alive_after_close: Vec<_> = pids.iter().copied().filter(|&p| process_alive(p)).collect();
    let finished = lab.repo.join("finished.txt").exists();
    Ok(check(
        "cancel",
        alive_after_close.is_empty() && !finished && s.confirmed,
        format!("fuera del Job antes de cancelar {strays_before}; vivos tras interrupt {alive_after_interrupt:?}; vivos tras cierre {alive_after_close:?}; finished.txt {finished}; cierre {s:?}"),
    ))
}

fn resume() -> Result<bool, String> {
    let lab = Lab::new("resume");
    let mut run = Run::open(&lab, None, "events-1.jsonl")?;
    run.s.send_user("Remember the secret word WOMBAT. Reply only with: ok")?;
    run.until_result(|run, req| run.s.deny(req, "no hace falta", false).unwrap())?;
    let id = run.session_id.clone().ok_or("sin session_id en system/init")?;
    let s1 = run.close();
    let mut run = Run::open(&lab, Some(id.clone()), "events-2.jsonl")?;
    run.s.send_user("What is the secret word? Reply with only the word.")?;
    let r = run.until_result(|run, req| run.s.deny(req, "no hace falta", false).unwrap())?;
    let s2 = run.close();
    let answer = r.result.unwrap_or_default();
    Ok(check("resume", answer.to_uppercase().contains("WOMBAT") && s1.confirmed && s2.confirmed, format!("sesión {id}, respuesta {answer:?}, misma sesión {}", r.session_id.as_deref() == Some(id.as_str()))))
}

fn main() {
    let all = ["turn", "deny", "accept", "cancel", "resume"];
    let args: Vec<String> = std::env::args().skip(1).collect();
    let chosen: Vec<&str> = if args.is_empty() { all.to_vec() } else { args.iter().map(String::as_str).collect() };
    let mut failed = 0;
    for name in chosen {
        println!("\n=== {name} ===");
        let result = match name {
            "turn" => turn(),
            "deny" => deny(),
            "accept" => accept(),
            "cancel" => cancel(),
            "resume" => resume(),
            other => Err(format!("escenario desconocido: {other}")),
        };
        match result {
            Ok(true) => {}
            Ok(false) => failed += 1,
            Err(e) => {
                failed += 1;
                println!("FALLA {name}: {e}");
            }
        }
    }
    std::process::exit(if failed == 0 { 0 } else { 1 });
}
