import { useCallback, useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Pencil, Plus, Sparkles } from "lucide-react";
import { listProjects, useCurrentProject, type Project } from "../projects";
import { agentLabel, useAgents, type AgentKind, type Attempt } from "../agent/store";
import { ATTEMPT_STATE } from "../agent/AgentPanel";
import { openPanel } from "../panels";

/** Espejo de `rascal_core::task` (SPEC-001). */
type TaskState = "pending" | "running" | "review" | "closed" | "blocked";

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
  running: "En ejecución",
  review: "En revisión",
  closed: "Cerrada",
  blocked: "Bloqueada",
};

const EXPORT_LABEL: Record<ExportStatus["state"], string> = {
  ok: "al día",
  pending: "pendiente",
  conflict: "en conflicto",
  error: "con error",
  paused: "en pausa",
};

const AGENT_KEY = "rascal.agent.kind";
const POLL_MS = 2000;

function preferredAgent(): AgentKind {
  try {
    return localStorage.getItem(AGENT_KEY) === "codex" ? "codex" : "claude";
  } catch {
    return "claude";
  }
}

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
  const [projects, setProjects] = useState<Project[]>([]);
  const project = useCurrentProject((s) => s.id);
  const setProject = useCurrentProject((s) => s.set);
  const [board, setBoard] = useState<TaskBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const start = useAgents((s) => s.start);
  const agentError = useAgents((s) => (project ? s.errors[project] : undefined));

  useEffect(() => {
    void listProjects().then((ps) => {
      setProjects(ps);
      const cur = useCurrentProject.getState().id;
      if (!(cur && ps.some((p) => p.id === cur)) && ps[0]) setProject(ps[0].id);
    });
  }, [setProject]);

  const projectRef = useRef(project);
  projectRef.current = project;
  const apply = useCallback((p: string, b: TaskBoard) => {
    if (projectRef.current === p) setBoard(b);
  }, []);

  const refresh = useCallback(() => {
    if (!project || !isTauri()) return;
    const p = project;
    invoke<TaskBoard>("tasks_list", { project: p }).then(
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

  const call = async (cmd: string, args: Record<string, unknown>) => {
    if (!project) return;
    const p = project;
    apply(p, await invoke<TaskBoard>(cmd, { project: p, ...args }));
  };

  const work = async (task: Task) => {
    if (!project) return;
    openPanel("session");
    await start(project, "newAttempt", task.key, undefined, preferredAgent());
    refresh();
  };

  const tasks = board?.tasks ?? [];

  return (
    <div className="tasks">
      <div className="ag-head">
        <select value={project ?? ""} onChange={(e) => setProject(e.target.value)} aria-label="Proyecto">
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <span className="ag-provider">{tasks.length ? `${tasks.length} tarea${tasks.length === 1 ? "" : "s"}` : ""}</span>
        <span className="spacer" />
        <button className="tb-btn" onClick={() => setCreating((v) => !v)} disabled={!project}>
          <Plus size={12} /> Tarea
        </button>
      </div>
      {board?.export && <ExportBar status={board.export} onAction={(action) => void call("tasks_export", { action }).catch((e) => setError(String(e)))} />}
      {creating && (
        <TaskForm submitLabel="Crear" onSubmit={(title, acceptance) => call("task_create", { title, acceptance })} onClose={() => setCreating(false)} />
      )}
      {(error || agentError) && <div className="ag-error">{error ?? agentError}</div>}
      <div className="tk-list">
        {board && tasks.length === 0 && !creating && (
          <div className="svc-empty">Sin tareas. Crea una con un título y un criterio de aceptación que se pueda comprobar.</div>
        )}
        {tasks.map((t) => {
          const expanded = open === t.id;
          const last = t.attempts[t.attempts.length - 1];
          return (
            <div key={t.id} className={`tk-item ${expanded ? "on" : ""}`}>
              <button className="tk-row" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : t.id)}>
                <code>{t.key}</code>
                <span className="tk-title">{t.title}</span>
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
                  {t.state === "blocked" && last?.note && <div className="ag-check-note bad">{last.note}</div>}
                  {t.state !== "closed" && (
                    <div className="tk-actions">
                      <button className="tb-btn primary" onClick={() => void work(t)} title="Crea un intento de esta tarea y abre su sesión">
                        <Sparkles size={12} /> {t.attempts.length ? "Nuevo intento" : "Empezar"}
                      </button>
                      <button className="tb-btn" onClick={() => setEditing(t.id)}>
                        <Pencil size={12} /> Editar
                      </button>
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
