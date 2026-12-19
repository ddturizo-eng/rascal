import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Bot, GitBranch, ListChecks, Plus, Server, TerminalSquare } from "lucide-react";
import { useCurrentProject, useProjectList } from "./projects";
import { isOpen, stateLabel, useAgents, type Attempt } from "./agent/store";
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
        (b) => useCurrentProject.getState().id === p && setN(b.tasks.filter((t) => !["closed", "done", "discarded"].includes(t.state)).length),
        () => setN(null),
      );
    void load();
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, [project]);
  return n;
}

/** Intentos del proyecto (del más reciente al más antiguo), consultados cada pocos segundos. */
function useAttempts(project: string | null, key: unknown) {
  const [list, setList] = useState<Attempt[]>([]);
  useEffect(() => {
    if (!project || !isTauri()) return setList([]);
    const p = project;
    const load = () =>
      invoke<Attempt[]>("attempt_list", { project: p }).then(
        (l) => useCurrentProject.getState().id === p && setList(l),
        () => {},
      );
    void load();
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [project, key]);
  return list;
}

const DOT: Partial<Record<Attempt["state"], string>> = { active: "dot busy", checking: "dot busy", blocked: "dot bad", failed: "dot bad", ready: "dot ok", stopped: "dot ok" };
const SHORT: Record<Attempt["state"], string> = {
  creating: "creando",
  ready: "listo",
  active: "en sesión",
  stopped: "en revisión",
  blocked: "bloqueado",
  failed: "falló",
  checking: "check",
  closed: "cerrado",
};
/** Intentos cerrados que se muestran (los más recientes); el resto sigue en el selector de Sesión. */
const CLOSED_SHOWN = 3;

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
  const shown = session?.attempt ?? null;
  const fresh = useAgents((s) => (project ? !!s.fresh[project] : false));
  const attempts = useAttempts(project, `${shown?.id}:${shown?.state}`);
  const locked = isOpen(session?.state) || session?.state.state === "starting" || session?.state.state === "stopping";
  const open = attempts.filter((a) => a.state !== "closed");
  const closed = attempts.filter((a) => a.state === "closed").slice(0, CLOSED_SHOWN);
  const pick = (a: Attempt) => {
    if (!project) return;
    openPanel("session");
    const agents = useAgents.getState();
    agents.setFresh(project, false);
    if (a.id !== shown?.id) void agents.select(project, a.id);
  };
  const row = (a: Attempt) => {
    const here = a.id === shown?.id && !fresh;
    const busyElsewhere = locked && a.id !== shown?.id;
    return (
      <button
        key={a.id}
        className={`row link attempt ${here ? "on" : ""} ${a.state === "closed" ? "dim" : ""}`}
        disabled={busyElsewhere || a.state === "failed" || a.state === "creating"}
        aria-current={here ? "true" : undefined}
        title={busyElsewhere ? "Cierra la sesión abierta para cambiar de intento" : `${a.branch}\n${a.worktree}`}
        onClick={() => pick(a)}
      >
        <span className={DOT[a.state] ?? "dot"} />
        <span className="nav-label">
          <span className="nav-attempt">{a.task ?? a.name}</span>
          <code className="nav-branch">{a.branch.replace(/^rascal\//, "")}</code>
        </span>
        <span className="n">{SHORT[a.state]}</span>
      </button>
    );
  };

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
      <div className="nav-section">
        <span>Intentos</span>
        <button
          className="tb-btn icon"
          disabled={!project || locked}
          aria-label="Intento nuevo"
          title={locked ? "Cierra la sesión abierta para empezar otro intento" : "Intento nuevo: escribe la petición en Sesión y envía"}
          onClick={() => {
            if (!project) return;
            openPanel("session");
            useAgents.getState().setFresh(project, true);
          }}
        >
          <Plus size={13} />
        </button>
      </div>
      {attempts.length === 0 && (
        <div className="nav-empty">
          <GitBranch size={12} /> Sin intentos. Escribe en Sesión para empezar uno.
        </div>
      )}
      {open.map(row)}
      {closed.map(row)}
      <div className="nav-section" />
      <button className="row link" onClick={() => newTerminal(current)} disabled={!current} title={current ? `Terminal nueva en ${current.root}` : undefined}>
        <TerminalSquare size={14} />
        <span className="nav-label">Terminal nueva</span>
      </button>
    </nav>
  );
}
