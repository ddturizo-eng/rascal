/**
 * Layout del dock: persistencia validada, colapso a rail, restricciones de tamaño y espacios.
 *
 * El árbol de splits y pestañas es el de dockview (`toJSON`/`fromJSON`). Encima va lo que
 * dockview no guarda: qué grupos están colapsados y a qué tamaño vuelven. El estado de cada
 * panel (procesos de terminal, sesión del agente, formularios) vive fuera, en sus stores, así
 * que mover, colapsar o cambiar de espacio no lo pierde.
 */
import type { DockviewApi, DockviewGroupPanel, SerializedDockview } from "dockview-react";
import { create } from "zustand";

export type Activity = "build" | "review" | "design";

/** Grupo colapsado: `x` queda como rail vertical (cabecera a la izquierda), `y` como franja. */
export interface Collapsed {
  axis: "x" | "y";
  /** Tamaño al que vuelve al expandir. */
  size: number;
  /** Colapsado por falta de ancho: se expande solo cuando vuelve a caber. */
  auto?: boolean;
}

export interface SavedLayout {
  v: 2;
  dock: SerializedDockview;
  collapsed: Record<string, Collapsed>;
}

export interface Space {
  name: string;
  layout: SavedLayout;
}

/** Componente antiguo → el que lo sustituye. */
export const LEGACY: Record<string, string> = { detail: "tasks", diff: "session", checks: "tasks" };
export const componentOf = (c: string) => LEGACY[c] ?? c;

/** Mínimos por componente: por debajo, cabeceras y filas se recortan hasta no leerse. */
// nav: la pestaña «Proyecto» y las tres acciones del grupo necesitan ~176 px; a 180 dockview
// mandaba la pestaña al desplegable («Proye ⌄ 1», AUDITORIA-UI-01 P2-I).
const MIN_WIDTH: Record<string, number> = { nav: 204, session: 420, review: 560, refs: 360, preview: 420, tasks: 260, settings: 320, terminal: 240, services: 320 };
const MIN_HEIGHT: Record<string, number> = { session: 220, review: 260, terminal: 110, services: 140, tasks: 160, settings: 200, nav: 160 };
const BASE_MIN = 120;

/** Por debajo de este ancho los laterales se colapsan solos; por encima de `WIDE`, vuelven. */
export const NARROW = 900;
const WIDE = 980;

const key = (a: Activity) => `rascal.layout.v2.${a}`;
const legacyKey = (a: Activity) => `rascal.layout.v1.${a}`;
const spacesKey = (a: Activity) => `rascal.spaces.v1.${a}`;

/** Estado visible por la UI (acciones de cabecera, menú de espacios). */
export const useLayout = create<{ collapsed: Record<string, Collapsed>; maximized: boolean; spaces: Space[] }>(() => ({
  collapsed: {},
  maximized: false,
  spaces: [],
}));

const setCollapsed = (f: (c: Record<string, Collapsed>) => Record<string, Collapsed>) =>
  useLayout.setState((s) => ({ collapsed: f(s.collapsed) }));

// ---------------------------------------------------------------------------------------------
// Persistencia

function isDock(x: unknown): x is SerializedDockview {
  if (!x || typeof x !== "object") return false;
  const d = x as Record<string, unknown>;
  const grid = d.grid as Record<string, unknown> | undefined;
  return !!grid && typeof grid === "object" && !!grid.root && typeof grid.root === "object" && !!d.panels && typeof d.panels === "object";
}

function isCollapsedMap(x: unknown): x is Record<string, Collapsed> {
  if (!x || typeof x !== "object") return false;
  return Object.values(x).every((c) => c && (c.axis === "x" || c.axis === "y") && Number.isFinite(c.size) && c.size > 0);
}

/** Acepta el formato v2 y el v1 (dockview a secas). Cualquier otra cosa: `null`. */
export function parseLayout(raw: unknown): SavedLayout | null {
  if (isDock(raw)) return { v: 2, dock: raw, collapsed: {} };
  if (!raw || typeof raw !== "object") return null;
  const l = raw as Partial<SavedLayout>;
  if (l.v !== 2 || !isDock(l.dock)) return null;
  return { v: 2, dock: l.dock, collapsed: isCollapsedMap(l.collapsed) ? l.collapsed : {} };
}

