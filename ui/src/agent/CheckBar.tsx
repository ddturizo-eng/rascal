import { useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { CircleCheck, Lock, Play, ScrollText, ShieldCheck, Square } from "lucide-react";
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

interface CheckInfo {
  attemptId: number;
  configured: { command: string; definitionHash: string; timeoutSecs: number } | null;
  running: boolean;
  status: {
    last: CheckRun | null;
    fingerprint: string | null;
    valid: boolean;
    reason: string | null;
    closure: { attemptId: number; checkId: number; fingerprint: string; approvedAt: number } | null;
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

function seconds(ms: number) {
  return ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`;
}

/**
 * Check obligatorio del intento (SPEC-004): ejecutarlo en el worktree, ver su salida y cerrar el
 * intento con aprobación humana cuando el último check pasó sobre los cambios actuales.
 */
export function CheckBar({ project, attempt }: { project: string; attempt: Attempt }) {
  const [info, setInfo] = useState<CheckInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState<string | null>(null);
  const [runningHere, setRunningHere] = useState(false);
  const [showOutput, setShowOutput] = useState(false);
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
        "El diff actual queda guardado como evidencia y no se podrán abrir más sesiones ni checks en este intento. " +
        "Rascal no integra ni hace push: la rama queda para ti.\n\n¿Aprobar y cerrar?",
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

  const configured = info?.configured ?? null;
  const status = info?.status;
  const last = status?.last ?? null;
  const closure = status?.closure ?? null;
  const closed = attempt.state === "closed" || !!closure;
  const sessionOpen = attempt.state === "active";
  const blocked = attempt.state === "blocked" || attempt.state === "failed" || attempt.state === "creating";

  const runBlocker = !configured
    ? "Configura el check del proyecto: campo `check` en projects.json"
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

  return (
    <div className="ag-check">
      <div className="ag-attempt-row">
        <ShieldCheck size={12} />
        <span>Check</span>
        {configured ? <code title={`Límite ${configured.timeoutSecs} s`}>{configured.command}</code> : null}
        <span className={`ag-check-badge ${badge.cls}`} title={badge.title}>
          {badge.text}
        </span>
        {last && !running && last.durationMs != null && (
          <span className="ag-attempt-base">
            #{last.id} · {seconds(last.durationMs)}
          </span>
        )}
        <span className="spacer" />
        {(output || running) && (
          <button className={`tb-btn icon ${showOutput ? "on" : ""}`} title="Salida del check" onClick={() => setShowOutput((s) => !s)}>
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
      {running && <div className="ag-check-note">No edites el worktree mientras corre el check: cualquier cambio invalida el resultado.</div>}
      {detail && <div className="ag-check-note">{detail}</div>}
      {error && <div className="ag-check-note bad">{error}</div>}
      {showOutput && (output || running) && (
        <pre className="ag-check-output" ref={outRef}>
          {output || "Esperando salida…"}
        </pre>
      )}
    </div>
  );
}
