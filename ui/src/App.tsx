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
import { Plus, Settings } from "lucide-react";
import { TerminalPanel } from "./terminal/TerminalPanel";
import { destroySession, pruneSessions, type TermParams } from "./terminal/registry";
import { useProjectList, type Project } from "./projects";
import { ProjectSwitcher } from "./ProjectSwitcher";
import { AppearanceMenu } from "./appearance";
import { ServicesPanel } from "./services/ServicesPanel";
import { AgentPanel } from "./agent/AgentPanel";
import { ReviewPanel } from "./agent/ReviewPanel";
import { TasksPanel } from "./tasks/TasksPanel";
import { openPanel, setNewTerminal, setOpenPanel } from "./panels";
import { NavPanel } from "./NavPanel";
import mark from "./assets/rascal-mark.png";
import { SettingsPanel } from "./settings/SettingsPanel";
import {
  LEGACY,
  adaptToWidth,
  applyConstraints,
  applyLayout,
  applyPreset,
  componentOf,
  expand,
  forgetGroup,
  forgetLayout,
  groupAt,
  onSashDoubleClick,
  readLayout,
  readSpaces,
  savedTerminalIds,
  snapshot,
  useLayout,
  writeLayout,
  writeSpaces,
  type Activity,
} from "./layout/dock";
import { GroupActions, SpacesMenu } from "./layout/LayoutControls";
import { useDismiss } from "./useDismiss";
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

const components: Record<string, React.FunctionComponent<IDockviewPanelProps>> = {
  nav: NavPanel,
  terminal: TerminalPanel,
  services: ServicesPanel,
  session: AgentPanel,
  review: ReviewPanel,
  tasks: TasksPanel,
  settings: SettingsPanel,
  // Marcadores de layouts guardados antes de que existieran Tareas y el diff en Sesión: se
  // dibujan como su sustituto y `migrateLegacy` los renombra o los quita si sobran.
  detail: TasksPanel,
  diff: AgentPanel,
  checks: TasksPanel,
  refs: () => <Placeholder title="Referencias" hint="Llega con el spike 6: navegador con tu perfil para guardar referencias de Behance, Dribbble o Mobbin." />,
  preview: () => <Placeholder title="Vista previa" hint="Llega con el spike 6: la app del proyecto en desarrollo, junto a sus referencias." />,
};

const PANEL_TITLE: Record<string, string> = { services: "Servicios", session: "Sesión", review: "Revisión", tasks: "Tareas", nav: "Proyecto", settings: "Ajustes" };
/** Paneles únicos que el menú de espacios ofrece abrir, en orden. */
const OPENABLE = ["nav", "session", "review", "tasks", "services", "settings"];

/** Tras cargar un layout guardado: renombra los marcadores antiguos o los quita si su
 *  sustituto ya está, y aplica los mínimos. */
function migrateLegacy(api: DockviewApi, activity: Activity) {
  const present = new Set(api.panels.filter((p) => !(p.api.component in LEGACY)).map((p) => p.api.component));
  for (const panel of [...api.panels]) {
    const target = LEGACY[panel.api.component];
    if (!target) continue;
    if (present.has(target)) {
      api.removePanel(panel);
    } else {
      present.add(target);
      panel.api.setTitle(PANEL_TITLE[target]);
    }
  }
  if (activity === "review") addReviewOnce(api);
  applyConstraints(api);
  requestAnimationFrame(() => balanceOnce(api, activity));
}

/** Una vez: los layouts de Review guardados antes del panel Revisión lo reciben como pestaña
 *  delante de Sesión. Si después el usuario lo cierra, no vuelve solo. */
function addReviewOnce(api: DockviewApi) {
  const flag = "rascal.layout.review-panel.v1";
  try {
    if (localStorage.getItem(flag)) return;
    localStorage.setItem(flag, "1");
  } catch {
    return;
  }
  if (api.panels.some((p) => p.api.component === "review")) return;
  const session = api.panels.find((p) => componentOf(p.api.component) === "session");
  api.addPanel({
    id: "review",
    component: "review",
    title: PANEL_TITLE.review,
    position: session ? { referencePanel: session.id, direction: "within" } : undefined,
  });
}

/** Una vez por actividad: los layouts guardados antes de quitar Detalle dejaron a Sesión más
 *  estrecha que Tareas. Se devuelve el ancho a Sesión; después manda lo que elija el usuario.
 *  Va un fotograma después de cargar: antes, dockview aún no tiene medidas. */
