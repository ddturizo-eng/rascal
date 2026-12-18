import { useCallback, useEffect, useRef, useState } from "react";
import {
  DockviewReact,
  themeAbyssSpaced,
  type DockviewApi,
  type DockviewReadyEvent,
  type DockviewTheme,
  type IDockviewPanelProps,
} from "dockview-react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Plus, RotateCcw } from "lucide-react";
import { TerminalPanel } from "./terminal/TerminalPanel";
import { destroySession, pruneSessions, type TermParams } from "./terminal/registry";
import { listProjects, type Project } from "./projects";
import { AppearanceMenu } from "./appearance";
import { ServicesPanel } from "./services/ServicesPanel";
import { AgentPanel } from "./agent/AgentPanel";
import { TasksPanel } from "./tasks/TasksPanel";
import { openPanel, setOpenPanel } from "./panels";

type Activity = "build" | "review" | "design";
const ACTIVITIES: { id: Activity; label: string }[] = [
  { id: "build", label: "Build" },
  { id: "review", label: "Review" },
  { id: "design", label: "Design" },
];

const theme: DockviewTheme = {
  ...themeAbyssSpaced,
  name: "rascal",
  className: `${themeAbyssSpaced.className} dockview-theme-rascal`,
  gap: 4,
};

const layoutKey = (a: Activity) => `rascal.layout.v1.${a}`;

function Placeholder({ title, hint }: { title: string; hint: string }) {
  return (
    <div className="empty">
      <div>
        <b>{title}</b>
        {hint}
      </div>
    </div>
  );
}

function NavPanel() {
  return (
    <div className="pane">
      <div className="row">Inbox<span className="n">0</span></div>
      <div className="row link" onClick={() => openPanel("tasks")}>Tareas</div>
      <div className="row link" onClick={() => openPanel("session")}>Agentes</div>
      <div className="row link" onClick={() => openPanel("services")}>Servicios</div>
      <div className="row">Archivos</div>
      <div className="row">Referencias</div>
      <div className="label">Spikes</div>
      <div className="row">1 · Shell, paneles y terminal</div>
      <div className="row">2 · Terminal por proyecto</div>
      <div className="row">3 · Servicios con Job Objects</div>
      <div className="row">4 · Codex App Server</div>
    </div>
  );
}

const components: Record<string, React.FunctionComponent<IDockviewPanelProps>> = {
  nav: NavPanel,
  terminal: TerminalPanel,
  services: ServicesPanel,
  session: AgentPanel,
  tasks: TasksPanel,
  detail: () => <Placeholder title="Detalle de tarea" hint="Propiedades, checks y criterios." />,
  diff: () => <Placeholder title="Diff" hint="Revisión de cambios del worktree." />,
  checks: () => <Placeholder title="Checks" hint="Resultados de QA ligados al commit." />,
  refs: () => <Placeholder title="Referencias" hint="Behance, Dribbble, Pinterest, Mobbin." />,
  preview: () => <Placeholder title="Preview" hint="Panel embebido de la app en desarrollo." />,
};

const PANEL_TITLE: Record<string, string> = { services: "Servicios", session: "Sesión", tasks: "Tareas" };

