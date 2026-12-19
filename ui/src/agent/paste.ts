// Pegado largo en el compositor: pasa a adjunto en lugar de inflar la caja (AUDITORIA-UI-01 P1-B).
// Lógica pura, probada con `pnpm test:ui`.

/** A partir de aquí un pegado se adjunta: más líneas o más caracteres que esto. */
export const PASTE_MAX_LINES = 15;
export const PASTE_MAX_CHARS = 1500;

/** Saltos de línea de Windows a `\n` y sin líneas vacías al final. */
export function normalizePaste(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
}

export function lineCount(text: string): number {
  return text ? text.split("\n").length : 0;
}

/** ¿Este pegado va como adjunto? */
export function isLongPaste(raw: string): boolean {
  const text = normalizePaste(raw);
  return lineCount(text) > PASTE_MAX_LINES || text.length > PASTE_MAX_CHARS;
}

/**
 * Bloque que se envía con la petición: el texto tal cual, en un bloque de código cercado con
 * una valla más larga que cualquier racha de comillas invertidas del propio texto, así no se
 * pierde formato (sangría, Markdown, logs) ni se rompe el bloque.
 */
export function pastedBlock(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  const n = lineCount(text);
  return `Texto pegado (${n} ${n === 1 ? "línea" : "líneas"}):\n${fence}\n${text}\n${fence}`;
}

/** Primeras líneas para la vista previa del adjunto. */
export function previewLines(text: string, max = 12): { head: string; rest: number } {
  const lines = text.split("\n");
  return { head: lines.slice(0, max).join("\n"), rest: Math.max(0, lines.length - max) };
}
