import { useCallback, useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Ban, CheckCheck, CircleDashed, FileSearch, FolderOpen, GitBranch, OctagonPause, Pencil, Play, Plus, RefreshCw, Search, Sparkles } from "lucide-react";
import { useCurrentProject } from "../projects";
import { agentLabel, isOpen as sessionOpen, useAgents, type Attempt } from "../agent/store";
import { ATTEMPT_STATE } from "../agent/AgentPanel";
import { openPanel } from "../panels";
import { CopyButton } from "../CopyButton";

/** Tarea como texto para pegar en otra parte (un chat, un issue, otra herramienta). */
function taskText(t: { key: string; title: string; acceptance: string }) {
  const c = t.acceptance.trim();
  return c ? `${t.key} · ${t.title}\n\nCriterio de aceptación: ${c}` : `${t.key} · ${t.title}`;
}

/** Espejo de `rascal_core::task` (SPEC-001). */
type TaskState = "pending" | "ready" | "running" | "review" | "closed" | "blocked" | "done" | "discarded";
type MarkState = "blocked" | "review" | "done" | "discarded";

interface TaskMark {
  state: MarkState;
  note: string | null;
  by: "user" | "claude";
  at: number;
}

interface TaskAttempt {
  id: number;
  name: string;
  agent: string;
  state: Attempt["state"];
  note: string | null;
}

interface Task {
  id: number;
  project: string;
  key: string;
  title: string;
  acceptance: string;
  state: TaskState;
  attempts: TaskAttempt[];
  closedBy: string | null;
  mark: TaskMark | null;
}

interface ExportStatus {
  path: string;
  state: "ok" | "pending" | "conflict" | "error" | "paused";
  error: string | null;
}

interface TaskBoard {
  tasks: Task[];
  export: ExportStatus | null;
}

const STATE_LABEL: Record<TaskState, string> = {
  pending: "Pendiente",
  ready: "Preparada",
  running: "En ejecución",
  review: "En revisión",
  closed: "Cerrada",
  blocked: "Bloqueada",
  done: "Hecha",
  discarded: "Descartada",
};

/** Orden en la lista: lo que pide atención primero, lo terminado al final. */
const STATE_ORDER: TaskState[] = ["review", "blocked", "running", "ready", "pending", "done", "closed", "discarded"];
const isOpen = (s: TaskState) => s !== "closed" && s !== "done" && s !== "discarded";

/** Estados que se marcan a mano; «Sin marca» vuelve al que dan los intentos. */
const MARKS: { value: MarkState | "pending"; label: string; icon: typeof Ban; hint: string }[] = [
  { value: "pending", label: "Sin marca", icon: CircleDashed, hint: "El estado lo dan sus intentos" },
  { value: "blocked", label: "Bloqueada", icon: OctagonPause, hint: "Necesita algo de fuera: pide el motivo" },
  { value: "done", label: "Hecha", icon: CheckCheck, hint: "Resuelta fuera de Rascal, sin intento ni check" },
  { value: "discarded", label: "Descartada", icon: Ban, hint: "Ya no se hará" },
];

/** Cambiar el estado a mano: bloquear pide el motivo en línea. */
function MarkBar({ task, onMark }: { task: Task; onMark: (state: MarkState | "pending", note?: string) => Promise<void> }) {
  const current = task.mark?.state ?? "pending";
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState(task.mark?.note ?? "");
  const [error, setError] = useState<string | null>(null);
  const apply = (state: MarkState | "pending", n?: string) =>
    onMark(state, n).then(
      () => {
        setAsking(false);
        setError(null);
      },
      (e) => setError(String(e)),
    );
  return (
    <div className="tk-mark">
      <div className="tk-mark-opts" role="radiogroup" aria-label="Estado a mano">
        {MARKS.map((m) => (
          <button
            key={m.value}
            role="radio"
            aria-checked={current === m.value}
            data-value={m.value}
            className={`tk-mark-opt ${current === m.value ? "on" : ""}`}
            title={m.hint}
            onClick={() => (m.value === "blocked" ? setAsking(true) : void apply(m.value))}
          >
            <m.icon size={12} /> {m.label}
          </button>
        ))}
      </div>
      {asking && (
        <form
          className="tk-mark-note"
          onSubmit={(e) => {
            e.preventDefault();
            void apply("blocked", note);
          }}
        >
          <input autoFocus aria-label="Motivo del bloqueo" placeholder="¿Qué la bloquea?" value={note} onChange={(e) => setNote(e.target.value)} />
          <button className="tb-btn primary" type="submit" disabled={!note.trim()}>
            Bloquear
          </button>
          <button className="tb-btn" type="button" onClick={() => setAsking(false)}>
            Cancelar
          </button>
        </form>
      )}
      {error && <span className="bad">{error}</span>}
    </div>
  );
}