function buildDefault(api: DockviewApi, activity: Activity) {
  if (activity === "build") {
    api.addPanel({ id: "session", component: "session", title: "Sesión" });
    api.addPanel({ id: "nav", component: "nav", title: "Proyecto", position: { referencePanel: "session", direction: "left" }, initialWidth: 248 });
    api.addPanel({ id: "tasks", component: "tasks", title: "Tareas", position: { referencePanel: "session", direction: "right" }, initialWidth: 320 });
    api.addPanel({ id: "term-1", component: "terminal", title: "Terminal 1", position: { direction: "below" }, initialHeight: 260 });
    api.addPanel({ id: "term-2", component: "terminal", title: "Terminal 2", position: { referencePanel: "term-1", direction: "within" } });
    api.addPanel({ id: "services", component: "services", title: "Servicios", position: { referencePanel: "term-1", direction: "within" } });
    api.getPanel("term-1")?.api.setActive();
  } else if (activity === "review") {
    api.addPanel({ id: "diff", component: "diff", title: "Diff" });
    api.addPanel({ id: "nav", component: "nav", title: "Proyecto", position: { referencePanel: "diff", direction: "left" }, initialWidth: 248 });
    api.addPanel({ id: "checks", component: "checks", title: "Checks", position: { referencePanel: "diff", direction: "right" }, initialWidth: 320 });
  } else {
    api.addPanel({ id: "refs", component: "refs", title: "Referencias" });
    api.addPanel({ id: "preview", component: "preview", title: "Preview", position: { referencePanel: "refs", direction: "right" } });
  }
}

/** Ids de terminal de los layouts guardados, para no cerrar sesiones de otras actividades. */
function savedTerminalIds(): Set<string> {
  const ids = new Set<string>();
  for (const a of ACTIVITIES) {
    try {
      const raw = localStorage.getItem(layoutKey(a.id));
      if (!raw) continue;
      const panels = JSON.parse(raw).panels as Record<string, { contentComponent?: string }>;
      for (const [id, p] of Object.entries(panels ?? {})) if (p.contentComponent === "terminal") ids.add(id);
    } catch {
      /* layout ilegible: se ignora */
    }
  }
  return ids;
}

function NewTerminalMenu({ onPick }: { onPick: (p: Project | null) => void }) {
  const [open, setOpen] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    void listProjects().then(setProjects);
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    addEventListener("mousedown", close);
    return () => removeEventListener("mousedown", close);
  }, [open]);
  const pick = (p: Project | null) => {
    setOpen(false);
    onPick(p);
  };
  return (
    <div className="menu-wrap" ref={ref}>
      <button className="tb-btn" title="Nueva terminal" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Plus size={14} /> Terminal
      </button>
      {open && (
        <div className="menu" role="menu">
          {projects.map((p) => (
            <button key={p.id} role="menuitem" onClick={() => pick(p)}>
              <span>{p.name}</span>
              <span className="hint">{p.root}</span>
            </button>
          ))}
          <button role="menuitem" onClick={() => pick(null)}>
            <span>Carpeta de usuario</span>
          </button>
        </div>
      )}
    </div>
  );
}