function balanceOnce(api: DockviewApi, activity: Activity) {
  const flag = `rascal.layout.balanced.v3.${activity}`;
  try {
    if (localStorage.getItem(flag)) return;
    const session = api.panels.find((p) => componentOf(p.api.component) === "session");
    const tasks = api.panels.find((p) => componentOf(p.api.component) === "tasks");
    if (!session || !tasks || session.group === tasks.group) return localStorage.setItem(flag, "1");
    if (!session.group.api.width) return; // sin medir todavía: se intenta en la próxima carga
    if (session.group.api.width < tasks.group.api.width) tasks.group.api.setSize({ width: 340 });
    const nav = api.panels.find((p) => p.api.component === "nav");
    if (nav && nav.group !== session.group && nav.group.api.width > 320) nav.group.api.setSize({ width: 248 });
    localStorage.setItem(flag, "1");
  } catch {
    /* sin localStorage: no se reequilibra */
  }
}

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
    // Revisar = el panel Revisión (archivos, diff con comentarios, check y veredicto) delante,
    // la conversación del intento como pestaña detrás y sus tareas al lado.
    api.addPanel({ id: "review", component: "review", title: "Revisión" });
    api.addPanel({ id: "session", component: "session", title: "Sesión", position: { referencePanel: "review", direction: "within" } });
    api.addPanel({ id: "tasks", component: "tasks", title: "Tareas", position: { referencePanel: "review", direction: "right" }, initialWidth: 320 });
    api.getPanel("review")?.api.setActive();
  } else {
    api.addPanel({ id: "refs", component: "refs", title: "Referencias" });
    api.addPanel({ id: "preview", component: "preview", title: "Preview", position: { referencePanel: "refs", direction: "right" } });
  }
}