/** Layout guardado de la actividad. Uno ilegible se aparta a `<clave>.corrupt` y se ignora. */
export function readLayout(a: Activity): SavedLayout | null {
  for (const k of [key(a), legacyKey(a)]) {
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(k);
      if (raw == null) continue;
      const parsed = parseLayout(JSON.parse(raw));
      if (parsed) return parsed;
      throw new Error("formato desconocido");
    } catch (e) {
      console.warn(`layout guardado ilegible (${k}): se usa el de por defecto`, e);
      try {
        if (raw != null) localStorage.setItem(`${k}.corrupt`, raw);
        localStorage.removeItem(k);
      } catch {
        /* sin almacenamiento */
      }
    }
  }
  return null;
}

export function snapshot(api: DockviewApi): SavedLayout {
  const live = new Set(api.groups.map((g) => g.id));
  const collapsed = Object.fromEntries(Object.entries(useLayout.getState().collapsed).filter(([id]) => live.has(id)));
  return { v: 2, dock: api.toJSON(), collapsed };
}

export function writeLayout(a: Activity, layout: SavedLayout) {
  try {
    localStorage.setItem(key(a), JSON.stringify(layout));
  } catch {
    /* almacenamiento no disponible: el layout no se recuerda */
  }
}

export function forgetLayout(a: Activity) {
  try {
    localStorage.removeItem(key(a));
    localStorage.removeItem(legacyKey(a));
  } catch {
    /* ignorar */
  }
}

/** Ids de terminal de todos los layouts y espacios guardados, para no cerrar sesiones ajenas. */
export function savedTerminalIds(activities: Activity[]): Set<string> {
  const ids = new Set<string>();
  const collect = (dock: SerializedDockview) => {
    for (const [id, p] of Object.entries(dock.panels ?? {})) if ((p as { contentComponent?: string }).contentComponent === "terminal") ids.add(id);
  };
  for (const a of activities) {
    const l = readLayout(a);
    if (l) collect(l.dock);
    for (const s of readSpaces(a)) collect(s.layout.dock);
  }
  return ids;
}

/**
 * Aplica un layout guardado. Devuelve `false` si dockview lo rechaza o queda vacío (el llamante
 * pone el de por defecto). Los grupos colapsados se rehacen tras el primer fotograma, con medidas.
 */
export function applyLayout(api: DockviewApi, layout: SavedLayout): boolean {
  try {
    api.fromJSON(layout.dock);
  } catch (e) {
    console.warn("dockview rechazó el layout guardado: se usa el de por defecto", e);
    api.clear();
    return false;
  }
  if (!api.panels.length) return false;
  useLayout.setState({ collapsed: {}, maximized: api.hasMaximizedGroup() });
  applyConstraints(api);
  const pending = Object.entries(layout.collapsed);
  if (pending.length)
    requestAnimationFrame(() => {
      for (const [id, c] of pending) {
        const g = api.getGroup(id) as DockviewGroupPanel | undefined;
        if (g) collapse(api, g, c.axis, { size: c.size, auto: c.auto });
      }
    });
  return true;
}

// ---------------------------------------------------------------------------------------------
// Restricciones

function groupMins(g: DockviewGroupPanel) {
  let w = BASE_MIN;
  let h = BASE_MIN;
  for (const p of g.panels) {
    const c = componentOf(p.api.component);
    w = Math.max(w, MIN_WIDTH[c] ?? 0);
    h = Math.max(h, MIN_HEIGHT[c] ?? 0);
  }
  return { w, h };
}

/** Mínimos de cada grupo según sus paneles, para que ninguno quede en 0 px. */
export function applyConstraints(api: DockviewApi, only?: DockviewGroupPanel) {
  const { collapsed } = useLayout.getState();
  for (const g of only ? [only] : api.groups) {
    if (g.api.location.type !== "grid" || collapsed[g.id]) continue;
    const { w, h } = groupMins(g);
    g.api.setConstraints({ minimumWidth: w, minimumHeight: h, maximumWidth: Number.POSITIVE_INFINITY, maximumHeight: Number.POSITIVE_INFINITY });
  }
}