export function App() {
  const apiRef = useRef<DockviewApi | null>(null);
  const switching = useRef(false);
  const [activity, setActivity] = useState<Activity>(() => {
    try {
      return (localStorage.getItem("rascal.activity") as Activity) || "build";
    } catch {
      return "build";
    }
  });
  const activityRef = useRef(activity);
  const [vibrancy, setVibrancy] = useState<string>("—");

  const save = useCallback(() => {
    const api = apiRef.current;
    if (!api || switching.current) return;
    try {
      localStorage.setItem(layoutKey(activityRef.current), JSON.stringify(api.toJSON()));
    } catch {
      /* almacenamiento no disponible: el layout no se recuerda */
    }
  }, []);

  const load = useCallback((api: DockviewApi, a: Activity) => {
    switching.current = true;
    api.clear();
    let restored = false;
    try {
      const raw = localStorage.getItem(layoutKey(a));
      if (raw) {
        api.fromJSON(JSON.parse(raw));
        restored = api.panels.length > 0;
      }
    } catch {
      api.clear();
    }
    if (!restored) buildDefault(api, a);
    switching.current = false;
  }, []);

  const resetLayout = () => {
    const api = apiRef.current;
    if (!api) return;
    const a = activityRef.current;
    const extra = api.panels.filter((p) => p.api.component === "terminal" && !["term-1", "term-2"].includes(p.id));
    if (extra.length && !confirm(`Se cerrarán ${extra.length} terminal(es) que no están en el layout por defecto. ¿Continuar?`)) return;
    try {
      localStorage.removeItem(layoutKey(a));
    } catch {
      /* ignorar */
    }
    load(api, a);
    save();
    // Las terminales que no siguen en ningún layout se cierran de verdad.
    const keep = savedTerminalIds();
    api.panels.forEach((p) => keep.add(p.id));
    pruneSessions(keep);
  };

  const newTerminal = (project: Project | null) => {
    const api = apiRef.current;
    if (!api) return;
    const params: TermParams = project ? { cwd: project.root, shell: project.shell ?? undefined } : { cwd: "~" };
    const sibling = api.panels.find((p) => p.api.component === "terminal");
    const count = api.panels.filter((p) => p.api.component === "terminal").length + 1;
    api.addPanel({
      id: `term-${Date.now().toString(36)}`,
      component: "terminal",
      title: project ? `${project.name} ${count}` : `Terminal ${count}`,
      params,
      position: sibling ? { referencePanel: sibling.id, direction: "within" } : { direction: "below" },
    });
  };

  const onReady = useCallback(
    (event: DockviewReadyEvent) => {
      apiRef.current = event.api;
      setOpenPanel((id) => {
        const api = apiRef.current;
        if (!api) return;
        const existing = api.getPanel(id);
        if (existing) return existing.api.setActive();
        const sibling = api.panels.find((p) => p.api.component === "terminal");
        api.addPanel({
          id,
          component: id,
          title: PANEL_TITLE[id] ?? id,
          position:
            id === "session" || id === "tasks" || !sibling ? { direction: id === "session" || id === "tasks" ? "right" : "below" } : { referencePanel: sibling.id, direction: "within" },
        });
      });
      load(event.api, activityRef.current);
      event.api.onDidLayoutChange(save);
      event.api.onDidRemovePanel((panel) => {
        // Cerrar un panel de terminal mata su proceso; cambiar de actividad no.
        if (!switching.current && panel.api.component === "terminal") destroySession(panel.id);
      });
    },
    [load, save],
  );

  const switchTo = (a: Activity) => {
    const api = apiRef.current;
    if (!api || a === activityRef.current) return;
    save();
    activityRef.current = a;
    setActivity(a);
    try {
      localStorage.setItem("rascal.activity", a);
    } catch {
      /* ignorar */
    }
    load(api, a);
  };

  useEffect(() => {
    if (!isTauri()) return;
    invoke<string>("window_vibrancy")
      .then((mode) => {
        setVibrancy(mode);
        document.documentElement.dataset.vibrancy = mode === "none" ? "off" : "on";
      })
      .catch(() => setVibrancy("error"));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.shiftKey || e.altKey) return;
      const idx = ["1", "2", "3"].indexOf(e.key);
      if (idx >= 0) {
        e.preventDefault();
        switchTo(ACTIVITIES[idx].id);
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });

  return (
    <div className="app">
      <header className="titlebar">
        <div className="appicon">R</div>
        <div className="crumbs">
          <span>rascal</span>
          <span className="sep">/</span>
          <span className="branch">main</span>
        </div>
        <div className="seg" role="group" aria-label="Actividad">
          {ACTIVITIES.map((a, i) => (
            <button key={a.id} aria-pressed={activity === a.id} title={`Ctrl+${i + 1}`} onClick={() => switchTo(a.id)}>
              {a.label}
            </button>
          ))}
        </div>
        <span className="spacer" />
        <NewTerminalMenu onPick={newTerminal} />
        <AppearanceMenu />
        <button className="tb-btn icon" title="Restablecer el layout de esta actividad" onClick={resetLayout}>
          <RotateCcw size={14} />
        </button>
        <span className="status">vibrancy: {vibrancy}</span>
      </header>
      <div className="dock">
        <DockviewReact components={components} onReady={onReady} theme={theme} />
      </div>
    </div>
  );
}
