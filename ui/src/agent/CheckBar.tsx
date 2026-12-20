import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Channel, invoke } from "@tauri-apps/api/core";
import { ChevronDown, ChevronRight, CircleCheck, Lock, Pencil, Play, ScrollText, ShieldCheck, Square, GitMerge } from "lucide-react";
import type { Attempt } from "./store";

/** Espejo de `rascal_core::check::CheckRun`. */
interface CheckRun {
  id: number;
  attemptId: number;
  definitionHash: string;
  command: string;
  fingerprintBefore: string;
  fingerprintAfter: string | null;
  state: "running" | "passed" | "failed" | "notRunnable" | "cancelled" | "interrupted";
  exitCode: number | null;
  output: string;
  note: string | null;
  startedAt: number;
  durationMs: number | null;
}

/** Espejo de `CheckConfig`: el check tal como está en `projects.json`. */
interface CheckConfig {
  program: string;
  args: string[];
  cwd: string | null;
  env: Record<string, string>;
  timeoutSecs: number | null;
}

interface CheckInfo {
  attemptId: number;
  configured: { config: CheckConfig; command: string; definitionHash: string; timeoutSecs: number } | null;
  running: boolean;
  status: {
    last: CheckRun | null;
    fingerprint: string | null;
    valid: boolean;
    reason: string | null;
    closure: {
      attemptId: number;
      checkId: number;
      fingerprint: string;
      approvedAt: number;
      /** Commit de la rama del intento con lo aprobado; `null` si se aprobó sin cambios. */
      commit: string | null;
      mergedInto: string | null;
      mergeCommit: string | null;
      mergedAt: number | null;
    } | null;
  };
}

type CheckStream = { kind: "started"; checkId: number; command: string } | { kind: "output"; text: string };

const RUN_LABEL: Record<CheckRun["state"], string> = {
  running: "en curso",
  passed: "pasó",
  failed: "falló",
  notRunnable: "no ejecutable",
  cancelled: "cancelado",
  interrupted: "interrumpido",
};

/** Salida que se conserva en la vista mientras corre (como el núcleo). */
const LIVE_LIMIT = 256 * 1024;

const DEFAULT_TIMEOUT = 600;

/**
 * Parte una línea en argumentos sin shell: separa por espacios y agrupa con comillas simples o
 * dobles. No hay escapes ni expansión (`\` queda tal cual, útil en rutas de Windows).
 */
export function splitArgs(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  let has = false;
  for (const ch of line) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (has) out.push(cur);
      cur = "";
      has = false;
    } else {
      cur += ch;
      has = true;
    }
  }
  if (quote) throw new Error(`Falta cerrar la comilla ${quote}`);
  if (has) out.push(cur);
  return out;
}

/** Inversa de `splitArgs` para mostrar una definición guardada. */
export function joinArgs(args: string[]): string {
  return args.map((a) => (a === "" || /[\s"']/.test(a) ? (a.includes('"') ? `'${a}'` : `"${a}"`) : a)).join(" ");
}

function parseEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) throw new Error(`Variable sin "=": ${line}`);
    env[line.slice(0, eq).trim()] = line.slice(eq + 1);
  }
  return env;
}

