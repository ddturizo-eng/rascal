/** Buscador de la barra de Referencias cuando lo escrito no es una dirección. */
export const SEARCH = "https://www.google.com/search?q=";

/**
 * Lo escrito en la barra → dirección. Con esquema, tal cual; `localhost`, una IP o algo con
 * punto y sin espacios, como dirección (http para lo local, https para lo demás); el resto es
 * una búsqueda.
 */
export function normalizeUrl(raw: string): string {
  const t = raw.trim();
  if (!t) return "";
  if (/^https?:\/\//i.test(t)) return t;
  if (/^(localhost|127\.\d+\.\d+\.\d+|\[::1\])(:\d+)?([/?#]|$)/i.test(t)) return `http://${t}`;
  if (!/\s/.test(t) && /^[^/?#]+\.[a-z]{2,}(:\d+)?([/?#]|$)/i.test(t)) return `https://${t}`;
  return SEARCH + encodeURIComponent(t);
}
