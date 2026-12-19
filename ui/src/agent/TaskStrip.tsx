import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { ChevronDown, ChevronRight, ListChecks, Sparkles } from "lucide-react";
import { openPanel } from "../panels";

interface StripTask {
  key: string;
  title: string;
  acceptance: string;
  state: string;
  mark: { state: string; note: string | null; by: "user" | "claude" } | null;
}

const LABEL: Record<string, string> = {
  pending: "Pendiente",
  ready: "Preparada",
  running: "En ejecución",
  review: "En revisión",
  closed: "Cerrada",
  blocked: "Bloqueada",
  done: "Hecha",
  discarded: "Descartada",
};

/**
 * La tarea del intento, en Sesión: qué se está haciendo y con qué criterio se da por buena,
 * sin ir al panel Tareas. El estado se consulta cada pocos segundos (Claude puede cambiarlo).
 * Se ve como chip en la cabecera (`chipHost`, por portal) y el criterio se despliega debajo.
 */
export function TaskStrip({
  project,
  taskKey,
  chipHost,
  open,
  onToggle,
}: {
  project: string;
  taskKey: string;
  chipHost: HTMLElement | null;
  open: boolean;
  onToggle: () => void;
}) {
  const [task, setTask] = useState<StripTask | null>(null);
  useEffect(() => {
    if (!isTauri()) return;
    let live = true;
    const load = () =>
      invoke<{ tasks: StripTask[] }>("tasks_list", { project }).then(
        (b) => live && setTask(b.tasks.find((t) => t.key === taskKey) ?? null),
        () => {},
      );
    void load();
    const t = setInterval(load, 3000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [project, taskKey]);
  if (!task) return null;
  const chip = (
    <button
      type="button"
      className={`ag-chip ag-task-row ${open ? "on" : ""}`}
      aria-expanded={open}
      onClick={onToggle}
      title={`${task.key} · ${task.title}\n${open ? "Ocultar el criterio" : "Ver el criterio de aceptación"}`}
    >
      <ListChecks size={12} />
      <code>{task.key}</code>
      <span className="ag-task-title">{task.title}</span>
      {task.mark?.by === "claude" && (
        <span className="tk-by" title={`Claude la marcó${task.mark.note ? `: ${task.mark.note}` : ""}`}>
          <Sparkles size={11} />
        </span>
      )}
      <span className={`tk-state s-${task.state}`}>{LABEL[task.state] ?? task.state}</span>
      {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
    </button>
  );
  return (
    <>
      {chipHost && createPortal(chip, chipHost)}
      {open && (
        <div className="ag-task">
          <div className="ag-task-detail">
            <div className="ag-task-name">
              <code>{task.key}</code> {task.title}
            </div>
            <div className="ag-task-label">Criterio de aceptación</div>
            <div className="tk-acceptance">{task.acceptance}</div>
            {task.mark?.note && <div className={`tk-mark-info ${task.mark.state === "blocked" ? "bad" : ""}`}>{task.mark.note}</div>}
            <button className="ag-compose-link" onClick={() => openPanel("tasks")}>
              Ver en Tareas
            </button>
          </div>
        </div>
      )}
    </>
  );
}
