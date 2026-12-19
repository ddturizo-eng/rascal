/**
 * Catálogo de modelos y niveles de esfuerzo de Claude: lógica pura, sin React ni Tauri, para
 * probarla con `node --test` (ver `models.test.ts`).
 *
 * Contrato con el backend (`claude_catalog`, `SessionView.models`): cada modelo trae `value`
 * (lo que se pasa a `--model`), `label`, `description`, `resolved` (id exacto, puede ir vacío),
 * `overflow` (versión secundaria) y `effortLevels` (vacío: no admite esfuerzo).
 */

export interface ModelChoice {
  value: string;
  label: string;
  description: string;
  resolved?: string;
  overflow?: boolean;
  effortLevels?: string[];
}

/** De dónde sale la lista que se muestra. */
export type CatalogSource = "session" | "catalog" | "fallback";

export interface ModelEntry extends ModelChoice {
  /** Alias que sigue a la última versión (`opus`) o versión fija (`claude-opus-4-8`). */
  kind: "alias" | "pinned";
  /** Comprobado contra la cuenta (sesión o catálogo) o solo supuesto (alias de reserva). */
  verified: boolean;
  /** Elegido antes pero ausente de la lista de la cuenta. */
  unavailable?: boolean;
}

export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;

export const EFFORT_INFO: Record<string, { label: string; detail: string }> = {
  default: { label: "Por defecto", detail: "El de tu configuración de Claude Code" },
  low: { label: "Bajo", detail: "Rápido, razona poco: cambios pequeños y preguntas" },
  medium: { label: "Medio", detail: "Equilibrio para el trabajo diario" },
  high: { label: "Alto", detail: "Piensa más antes de actuar" },
  xhigh: { label: "Muy alto", detail: "Para problemas difíciles; más lento" },
  max: { label: "Máximo", detail: "Todo el razonamiento posible; el más lento y el que más uso gasta" },
};

/** Alias que la CLI acepta siempre. Solo se ofrecen si aún no hay lista de la cuenta. */
export const FALLBACK_MODELS: ModelChoice[] = [
  { value: "default", label: "Por defecto", description: "El modelo recomendado de tu cuenta", effortLevels: [...EFFORT_LEVELS] },
  { value: "opus", label: "Opus", description: "El más capaz para trabajo complejo", effortLevels: [...EFFORT_LEVELS] },
  { value: "sonnet", label: "Sonnet", description: "Equilibrio entre capacidad y velocidad", effortLevels: [...EFFORT_LEVELS] },
  { value: "haiku", label: "Haiku", description: "El más rápido", effortLevels: [...EFFORT_LEVELS] },
];

export const isPinned = (value: string) => value.startsWith("claude-");

/**
 * Lista para el selector: la de la sesión abierta, si no la del catálogo, si no los alias de
 * reserva. El modelo elegido se añade marcado como no disponible si la cuenta no lo ofrece.
 */
export function modelEntries(session: ModelChoice[] | undefined, catalog: ModelChoice[] | undefined, selected: string): { source: CatalogSource; entries: ModelEntry[] } {
  const source: CatalogSource = session?.length ? "session" : catalog?.length ? "catalog" : "fallback";
  const list = source === "session" ? session! : source === "catalog" ? catalog! : FALLBACK_MODELS;
  const verified = source !== "fallback";
  const entries: ModelEntry[] = list.map((m) => ({ ...m, kind: isPinned(m.value) ? "pinned" : "alias", verified }));
  if (!entries.some((m) => m.value === selected)) {
    entries.push({ value: selected, label: selected, description: "", kind: isPinned(selected) ? "pinned" : "alias", verified: false, unavailable: verified });
  }
  return { source, entries };
}

/** Niveles que admite un modelo. `undefined` en `effortLevels`: no se sabe, se suponen todos. */
export function effortLevelsOf(model: ModelChoice | undefined): string[] {
  if (!model || model.effortLevels === undefined) return [...EFFORT_LEVELS];
  return model.effortLevels;
}

/** El esfuerzo elegido sigue valiendo con el modelo; `default` siempre vale. */
export function effortAllowed(model: ModelChoice | undefined, effort: string): boolean {
  return effort === "default" || effortLevelsOf(model).includes(effort);
}

/**
 * Comprobación antes de enviar: `null` si se puede, o el motivo. Solo bloquea cuando la lista
 * es de la cuenta (sesión o catálogo): con los alias de reserva no hay con qué comparar.
 */
export function validateSelection(entries: ModelEntry[], source: CatalogSource, model: string, effort: string): string | null {
  if (source === "fallback") return null;
  const m = entries.find((e) => e.value === model);
  if (!m || m.unavailable) return `Tu cuenta no ofrece el modelo «${model}». Elige otro en el selector de modelo o refresca el catálogo.`;
  if (!effortAllowed(m, effort)) return `${m.label || m.value} no admite el esfuerzo «${EFFORT_INFO[effort]?.label ?? effort}». Elige otro nivel.`;
  return null;
}

/** Catálogo guardado entre arranques: válido si es de las últimas 24 h y tiene modelos. */
export const CATALOG_TTL_MS = 24 * 3600 * 1000;

export interface CachedCatalog {
  v: 1;
  models: ModelChoice[];
  version: string | null;
  at: number;
}

export function parseCachedCatalog(raw: string | null, now: number): CachedCatalog | null {
  if (!raw) return null;
  try {
    const c = JSON.parse(raw) as CachedCatalog;
    if (c?.v !== 1 || !Array.isArray(c.models) || !c.models.length || typeof c.at !== "number" || now - c.at > CATALOG_TTL_MS) return null;
    if (!c.models.every((m) => typeof m?.value === "string" && m.value)) return null;
    return c;
  } catch {
    return null;
  }
}