/** Editor del check del proyecto. Se guarda en `projects.json`; Rust lo valida. */
function CheckEditor({
  project,
  initial,
  onDone,
}: {
  project: string;
  initial: CheckConfig | null;
  onDone: (changed: boolean) => void;
}) {
  const [program, setProgram] = useState(initial?.program ?? "");
  const [args, setArgs] = useState(joinArgs(initial?.args ?? []));
  const [cwd, setCwd] = useState(initial?.cwd ?? "");
  const [timeout, setTimeoutSecs] = useState(String(initial?.timeoutSecs ?? DEFAULT_TIMEOUT));
  const [env, setEnv] = useState(
    Object.entries(initial?.env ?? {})
      .map(([k, v]) => `${k}=${v}`)
      .join("\n"),
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  let parsed: CheckConfig | null = null;
  let parseError: string | null = null;
  try {
    const secs = Number(timeout);
    if (!Number.isInteger(secs) || secs <= 0) throw new Error("El límite debe ser un número entero de segundos");
    parsed = { program: program.trim(), args: splitArgs(args), cwd: cwd.trim() || null, env: parseEnv(env), timeoutSecs: secs };
  } catch (e) {
    parseError = e instanceof Error ? e.message : String(e);
  }

  const save = async (check: CheckConfig | null) => {
    setBusy(true);
    setError(null);
    try {
      await invoke("project_set_check", { project, check });
      onDone(true);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const preview = parsed && parsed.program ? `${joinArgs([parsed.program, ...parsed.args])}${parsed.cwd ? `  (en ${parsed.cwd})` : ""}` : null;

  return (
    <form
      className="ag-check-editor"
      onSubmit={(e) => {
        e.preventDefault();
        if (parsed) void save(parsed);
      }}
    >
      <label>
        <span>Programa</span>
        <input value={program} onChange={(e) => setProgram(e.target.value)} placeholder="pnpm" spellCheck={false} autoFocus />
      </label>
      <label className="wide">
        <span>Argumentos</span>
        <input value={args} onChange={(e) => setArgs(e.target.value)} placeholder='test --run "con espacios"' spellCheck={false} />
      </label>
      <label>
        <span>Carpeta</span>
        <input value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="raíz del worktree" spellCheck={false} />
      </label>
      <label className="narrow">
        <span>Límite (s)</span>
        <input value={timeout} onChange={(e) => setTimeoutSecs(e.target.value)} inputMode="numeric" />
      </label>
      <label className="full">
        <span>Variables</span>
        <textarea value={env} onChange={(e) => setEnv(e.target.value)} placeholder="CI=1" rows={2} spellCheck={false} />
      </label>
      <div className="ag-check-editor-foot">
        <span className={parseError || error ? "bad" : undefined}>
          {parseError ??
            error ??
            (preview
              ? `Se ejecutará: ${preview}. Sin shell: sin tuberías, comodines ni variables. Cambiarlo deja no vigentes los checks anteriores.`
              : "Indica el programa.")}
        </span>
        <span className="spacer" />
        {initial && (
          <button
            type="button"
            className="tb-btn"
            disabled={busy}
            onClick={() => {
              if (confirm("¿Quitar el check del proyecto? Sin check no se puede cerrar ningún intento.")) void save(null);
            }}
          >
            Quitar
          </button>
        )}
        <button type="button" className="tb-btn" onClick={() => onDone(false)}>
          Cancelar
        </button>
        <button type="submit" className="tb-btn primary" disabled={busy || !parsed || !parsed.program}>
          Guardar
        </button>
      </div>
    </form>
  );
}

function seconds(ms: number) {
  return ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`;
}

/**
 * Check obligatorio del intento (SPEC-004): ejecutarlo en el worktree, ver su salida y cerrar el
 * intento con aprobación humana cuando el último check pasó sobre los cambios actuales.
 */
/**
 * Check del intento. En la cabecera de Sesión es un chip con su estado (`chipHost`, por portal);
 * desplegado, debajo, el comando, la salida y las acciones (ejecutar, aprobar, integrar).
 */
export function CheckBar({
  project,
  attempt,
  chipHost,
  open,
  onToggle,
}: {
  project: string;
  attempt: Attempt;
  chipHost: HTMLElement | null;
  open: boolean;
  onToggle: () => void;
}) {
  const [info, setInfo] = useState<CheckInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState<string | null>(null);
  const [runningHere, setRunningHere] = useState(false);
  const [showOutput, setShowOutput] = useState(false);
  const [editing, setEditing] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const outRef = useRef<HTMLPreElement>(null);
  const attemptRef = useRef(attempt.id);
  attemptRef.current = attempt.id;

  const load = async () => {
    const id = attempt.id;
    try {
      const i = await invoke<CheckInfo>("check_status", { project });
      if (attemptRef.current === id && i.attemptId === id) setInfo(i);
    } catch (e) {
      if (attemptRef.current === id) setError(String(e));
    }
  };

  // Al cambiar de intento se empieza de cero; al cambiar su estado (sesión, check) se recarga.
  useEffect(() => {
    setInfo(null);
    setLive(null);
    setError(null);
    setShowOutput(false);
  }, [attempt.id, project]);
  useEffect(() => void load(), [attempt.id, attempt.state, attempt.updatedAt, project]);

  const running = runningHere || !!info?.running;
  // Un check lanzado antes de recargar la ventana: se sigue su estado hasta que termine.
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => {
      setNow(Date.now());
      if (!runningHere) void load();
    }, 1000);
    return () => clearInterval(t);
  }, [running, runningHere]);

  useEffect(() => {
    const el = outRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [live, showOutput]);

  const run = async () => {
    setError(null);
    setLive("");
    setShowOutput(true);
    setRunningHere(true);
    setStartedAt(Date.now());
    setNow(Date.now());
    const channel = new Channel<CheckStream>();
    channel.onmessage = (m) => {
      if (m.kind === "output") setLive((cur) => ((cur ?? "") + m.text).slice(-LIVE_LIMIT));
    };
    try {
      await invoke<CheckRun>("check_run", { project, onOutput: channel });
      setLive(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setRunningHere(false);
      setStartedAt(null);
      await load();
    }
  };

  const cancel = async () => {
    try {
      await invoke("check_cancel", { project });
    } catch (e) {
      setError(String(e));
    }
  };

  const close = async () => {
    const last = info?.status.last;
    if (!last) return;
    const ok = confirm(
      `Cerrar el intento ${attempt.name} con el check #${last.id} (huella ${(last.fingerprintAfter ?? "").slice(0, 12)}).\n\n` +
        `Se hace un commit en ${attempt.branch} con exactamente estos cambios y el diff queda como evidencia. ` +
        "No se podrán abrir más sesiones ni checks en este intento. Integrarlo en tu rama es un paso aparte; Rascal nunca hace push.\n\n¿Aprobar y cerrar?",
    );
    if (!ok) return;
    setError(null);
    try {
      await invoke("attempt_close", { project, checkId: last.id });
    } catch (e) {
      setError(String(e));
    }
    await load();
  };

  const integrate = async () => {
    const root = await invoke<{ id: string; root: string }[]>("projects_list").then((ps) => ps.find((p) => p.id === project)?.root ?? "", () => "");
    const ok = confirm(
      `Integrar ${attempt.branch} en ${target ?? "la rama actual"} del checkout principal${root ? ` (${root})` : ""}.\n\n` +
        "Se crea un commit de merge. Tus cambios locales no se tocan: si el merge los pisaría o hay conflicto, no se cambia nada. Rascal no hace push.\n\n¿Integrar?",
    );
    if (!ok) return;
    setError(null);
    try {
      await invoke("attempt_integrate", { project });
    } catch (e) {
      setError(String(e));
    }
    await load();
    void loadTarget();
  };

  // Rama del checkout principal: allí va la integración.
  const [target, setTarget] = useState<string | null>(null);
  const loadTarget = () => invoke<string>("project_branch", { id: project }).then(setTarget, () => setTarget(null));
  useEffect(() => {
    void loadTarget();
    addEventListener("focus", loadTarget);
    return () => removeEventListener("focus", loadTarget);
  }, [project]);

  const configured = info?.configured ?? null;
  const status = info?.status;
  const last = status?.last ?? null;
  const closure = status?.closure ?? null;
  const closed = attempt.state === "closed" || !!closure;
  const sessionOpen = attempt.state === "active";
  const blocked = attempt.state === "blocked" || attempt.state === "failed" || attempt.state === "creating";

  const runBlocker = !configured
    ? "Configura el check del proyecto (lápiz)"
    : closed
      ? "El intento ya está cerrado"
      : sessionOpen
        ? "Cierra la sesión del agente antes de ejecutar el check"
        : blocked
          ? "El intento no está disponible"
          : null;

  let badge: { text: string; cls: string; title?: string };
  if (!info) badge = { text: "…", cls: "" };
  else if (closed) badge = { text: "cerrado", cls: "ok", title: closure ? new Date(closure.approvedAt).toLocaleString() : undefined };
  else if (running) badge = { text: `en curso${startedAt ? ` · ${seconds(now - startedAt)}` : ""}`, cls: "busy" };
  else if (!configured) badge = { text: "sin configurar", cls: "" };
  else if (!last) badge = { text: "sin ejecutar", cls: "" };
  else if (status?.valid) badge = { text: "pasó · vigente", cls: "ok" };
  else if (last.state === "passed") badge = { text: "pasó · no vigente", cls: "warn", title: status?.reason ?? undefined };
  else badge = { text: RUN_LABEL[last.state], cls: "bad", title: last.note ?? undefined };

  const output = live ?? last?.output ?? "";
  const detail =
    !running && !closed && last && !status?.valid
      ? last.state === "passed"
        ? status?.reason
        : (last.note ?? (last.exitCode != null ? `Código ${last.exitCode}.` : null))
      : null;

  const chip = (
    <button
      type="button"
      className={`ag-chip ag-check-chip ${open ? "on" : ""}`}
      aria-expanded={open}
      aria-label={`Check: ${badge.text}`}
      onClick={onToggle}
      title={`Check: ${badge.text}${badge.title ? ` · ${badge.title}` : ""}\n${open ? "Ocultar el check" : "Ver el check: comando, salida y acciones"}`}
    >
      <ShieldCheck size={12} />
      <span className={`ag-check-badge ${badge.cls}`}>{badge.text}</span>
      {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
    </button>
  );

  return (
    <>
    {chipHost && createPortal(chip, chipHost)}
    {open && (
    <div className="ag-check">
      <div className="ag-attempt-row">
        {configured ? <code title={`Límite ${configured.timeoutSecs} s`}>{configured.command}</code> : <span className="ag-attempt-base">Sin check configurado</span>}
        {last && !running && last.durationMs != null && (
          <span className="ag-attempt-base">
            #{last.id} · {seconds(last.durationMs)}
          </span>
        )}
        <span className="spacer" />
        {!running && (
          <button
            className={`tb-btn ${configured ? "icon" : ""} ${editing ? "on" : ""}`}
            title={configured ? "Editar el check del proyecto" : "Configurar el check del proyecto"}
            aria-label="Configurar el check"
            onClick={() => setEditing((v) => !v)}
          >
            <Pencil size={12} />
            {!configured && " Configurar"}
          </button>
        )}
        {(output || running) && (
          <button className={`tb-btn icon ${showOutput ? "on" : ""}`} title="Salida del check" aria-label="Salida del check" aria-pressed={showOutput} onClick={() => setShowOutput((s) => !s)}>
            <ScrollText size={12} />
          </button>
        )}
        {running ? (
          <button className="tb-btn" title="Detiene el check y todos sus procesos" disabled={!runningHere && !info?.running} onClick={() => void cancel()}>
            <Square size={12} /> Cancelar
          </button>
        ) : (
          !closed && (
            <button className="tb-btn" disabled={!!runBlocker || !info} title={runBlocker ?? "Ejecuta el check en el worktree del intento"} onClick={() => void run()}>
              <Play size={12} /> Ejecutar check
            </button>
          )
        )}
        {closed ? (
          <span className="ag-check-closed">
            <Lock size={12} /> Cerrado
          </span>
        ) : (
          <button
            className="tb-btn primary"
            disabled={!status?.valid || running}
            title={status?.valid ? "Aprobar el resultado y cerrar el intento" : (status?.reason ?? "")}
            onClick={() => void close()}
          >
            <CircleCheck size={12} /> Aprobar y cerrar
          </button>
        )}
      </div>
      {editing && !running && (
        <CheckEditor
          key={configured?.definitionHash ?? "nuevo"}
          project={project}
          initial={configured?.config ?? null}
          onDone={(changed) => {
            setEditing(false);
            if (changed) void load();
          }}
        />
      )}
      {closure && (
        <div className="ag-integrate">
          {closure.mergedInto ? (
            <span className="ag-integrate-done" title={closure.mergedAt ? new Date(closure.mergedAt).toLocaleString() : undefined}>
              <GitMerge size={12} /> Integrado en <code>{closure.mergedInto}</code> · merge <code>{closure.mergeCommit?.slice(0, 7)}</code>
            </span>
          ) : closure.commit ? (
            <>
              <span className="ag-check-note">
                Commit <code>{closure.commit.slice(0, 7)}</code> en <code>{attempt.branch}</code>
              </span>
              <span className="spacer" />
              <button
                className="tb-btn primary"
                disabled={!target}
                title={target ? `Merge de ${attempt.branch} en ${target}, en el checkout principal. Sin push.` : "El checkout principal no está en una rama"}
                onClick={() => void integrate()}
              >
                <GitMerge size={12} /> Integrar en {target ?? "…"}
              </button>
            </>
          ) : (
            <span className="ag-check-note">Aprobado sin cambios: no hay nada que integrar.</span>
          )}
        </div>
      )}
      {running && <div className="ag-check-note">No edites el worktree mientras corre el check: cualquier cambio invalida el resultado.</div>}
      {detail && <div className="ag-check-note">{detail}</div>}
      {info && !configured && !closed && <div className="ag-check-note">Para aprobar hace falta un check que pase sobre estos cambios: configúralo con el lápiz.</div>}
      {error && <div className="ag-check-note bad">{error}</div>}
      {showOutput && (output || running) && (
        <pre className="ag-check-output" ref={outRef}>
          {output || "Esperando salida…"}
        </pre>
      )}
    </div>
    )}
    </>
  );
}
