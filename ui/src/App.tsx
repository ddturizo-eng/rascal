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
import { TerminalPanel } from "./terminal/TerminalPanel";
import { destroySession } from "./terminal/registry";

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
  gap: 6,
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
      <div className="row sel">Tareas<span className="n">—</span></div>
      <div className="row">Agentes</div>
      <div className="row">Servicios</div>
      <div className="row">Archivos</div>
      <div className="row">Referencias</div>
      <div className="label">Spike 1</div>
      <div className="row">Shell, paneles y terminal</div>
    </div>
  );
}

const components: Record<string, React.FunctionComponent<IDockviewPanelProps>> = {
  nav: NavPanel,
  terminal: TerminalPanel,
  session: () => <Placeholder title="Sesión de agente" hint="Llega en el spike 4 (Codex App Server)." />,
  detail: () => <Placeholder title="Detalle de tarea" hint="Propiedades, checks y criterios." />,
  diff: () => <Placeholder title="Diff" hint="Revisión de cambios del worktree." />,
  checks: () => <Placeholder title="Checks" hint="Resultados de QA ligados al commit." />,
  refs: () => <Placeholder title="Referencias" hint="Behance, Dribbble, Pinterest, Mobbin." />,
  preview: () => <Placeholder title="Preview" hint="Panel embebido de la app en desarrollo." />,
};

function buildDefault(api: DockviewApi, activity: Activity) {
  if (activity === "build") {
    api.addPanel({ id: "session", component: "session", title: "Sesión" });
    api.addPanel({ id: "nav", component: "nav", title: "Proyecto", position: { referencePanel: "session", direction: "left" }, initialWidth: 248 });
    api.addPanel({ id: "detail", component: "detail", title: "Detalle", position: { referencePanel: "session", direction: "right" }, initialWidth: 288 });
    api.addPanel({ id: "term-1", component: "terminal", title: "Terminal 1", position: { direction: "below" }, initialHeight: 260 });
    api.addPanel({ id: "term-2", component: "terminal", title: "Terminal 2", position: { referencePanel: "term-1", direction: "within" } });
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

  const onReady = useCallback(
    (event: DockviewReadyEvent) => {
      apiRef.current = event.api;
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
        <span className="status">vibrancy: {vibrancy}</span>
      </header>
      <div className="dock">
        <DockviewReact components={components} onReady={onReady} theme={theme} />
      </div>
    </div>
  );
}