function NewTerminalMenu({ onPick }: { onPick: (p: Project | null) => void }) {
  const [open, setOpen] = useState(false);
  const projects = useProjectList();
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(open, () => setOpen(false), ref);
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
    writeLayout(activityRef.current, snapshot(api));
  }, []);

  /** Pone un layout (el guardado, el de un espacio o el de por defecto) sin matar terminales. */
  const load = useCallback((api: DockviewApi, a: Activity, layout = readLayout(a)) => {
    switching.current = true;
    if (api.hasMaximizedGroup()) api.exitMaximizedGroup();
    api.clear();
    useLayout.setState({ collapsed: {}, maximized: false, spaces: readSpaces(a) });
    if (!layout || !applyLayout(api, layout)) {
      api.clear();
      buildDefault(api, a);
    }
    migrateLegacy(api, a);
    switching.current = false;
  }, []);

  /** Cierra las terminales que ya no están en el dock ni en ningún layout o espacio guardado. */
  const prune = () => {
    const api = apiRef.current;
    if (!api) return;
    const keep = savedTerminalIds(ACTIVITIES.map((x) => x.id));
    api.panels.forEach((p) => keep.add(p.id));
    pruneSessions(keep);
  };

  const resetLayout = () => {
    const api = apiRef.current;
    if (!api) return;
    const a = activityRef.current;
    const extra = api.panels.filter((p) => p.api.component === "terminal" && !["term-1", "term-2"].includes(p.id));
    if (extra.length && !confirm(`Se cerrarán ${extra.length} terminal(es) que no están en el layout por defecto. ¿Continuar?`)) return;
    forgetLayout(a);
    load(api, a, null);
    save();
    prune();
  };

  const spaces = {
    preset: (id: Parameters<typeof applyPreset>[1]) => apiRef.current && applyPreset(apiRef.current, id),
    apply: (name: string) => {
      const api = apiRef.current;
      const space = useLayout.getState().spaces.find((s) => s.name === name);
      if (!api || !space) return;
      load(api, activityRef.current, space.layout);
      save();
    },
    save: (name: string) => {
      const api = apiRef.current;
      if (!api) return;
      const rest = useLayout.getState().spaces.filter((s) => s.name !== name);
      writeSpaces(activityRef.current, [...rest, { name, layout: snapshot(api) }]);
    },
    remove: (name: string) => {
      writeSpaces(
        activityRef.current,
        useLayout.getState().spaces.filter((s) => s.name !== name),
      );
      prune();
    },
    panels: () => {
      const present = new Set(apiRef.current?.panels.map((p) => componentOf(p.api.component)) ?? []);
      return OPENABLE.map((id) => ({ id, label: PANEL_TITLE[id], present: present.has(id) }));
    },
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
      setNewTerminal(newTerminal);
      setOpenPanel((id) => {
        const api = apiRef.current;
        if (!api) return;
        const existing = api.panels.find((p) => componentOf(p.api.component) === id);
        if (existing) {
          if (useLayout.getState().collapsed[existing.group.id]) expand(api, existing.group);
          return existing.api.setActive();
        }
        const sibling = api.panels.find((p) => p.api.component === "terminal");
        // Ajustes se abre como pestaña junto a Tareas (o Sesión): sitio para formularios.
        const side = api.panels.find((p) => componentOf(p.api.component) === "tasks") ?? api.panels.find((p) => componentOf(p.api.component) === "session");
        const panel = api.addPanel({
          id,
          component: id,
          title: PANEL_TITLE[id] ?? id,
          position:
            id === "settings" && side
              ? { referencePanel: side.id, direction: "within" }
              : id === "session" || id === "tasks" || id === "settings" || !sibling
                ? { direction: id === "session" || id === "tasks" || id === "settings" ? "right" : "below" }
                : { referencePanel: sibling.id, direction: "within" },
        });
        applyConstraints(api, panel.group);
      });
      load(event.api, activityRef.current);
      const api = event.api;
      api.onDidLayoutChange(save);
      api.onDidRemovePanel((panel) => {
        // Cerrar un panel de terminal mata su proceso; cambiar de actividad o de espacio no.
        if (!switching.current && panel.api.component === "terminal") destroySession(panel.id);
      });
      // Un panel que cae en un grupo colapsado lo expande; en otro, recalcula sus mínimos.
      const placed = (panel: { group: Parameters<typeof applyConstraints>[1] }) => {
        if (switching.current || !panel.group) return;
        if (useLayout.getState().collapsed[panel.group.id]) expand(api, panel.group);
        else applyConstraints(api, panel.group);
      };
      api.onDidAddPanel(placed);
      api.onDidMovePanel((e) => placed(e.panel));
      api.onDidRemoveGroup((g) => forgetGroup(g.id));
      api.onDidMaximizedGroupChange(() => useLayout.setState({ maximized: api.hasMaximizedGroup() }));
    },
    [load, save],
  );

  // Colapsar o expandir no siempre mueve un divisor: se guarda también al cambiar ese estado.
  useEffect(() => useLayout.subscribe((s, prev) => s.collapsed !== prev.collapsed && save()), [save]);

  const dockRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = dockRef.current;
    if (!el) return;
    const dbl = (e: MouseEvent) => {
      const api = apiRef.current;
      const target = e.target as HTMLElement;
      if (!api) return;
      const sash = target.closest<HTMLElement>(".dv-sash");
      if (sash) return onSashDoubleClick(api, sash, e);
      // Doble clic en la cabecera: expande si está colapsado; si no, enfoca o deja de enfocar.
      if (!target.closest(".dv-tabs-and-actions-container") || target.closest(".grp-actions")) return;
      const g = groupAt(api, target);
      if (!g || g.api.location.type !== "grid") return;
      if (useLayout.getState().collapsed[g.id]) expand(api, g);
      else if (g.api.isMaximized()) g.api.exitMaximized();
      else g.api.maximize();
    };
    // En un rail, pulsar una pestaña la abre: el rail funciona como barra de acceso.
    const click = (e: MouseEvent) => {
      const api = apiRef.current;
      const target = e.target as HTMLElement;
      if (!api || !target.closest(".dv-tab")) return;
      const g = groupAt(api, target);
      if (g && useLayout.getState().collapsed[g.id]) expand(api, g);
    };
    el.addEventListener("dblclick", dbl);
    el.addEventListener("click", click);
    const ro = new ResizeObserver(([entry]) => {
      const api = apiRef.current;
      if (api && !switching.current) adaptToWidth(api, entry.contentRect.width);
    });
    ro.observe(el);
    return () => {
      el.removeEventListener("dblclick", dbl);
      el.removeEventListener("click", click);
      ro.disconnect();
    };
  }, []);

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
      if (e.ctrlKey && e.shiftKey && !e.altKey) {
        const api = apiRef.current;
        if (e.key === "Enter" && api?.activeGroup?.api.location.type === "grid") {
          e.preventDefault();
          const g = api.activeGroup;
          if (g.api.isMaximized()) g.api.exitMaximized();
          else {
            if (useLayout.getState().collapsed[g.id]) expand(api, g);
            g.api.maximize();
          }
        } else if (e.code === "Digit0") {
          e.preventDefault();
          resetLayout();
        }
        return;
      }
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
        <img className="appicon" src={mark} alt="Rascal" draggable={false} />
        <ProjectSwitcher />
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
        <button className="tb-btn icon" title="Ajustes: avisos, shell y servicios del proyecto" aria-label="Ajustes" onClick={() => openPanel("settings")}>
          <Settings size={14} />
        </button>
        <SpacesMenu
          onPreset={spaces.preset}
          onApply={spaces.apply}
          onSave={spaces.save}
          onDelete={spaces.remove}
          onReset={resetLayout}
          panels={spaces.panels}
          onPanel={(id) => openPanel(id)}
        />
        <span className="status">vibrancy: {vibrancy}</span>
      </header>
      <div className="dock" ref={dockRef}>
        <DockviewReact
          components={components}
          onReady={onReady}
          theme={theme}
          rightHeaderActionsComponent={GroupActions}
          floatingGroupBounds="boundedWithinViewport"
        />
      </div>
    </div>
  );
}
