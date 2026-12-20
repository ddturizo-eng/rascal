/**
 * Historial de peticiones del compositor, como el de una terminal: ↑ recupera la anterior y ↓
 * vuelve hacia la más reciente y, al final, a lo que estabas escribiendo. Lógica pura (ver
 * `promptHistory.test.ts`); el guardado por proyecto está en `loadHistory`/`saveHistory`.
 */

/** Cuántas peticiones se recuerdan por proyecto. */
export const HISTORY_MAX = 100;
const KEY = "rascal.prompt.history.v1";

/** Añade `text` como la más reciente (sin repetir la última, sin vacíos). Lista: la más reciente primero. */
export function pushHistory(list: string[], text: string, max = HISTORY_MAX): string[] {
  const t = text.trim();
  if (!t) return list;
  return [t, ...list.filter((x) => x !== t)].slice(0, max);
}

/** Posición en el historial: -1 es el borrador propio, guardado en `stash`. */
export interface HistoryNav {
  index: number;
  stash: string;
}

export const NAV_START: HistoryNav = { index: -1, stash: "" };

/**
 * Un paso con ↑ (`up`) o ↓. Devuelve la nueva posición y el texto que va en la caja, o `null`
 * si no hay a dónde moverse (no se toca la tecla: el cursor se mueve como siempre).
 */
export function stepHistory(list: string[], nav: HistoryNav, draft: string, dir: "up" | "down"): { nav: HistoryNav; text: string } | null {
  // Al salir del borrador propio se guarda lo escrito para volver a él con ↓.
  const stash = nav.index === -1 ? draft : nav.stash;
  const index = dir === "up" ? nav.index + 1 : nav.index - 1;
  if (index < -1 || index >= list.length) return null;
  return { nav: { index, stash }, text: index === -1 ? stash : list[index] };
}

/**
 * Si la flecha debe navegar el historial en vez de mover el cursor: ↑ con el cursor en la
 * primera línea, ↓ en la última, sin selección.
 */
export function arrowNavigates(value: string, start: number, end: number, dir: "up" | "down"): boolean {
  if (start !== end) return false;
  return dir === "up" ? !value.slice(0, start).includes("\n") : !value.slice(end).includes("\n");
}

export function loadHistory(project: string): string[] {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, unknown>;
    const list = all[project];
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function saveHistory(project: string, list: string[]) {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, unknown>;
    all[project] = list;
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* sin almacenamiento */
  }
}
