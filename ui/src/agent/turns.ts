/**
 * Cómo se lee la conversación, a la manera de Claude: cada racha de acciones es una línea gris en
 * lenguaje normal («Leyó 2 archivos, editó flow.mjs, ejecutó un comando»), la acción en curso dice
 * lo que hace, cada turno con cambios termina con su tarjeta y una pregunta final de sí o no (o de
 * elegir) ofrece botones. Todo puro: se prueba en `turns.test.ts`.
 */
import type { Item } from "./store";

export const isToolItem = (i: Item) => i.kind === "command" || i.kind === "tool" || i.kind === "fileChange";
export const isTodo = (i: Item) => i.tool === "TodoWrite";
export const itemFailed = (i: Item) => ["failed", "declined", "unconfirmed"].includes(i.status) || (i.exitCode != null && i.exitCode !== 0);

/** Nombre del archivo sin carpetas. */
export const baseName = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() ?? p;

type Verb = "read" | "create" | "edit" | "run" | "search" | "web" | "tasks" | "other";

function verbOf(i: Item): Verb {
  const t = i.tool ?? "";
  if (t === "Read") return "read";
  if (t === "Write") return "create";
  if (i.kind === "fileChange" || t === "Edit" || t === "MultiEdit" || t === "NotebookEdit") return "edit";
  if (i.kind === "command") return "run";
  if (t === "Grep" || t === "Glob" || t === "LS") return "search";
  if (t === "WebFetch" || t === "WebSearch") return "web";
  if (t.startsWith("mcp__rascal__")) return "tasks";
  return "other";
}

const fileOf = (i: Item) => i.path ?? (i.kind === "fileChange" ? i.text.split("\n")[0] : "");

/** Nombre legible de una herramienta cualquiera: `mcp__figma__get_screenshot` → «figma». */
function toolName(i: Item): string {
  const t = i.tool ?? i.command?.split(" ")[0] ?? "una herramienta";
  const mcp = /^mcp__([^_]+(?:_[^_]+)*?)__/.exec(t);
  return mcp ? mcp[1].replace(/[-_]/g, " ") : t;
}

const count = (n: number, one: string, many: string) => (n === 1 ? one : `${n} ${many}`);

/** Frase en pasado de una racha de acciones. */
export function describeTools(items: Item[]): string {
  const tools = items.filter((i) => !isTodo(i));
  const order: Verb[] = [];
  const by = new Map<Verb, Item[]>();
  for (const i of tools) {
    const v = verbOf(i);
    if (!by.has(v)) order.push(v), by.set(v, []);
    by.get(v)!.push(i);
  }
  const files = (list: Item[], one: string, many: string) => {
    const uniq = [...new Set(list.map(fileOf).filter(Boolean))];
    return uniq.length === 1 ? `${one} ${baseName(uniq[0])}` : `${many} ${count(uniq.length || list.length, "un archivo", "archivos")}`;
  };
  const parts = order.map((v) => {
    const list = by.get(v)!;
    switch (v) {
      case "read":
        return files(list, "leyó", "leyó");
      case "create":
        return files(list, "creó", "creó");
      case "edit":
        return files(list, "editó", "editó");
      case "run":
        return `ejecutó ${count(list.length, "un comando", "comandos")}`;
      case "search":
        return list.length === 1 ? "buscó en el código" : `hizo ${list.length} búsquedas`;
      case "web":
        return list.length === 1 ? "consultó la web" : `hizo ${list.length} consultas web`;
      case "tasks":
        return list.length === 1 ? "gestionó una tarea" : `gestionó tareas (${list.length})`;
      default: {
        const names = [...new Set(list.map(toolName))];
        return `usó ${names.slice(0, 2).join(" y ")}${names.length > 2 ? ` y ${names.length - 2} más` : ""}`;
      }
    }
  });
  const failed = tools.filter(itemFailed).length;
  if (failed) parts.push(`${failed} con error`);
  const text = parts.join(", ");
  return text ? text[0].toUpperCase() + text.slice(1) : "Actualizó su lista de tareas";
}

/** Lo que hace ahora una acción en curso: su descripción si la trae, o una frase en gerundio. */
export function describeRunning(i: Item): string {
  if (i.title) return i.title;
  const f = fileOf(i);
  switch (verbOf(i)) {
    case "read":
      return f ? `Leyendo ${baseName(f)}` : "Leyendo";
    case "create":
      return f ? `Creando ${baseName(f)}` : "Creando un archivo";
    case "edit":
      return f ? `Editando ${baseName(f)}` : "Editando";
    case "run":
      return `Ejecutando ${i.command?.trim().split("\n")[0].slice(0, 80) ?? "un comando"}`;
    case "search":
      return "Buscando en el código";
    case "web":
      return "Consultando la web";
    case "tasks":
      return i.command ?? "Gestionando tareas";
    default:
      return `Usando ${toolName(i)}`;
  }
}

/** Líneas añadidas y quitadas de una racha (o de un turno). */
export function lineStats(items: Item[]): { added: number; removed: number } {
  return items.reduce((s, i) => ({ added: s.added + (i.added ?? 0), removed: s.removed + (i.removed ?? 0) }), { added: 0, removed: 0 });
}

export interface FileChangeSummary {
  path: string;
  added: number;
  removed: number;
}

/** Archivos que cambió un turno (sin fallidos), en el orden en que se tocaron. */
export function turnChanges(items: Item[]): FileChangeSummary[] {
  const out = new Map<string, FileChangeSummary>();
  for (const i of items) {
    if (verbOf(i) !== "edit" && verbOf(i) !== "create") continue;
    if (itemFailed(i) || i.status === "inProgress") continue;
    const path = fileOf(i);
    if (!path) continue;
    const cur = out.get(path) ?? { path, added: 0, removed: 0 };
    cur.added += i.added ?? 0;
    cur.removed += i.removed ?? 0;
    out.set(path, cur);
  }
  return [...out.values()];
}

/**
 * Respuestas rápidas para la pregunta con la que acaba un mensaje. «¿A o B?» → A y B (también
 * «¿A, B o C?»); una pregunta de sí o no («¿Hago…?», «¿Quieres…?», «¿Empiezo…?») → Sí y No. Si
 * no acaba en pregunta, ninguna.
 */
export function quickReplies(text: string): string[] {
  const last = text.trim().split(/\n+/).pop()?.trim() ?? "";
  const m = /¿([^¿?]+)\?\s*$/.exec(last.replace(/[*_`]/g, ""));
  if (!m) return [];
  const q = m[1].trim();
  // «… lo pruebas primero o lo mergeo ya»: alternativas separadas por « o », con «, » antes.
  const alt = q.split(/\s+o\s+/);
  if (alt.length >= 2 && alt.length <= 4) {
    const head = alt.slice(0, -1).flatMap((a) => a.split(/,\s+/));
    const options = [...head, alt[alt.length - 1]].map((o) => o.trim()).filter(Boolean);
    // La primera opción suele llevar el verbo y el contexto: se queda con su final.
    const tidy = options.map((o, idx) => {
      const words = o.split(/\s+/);
      const short = idx === 0 && words.length > 6 ? words.slice(-5).join(" ") : o;
      return short[0].toUpperCase() + short.slice(1);
    });
    if (tidy.every((o) => o.length <= 60)) return tidy;
  }
  return ["Sí", "No"];
}