const EXPORT_LABEL: Record<ExportStatus["state"], string> = {
  ok: "al día",
  pending: "por escribir",
  conflict: "en conflicto",
  error: "con error",
  paused: "en pausa",
};

const POLL_MS = 2000;

/** Título y criterio: para crear una tarea o editar una abierta. */
function TaskForm({
  initial,
  submitLabel,
  onSubmit,
  onClose,
}: {
  initial?: { title: string; acceptance: string };
  submitLabel: string;
  onSubmit: (title: string, acceptance: string) => Promise<void>;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(initial?.title ?? "");
  const [acceptance, setAcceptance] = useState(initial?.acceptance ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="tk-form"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        onSubmit(title, acceptance).then(onClose, (err) => {
          setError(String(err));
          setBusy(false);
        });
      }}
    >
      <input autoFocus placeholder="Título" aria-label="Título" value={title} onChange={(e) => setTitle(e.target.value)} />
      <textarea
        placeholder="Criterio de aceptación: qué se debe poder comprobar"
        aria-label="Criterio de aceptación"
        rows={3}
        value={acceptance}
        onChange={(e) => setAcceptance(e.target.value)}
      />
      <div className="tk-form-foot">
        {error && <span className="bad">{error}</span>}
        <span className="spacer" />
        <button className="tb-btn" type="button" onClick={onClose}>
          Cancelar
        </button>
        <button className="tb-btn primary" type="submit" disabled={busy || !title.trim() || !acceptance.trim()}>
          {submitLabel}
        </button>
      </div>
    </form>
  );
}

function ExportBar({ status, onAction }: { status: ExportStatus; onAction: (action: "overwrite" | "pause" | "resume") => void }) {
  const file = status.path.replace(/\\/g, "/").split("/").slice(-2).join("/");
  const bad = status.state === "conflict" || status.state === "error";
  return (
    <div className={`tk-export ${bad ? "bad" : ""}`}>
      <span>
        <code title={status.path}>{file}</code> {EXPORT_LABEL[status.state]}
      </span>
      {status.error && <span className="tk-export-error">{status.error}</span>}
      <span className="spacer" />
      {status.state === "conflict" && (
        <>
          <button
            className="tb-btn"
            onClick={() => {
              if (confirm(`Se reemplazará ${status.path} con el roadmap de Rascal. Lo que tenga ahora se pierde. ¿Continuar?`)) onAction("overwrite");
            }}
          >
            Sobrescribir
          </button>
          <button className="tb-btn" onClick={() => onAction("pause")}>
            Pausar exportación
          </button>
        </>
      )}
      {status.state === "paused" && (
        <button className="tb-btn" onClick={() => onAction("resume")}>
          Reanudar
        </button>
      )}
    </div>
  );
}

