/**
 * Catálogo de modelos de OpenCode: lógica pura, sin React ni Tauri, para probarla con
 * `node --test` (ver `opencode.test.ts`).
 *
 * El backend (`opencode_catalog`) devuelve la salida de `opencode models`: `proveedor/modelo`,
 * cientos de ellos. Aquí se quitan los que no sirven para programar, se marcan los gratuitos,
 * se busca y se ponen arriba los usados hace poco.
 */

/** Modelos que no escriben código: embeddings, voz, imagen, música, vídeo, clasificadores. */
const NOT_FOR_CODE =
  /(embedding|[-_/]tts|text-to-speech|lyria|imagen|-image|image-|nano-banana|flux|qwen-image|[-_]live|translate|deep-research|whisper|audio|voice|veo-|studiovoice|speaker|safety|guard|safeguard|detector|detection|calibration|riva-|magpie|ui-tars|sonar|ocr|rerank|moderation|schematron|relace-apply|relace-search|scaledown)/i;

export function isForCode(model: string): boolean {
  return !NOT_FOR_CODE.test(model);
}

/** Gratuito según su nombre (`-free`, `:free`, `openrouter/free`). */
export function isFree(model: string): boolean {
  return /(-free\b|:free\b|^openrouter\/openrouter\/free$)/i.test(model);
}

/** `deepseek/deepseek-v4-pro` → proveedor `deepseek`, nombre `deepseek-v4-pro`. */
export function splitModel(model: string): { provider: string; name: string } {
  const i = model.indexOf("/");
  return i < 0 ? { provider: "", name: model } : { provider: model.slice(0, i), name: model.slice(i + 1) };
}

/** Coincide con todas las palabras de la búsqueda, en cualquier orden. */
export function matches(model: string, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hay = model.toLowerCase();
  return words.every((w) => hay.includes(w));
}

export interface OpenCodeEntry {
  value: string;
  provider: string;
  name: string;
  free: boolean;
  /** Grupo del selector: «Recientes» o el proveedor. */
  group: string;
}

/** Cuántos se muestran de una vez: con cientos, el menú se vuelve inútil y lento. */
export const SHOW_MAX = 60;

/**
 * Lista para el selector: los recientes primero (si existen en el catálogo), luego el resto
 * por proveedor. Sin búsqueda se ocultan los que no son para código; buscando, también salen.
 * `hidden` cuenta los que no caben.
 */
export function openCodeEntries(models: string[], query: string, recent: string[]): { entries: OpenCodeEntry[]; hidden: number } {
  const q = query.trim();
  const pool = q ? models.filter((m) => matches(m, q)) : models.filter(isForCode);
  const entry = (value: string, group?: string): OpenCodeEntry => {
    const { provider, name } = splitModel(value);
    return { value, provider, name, free: isFree(value), group: group ?? (provider || "Otros") };
  };
  const inPool = new Set(pool);
  const top = recent.filter((r) => inPool.has(r)).map((r) => entry(r, "Recientes"));
  const shown = new Set(top.map((e) => e.value));
  const rest = pool.filter((m) => !shown.has(m)).map((m) => entry(m));
  const all = [...top, ...rest];
  return { entries: all.slice(0, SHOW_MAX), hidden: Math.max(0, all.length - SHOW_MAX) };
}

/** Añade `model` al principio de los recientes (sin repetir, como mucho `max`). */
export function pushRecent(recent: string[], model: string, max = 6): string[] {
  return [model, ...recent.filter((r) => r !== model)].slice(0, max);
}

/** Niveles de esfuerzo que ofrece OpenCode por ACP (además de «Por defecto»). */
export const OPENCODE_EFFORTS = ["low", "high", "max"] as const;
