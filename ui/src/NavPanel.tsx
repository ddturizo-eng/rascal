import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Bot, ListChecks, Server, TerminalSquare } from "lucide-react";
import { useCurrentProject, useProjectList } from "./projects";
import { stateLabel, useAgents } from "./agent/store";
import { isActive, useServices } from "./services/store";
import { newTerminal, openPanel } from "./panels";

/** Tareas abiertas del proyecto, consultadas cada pocos segundos (cambian con los intentos). */
function useOpenTasks(project: string | null) {
  const [n, setN] = useState<number | null>(null);
  useEffect(() => {
    if (!project || !isTauri()) return setN(null);
    const p = project;
    const load = () =>
      invoke<{ tasks: { state: string }[] }>("tasks_list", { project: p }).then(
        (b) => useCurrentProject.getState().id === p && setN(b.tasks.filter((t) => t.state !== "closed").length),
        () => setN(null),
      );
    void load();
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, [project]);
  return n;
}

/** Navegación del proyecto activo: cada fila abre su panel y resume su estado. */
export function NavPanel() {
  const project = useCurrentProject((s) => s.id);
  const projects = useProjectList();
  const current = projects.find((p) => p.id === project) ?? null;
  const session = useAgents((s) => (project ? s.sessions[project] : undefined));
  const runs = useServices((s) => s.runs);
  const openTasks = useOpenTasks(project);
  const services = current?.services ?? [];
  const activeServices = services.filter((s) => isActive(runs[`${current?.id}/${s.name}`]?.status)).length;

  return (
    <nav className="pane nav" aria-label="Proyecto">
      <button className="row link" onClick={() => openPanel("tasks")}>
        <ListChecks size={14} />
        <span className="nav-label">Tareas</span>
        <span className="n">{openTasks === null ? "" : openTasks === 0 ? "sin abiertas" : `${openTasks} abierta${openTasks === 1 ? "" : "s"}`}</span>
      </button>
      <button className="row link" onClick={() => openPanel("session")}>
        <Bot size={14} />
        <span className="nav-label">Sesión</span>
        <span className="n">{stateLabel(session?.state).toLowerCase()}</span>
      </button>
      <button className="row link" onClick={() => openPanel("services")}>
        <Server size={14} />
        <span className="nav-label">Servicios</span>
        <span className="n">{services.length === 0 ? "ninguno" : `${activeServices}/${services.length} activos`}</span>
      </button>
      <button className="row link" onClick={() => newTerminal(current)} disabled={!current} title={current ? `Terminal nueva en ${current.root}` : undefined}>
        <TerminalSquare size={14} />
        <span className="nav-label">Terminal nueva</span>
      </button>
    </nav>
  );
}