export function TasksPanel() {
  const project = useCurrentProject((s) => s.id);
  const [board, setBoard] = useState<TaskBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [query, setQuery] = useState("");
  const select = useAgents((s) => s.select);
  const session = useAgents((s) => (project ? s.sessions[project] : undefined));
  // Con una sesión abierta, la tarea se trabaja en ella; otro intento espera a cerrarla.
  const busy = sessionOpen(session?.state) || session?.state.state === "starting" || session?.state.state === "stopping";
  const agentError = useAgents((s) => (project ? s.errors[project] : undefined));

  const projectRef = useRef(project);
  projectRef.current = project;
  const apply = useCallback((p: string, b: TaskBoard) => {
    if (projectRef.current === p) setBoard(b);
  }, []);

  const refresh = useCallback(() => {
    if (!project || !isTauri()) return Promise.resolve();
    const p = project;
    return invoke<TaskBoard>("tasks_list", { project: p }).then(
      (b) => {
        apply(p, b);
        setError(null);
      },
      (e) => setError(String(e)),
    );
  }, [project, apply]);

  // El estado de una tarea sale de sus intentos, que cambian en otros paneles: se consulta a menudo.
  useEffect(() => {
    setBoard(null);
    refresh();
    const t = setInterval(refresh, POLL_MS);
    return () => clearInterval(t);
  }, [refresh]);

  // Refresco a mano: la lista ya se consulta cada 2 s, pero el botón da certeza y feedback.
  const [spinning, setSpinning] = useState(false);
  const refreshNow = () => {
    setSpinning(true);
    void Promise.all([refresh(), new Promise((r) => setTimeout(r, 450))]).finally(() => setSpinning(false));
  };

  /** Tarea en revisión: su intento en Review, con el diff y el check. */
  const reviewAttempt = async (a: TaskAttempt) => {
    if (!project) return;
    await select(project, a.id);
    openPanel("review");
  };

  const call = async (cmd: string, args: Record<string, unknown>) => {
    if (!project) return;
    const p = project;
    apply(p, await invoke<TaskBoard>(cmd, { project: p, ...args }));
  };

  /** Propone la petición en Sesión: en la sesión abierta, o en un intento nuevo de la tarea. */
  const work = (task: Task, fresh: boolean) => {
    if (!project) return;
    openPanel("session");
    useAgents.getState().askTask(project, task, fresh);
  };

  /** Intento preparado (por Claude o antes): se muestra en Sesión, listo para escribir. */
  const openAttempt = async (a: TaskAttempt) => {
    if (!project) return;
    await select(project, a.id);
    openPanel("session");
  };

  const all = board?.tasks ?? [];
  const openCount = all.filter((t) => isOpen(t.state)).length;
  const q = query.trim().toLowerCase();
  const tasks = all
    .filter((t) => showAll || isOpen(t.state) || t.id === open)
    .filter((t) => !q || `${t.key} ${t.title} ${t.acceptance}`.toLowerCase().includes(q))
    .sort((a, b) => STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state) || a.id - b.id);

  return (
    <div className="tasks">
      <div className="ag-head">
        <div className="tk-filter" role="radiogroup" aria-label="Qué tareas mostrar">
          <button role="radio" aria-checked={!showAll} className={!showAll ? "on" : ""} onClick={() => setShowAll(false)}>
            Abiertas {openCount}
          </button>
          <button role="radio" aria-checked={showAll} className={showAll ? "on" : ""} onClick={() => setShowAll(true)}>
            Todas {all.length}
          </button>
        </div>
        <span className="spacer" />
        <button
          className={`tb-btn icon tk-refresh ${spinning ? "spinning" : ""}`}
          onClick={refreshNow}
          disabled={!project || spinning}
          aria-label="Refrescar tareas"
          title="Refrescar tareas"
        >
          <RefreshCw size={13} />
        </button>
        <button className="tb-btn" onClick={() => setCreating((v) => !v)} disabled={!project}>
          <Plus size={12} /> Tarea
        </button>
      </div>
      {all.length > 4 && (
        <label className="tk-search">
          <Search size={12} />
          <input aria-label="Buscar tareas" placeholder="Buscar por clave, título o criterio" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
      )}
      {board?.export && <ExportBar status={board.export} onAction={(action) => void call("tasks_export", { action }).catch((e) => setError(String(e)))} />}
      {creating && (
        <TaskForm submitLabel="Crear" onSubmit={(title, acceptance) => call("task_create", { title, acceptance })} onClose={() => setCreating(false)} />
      )}
      {(error || agentError) && <div className="ag-error">{error ?? agentError}</div>}
      <div className="tk-list">
        {board && all.length === 0 && !creating && (
          <div className="svc-empty">
            Sin tareas. Crea una con un título y un criterio de aceptación que se pueda comprobar, o pídeselo a Claude: ve las tareas del proyecto y puede crearlas.
          </div>
        )}
        {board && all.length > 0 && tasks.length === 0 && (
          <div className="svc-empty">{q ? "Ninguna tarea coincide." : `No hay tareas abiertas (${all.length - openCount} terminadas).`}</div>
        )}
        {tasks.map((t) => {
          const expanded = open === t.id;
          const last = t.attempts[t.attempts.length - 1];
          const ready = last && (last.state === "ready" || last.state === "stopped") ? last : null;
          const byClaude = t.mark?.by === "claude";
          return (
            <div key={t.id} className={`tk-item ${expanded ? "on" : ""} ${isOpen(t.state) ? "" : "done"}`} data-key={t.key}>
              <button className="tk-row" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : t.id)}>
                <code>{t.key}</code>
                <span className="tk-title">{t.title}</span>
                {byClaude && (
                  <span className="tk-by" title={`Claude la marcó ${STATE_LABEL[t.state].toLowerCase()}${t.mark?.note ? `: ${t.mark.note}` : ""}`}>
                    <Sparkles size={11} />
                  </span>
                )}
                <span className={`tk-state s-${t.state}`}>{STATE_LABEL[t.state]}</span>
              </button>
              {expanded && editing === t.id && (
                <TaskForm
                  initial={t}
                  submitLabel="Guardar"
                  onSubmit={(title, acceptance) => call("task_update", { id: t.id, title, acceptance })}
                  onClose={() => setEditing(null)}
                />
              )}
              {expanded && editing !== t.id && (
                <div className="tk-detail">
                  <div className="tk-acceptance">{t.acceptance}</div>
                  {t.attempts.length > 0 && (
                    <div className="tk-attempts">
                      {t.attempts.map((a) => (
                        <span key={a.id} className="tk-attempt" title={a.note ?? undefined}>
                          <code>{a.name}</code> {agentLabel(a.agent)} · {ATTEMPT_STATE[a.state]}
                        </span>
                      ))}
                    </div>
                  )}
                  {t.closedBy && <div className="ag-check-closed">Cerrada con el intento {t.closedBy}.</div>}
                  {t.mark && t.state !== "closed" && (
                    <div className={`tk-mark-info ${t.mark.state === "blocked" ? "bad" : ""}`}>
                      {t.mark.by === "claude" ? "Claude la marcó" : "Marcada"} {STATE_LABEL[t.mark.state].toLowerCase()}
                      {t.mark.note ? `: ${t.mark.note}` : "."}
                    </div>
                  )}
                  {t.state === "blocked" && !t.mark && last?.note && <div className="ag-check-note bad">{last.note}</div>}
                  {t.state !== "closed" && (
                    <MarkBar
                      key={`${t.id}-${t.mark?.state ?? "pending"}`}
                      task={t}
                      onMark={(state, note) => call("task_mark", { id: t.id, state, note: note ?? null })}
                    />
                  )}
                  {t.state !== "closed" && (
                    <div className="tk-actions">
                      {t.state === "review" && t.attempts.length > 0 && (
                        <button
                          className="tb-btn primary"
                          onClick={() => void reviewAttempt(t.attempts[t.attempts.length - 1])}
                          title="Abre el intento en Review: diff, check y «Aprobar y cerrar»"
                        >
                          <FileSearch size={12} /> Revisar
                        </button>
                      )}
                      {ready && (
                        <button className={`tb-btn ${t.state === "review" ? "" : "primary"}`} onClick={() => void openAttempt(ready)} title={`Muestra el intento ${ready.name} en Sesión: escribe para abrir su sesión`}>
                          <FolderOpen size={12} /> Abrir {ready.name}
                        </button>
                      )}
                      {/* Empezar es la acción principal de una tarea nueva; con intentos, lo principal
                          ocurre en Sesión y «Nuevo intento» se ve igual que allí. */}
                      {!t.attempts.length && (
                        <button
                          className={`tb-btn ${ready ? "" : "primary"}`}
                          onClick={() => work(t, false)}
                          title={
                            busy
                              ? `Propone la petición en la sesión abierta (${session?.attempt?.name ?? "intento actual"}); al enviarla, el intento pasa a ser de ${t.key}`
                              : "Propone la petición en Sesión; al enviarla se crea el intento (rama y worktree propios)"
                          }
                        >
                          <Play size={12} /> {busy ? "Pedir en la sesión" : "Empezar"}
                        </button>
                      )}
                      {(t.attempts.length > 0 || busy) && <button
                        className="tb-btn"
                        onClick={() => work(t, true)}
                        disabled={busy}
                        title={busy ? "Cierra la sesión abierta para empezar otro intento" : "Propone la petición en un intento nuevo de esta tarea (rama y worktree propios)"}
                      >
                        <GitBranch size={12} /> Nuevo intento
                      </button>}
                      <button className="tb-btn" onClick={() => setEditing(t.id)}>
                        <Pencil size={12} /> Editar
                      </button>
                      <CopyButton text={taskText(t)} label="Copiar la tarea: clave, título y criterio" className="tb-btn">
                        Copiar
                      </CopyButton>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