// ---------------------------------------------------------------------------------------------
// Colapso

const content = (g: DockviewGroupPanel) => g.element.querySelector<HTMLElement>(":scope .dv-content-container");

/** Eje natural para colapsar: más alto que ancho, rail lateral; si no, franja. */
export function naturalAxis(g: DockviewGroupPanel): "x" | "y" {
  return g.api.height > g.api.width ? "x" : "y";
}

/** Colapsa el grupo a su cabecera. Su contenido sigue montado (terminales y sesiones vivas). */
export function collapse(api: DockviewApi, g: DockviewGroupPanel, axis = naturalAxis(g), restore?: { size?: number; auto?: boolean }) {
  if (g.api.location.type !== "grid" || useLayout.getState().collapsed[g.id]) return;
  if (api.hasMaximizedGroup()) api.exitMaximizedGroup();
  // No se colapsa el último grupo expandido: el dock quedaría sin contenido.
  const open = api.groups.filter((o) => o.api.location.type === "grid" && !useLayout.getState().collapsed[o.id]);
  if (open.length <= 1) return;
  const size = restore?.size ?? (axis === "x" ? g.api.width : g.api.height);
  // El rail lleva la cabecera hacia el borde más cercano del dock.
  if (axis === "x") g.api.setHeaderPosition(g.element.getBoundingClientRect().left > api.width / 2 ? "right" : "left");
  const finish = () => {
    const body = content(g);
    const chrome =
      axis === "x" ? Math.max(28, g.element.offsetWidth - (body?.offsetWidth ?? 0)) : Math.max(28, g.element.offsetHeight - (body?.offsetHeight ?? 0));
    g.element.classList.add("rascal-collapsed", `rascal-collapsed-${axis}`);
    g.api.setConstraints(axis === "x" ? { minimumWidth: chrome, maximumWidth: chrome } : { minimumHeight: chrome, maximumHeight: chrome });
    g.api.setSize(axis === "x" ? { width: chrome } : { height: chrome });
  };
  // Con la cabecera girada hay que medir en el fotograma siguiente.
  if (axis === "x") requestAnimationFrame(finish);
  else finish();
  setCollapsed((c) => ({ ...c, [g.id]: { axis, size: Math.max(size, 160), auto: restore?.auto } }));
}

export function expand(api: DockviewApi, g: DockviewGroupPanel) {
  const c = useLayout.getState().collapsed[g.id];
  if (!c) return;
  setCollapsed((all) => {
    const { [g.id]: _, ...rest } = all;
    return rest;
  });
  g.element.classList.remove("rascal-collapsed", "rascal-collapsed-x", "rascal-collapsed-y");
  if (c.axis === "x") g.api.setHeaderPosition("top");
  applyConstraints(api, g);
  g.api.setSize(c.axis === "x" ? { width: c.size } : { height: c.size });
}

export function toggleCollapse(api: DockviewApi, g: DockviewGroupPanel) {
  if (useLayout.getState().collapsed[g.id]) expand(api, g);
  else collapse(api, g);
}

export function expandAll(api: DockviewApi) {
  for (const id of Object.keys(useLayout.getState().collapsed)) {
    const g = api.getGroup(id) as DockviewGroupPanel | undefined;
    if (g) expand(api, g);
  }
}

export function forgetGroup(id: string) {
  if (!useLayout.getState().collapsed[id]) return;
  setCollapsed((all) => {
    const { [id]: _, ...rest } = all;
    return rest;
  });
}

/** Grupo de dockview que contiene el elemento, si lo hay. */
export function groupAt(api: DockviewApi, el: Element | null): DockviewGroupPanel | undefined {
  if (!el) return undefined;
  return api.groups.find((g) => g.element.contains(el));
}

/**
 * Doble clic en un divisor: si un vecino está colapsado lo expande; si no, colapsa el menor.
 * Los vecinos se buscan a ambos lados del divisor, en el punto del clic.
 */
export function onSashDoubleClick(api: DockviewApi, sash: HTMLElement, e: MouseEvent) {
  const container = sash.closest(".dv-split-view-container");
  // En un split horizontal los paneles van uno junto a otro: el divisor es vertical.
  const sideBySide = container?.classList.contains("dv-horizontal");
  const d = 10;
  const a = groupAt(api, document.elementFromPoint(sideBySide ? e.clientX - d : e.clientX, sideBySide ? e.clientY : e.clientY - d));
  const b = groupAt(api, document.elementFromPoint(sideBySide ? e.clientX + d : e.clientX, sideBySide ? e.clientY : e.clientY + d));
  if (!a || !b || a === b) return;
  const { collapsed } = useLayout.getState();
  if (collapsed[a.id]) return expand(api, a);
  if (collapsed[b.id]) return expand(api, b);
  const axis = sideBySide ? "x" : "y";
  const size = (g: DockviewGroupPanel) => (sideBySide ? g.api.width : g.api.height);
  collapse(api, size(a) <= size(b) ? a : b, axis);
}

/** Con poco ancho colapsa los rails laterales; al recuperarlo, expande los que colapsó él. */
export function adaptToWidth(api: DockviewApi, width: number) {
  const { collapsed } = useLayout.getState();
  if (width < NARROW) {
    const keep = api.activeGroup;
    for (const g of api.groups) {
      if (g === keep || collapsed[g.id] || g.api.location.type !== "grid") continue;
      if (g.panels.some((p) => ["session", "review"].includes(componentOf(p.api.component)))) continue;
      if (naturalAxis(g) === "x") collapse(api, g, "x", { auto: true });
    }
  } else if (width > WIDE) {
    for (const [id, c] of Object.entries(collapsed)) {
      const g = api.getGroup(id) as DockviewGroupPanel | undefined;
      if (c.auto && g) expand(api, g);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Espacios

export function readSpaces(a: Activity): Space[] {
  try {
    const raw = JSON.parse(localStorage.getItem(spacesKey(a)) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((s) => {
      const layout = parseLayout(s?.layout);
      return typeof s?.name === "string" && layout ? [{ name: s.name, layout }] : [];
    });
  } catch {
    return [];
  }
}

export function writeSpaces(a: Activity, spaces: Space[]) {
  useLayout.setState({ spaces });
  try {
    localStorage.setItem(spacesKey(a), JSON.stringify(spaces));
  } catch {
    /* sin almacenamiento */
  }
}

/** Espacios incorporados: cambian tamaños y colapsos sin abrir ni cerrar paneles. */
export const PRESETS = [
  { id: "work", label: "Trabajo", hint: "Todo expandido" },
  { id: "inspect", label: "Inspección", hint: "Terminales y servicios a media altura" },
  { id: "focus", label: "Enfoque", hint: "Solo la sesión; el resto queda en rails" },
] as const;
export type PresetId = (typeof PRESETS)[number]["id"];

export function applyPreset(api: DockviewApi, id: PresetId) {
  if (api.hasMaximizedGroup()) api.exitMaximizedGroup();
  expandAll(api);
  const is = (g: DockviewGroupPanel, c: string) => g.panels.some((p) => componentOf(p.api.component) === c);
  const grid = api.groups.filter((g) => g.api.location.type === "grid");
  if (id === "inspect") {
    const tray = grid.find((g) => is(g, "terminal") || is(g, "services"));
    tray?.api.setSize({ height: Math.round(api.height * 0.5) });
  } else if (id === "focus") {
    const main = grid.find((g) => is(g, "session")) ?? api.activeGroup;
    // Primero las franjas y luego los rails: cada colapso mide el grupo con el layout ya movido.
    const others = grid.filter((g) => g !== main).sort((a, b) => Number(naturalAxis(a) === "x") - Number(naturalAxis(b) === "x"));
    for (const g of others) collapse(api, g);
  }
}
