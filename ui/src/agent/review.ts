/** Lógica sin interfaz del panel Revisión: cifras del diff, comentarios y la petición de cambios. */

/** Comentario de revisión sobre un archivo del intento. `line`: línea del archivo nuevo; `null`: el archivo entero. */
export interface ReviewComment {
  id: string;
  path: string;
  line: number | null;
  /** Texto de la línea comentada, para que el agente la encuentre aunque se mueva. */
  code: string;
  text: string;
}

export interface FileStats {
  add: number;
  del: number;
}

/** Ruta de una cabecera `--- a/x` o `+++ b/x` (con comillas si git la escapó). `null`: /dev/null. */
function headerPath(rest: string): string | null {
  let p = rest.replace(/\t.*$/, "").trim();
  if (p === "/dev/null") return null;
  if (p.startsWith('"') && p.endsWith('"')) {
    try {
      p = JSON.parse(p) as string;
    } catch {
      p = p.slice(1, -1);
    }
  }
  return p.replace(/^[ab]\//, "");
}

/** Líneas añadidas y quitadas por archivo, a partir del diff unificado de git. Los archivos sin
 *  seguimiento (`untracked`) llegan al final como `+++ ruta (archivo nuevo)` seguido del texto
 *  entero (`git::review`): cuentan todas sus líneas como añadidas. */
export function diffStats(diff: string, untracked: string[] = []): Record<string, FileStats> {
  const out: Record<string, FileStats> = {};
  // Bloques de archivos nuevos: van detrás del diff de git, cada uno hasta el siguiente.
  const heads = untracked
    .map((path) => ({ path, at: diff.indexOf(`+++ ${path} (archivo nuevo)\n`) }))
    .filter((h) => h.at >= 0)
    .sort((a, b) => a.at - b.at);
  heads.forEach((h, i) => {
    const start = h.at + `+++ ${h.path} (archivo nuevo)\n`.length;
    let body = diff.slice(start, i + 1 < heads.length ? heads[i + 1].at : diff.length);
    if (i + 1 < heads.length) body = body.replace(/\n\n$/, "");
    if (body.startsWith("[binario · ")) return;
    const lines = body.replace(/\r?\n$/, "").split("\n").length;
    out[h.path] = { add: body ? lines : 0, del: 0 };
  });
  if (heads.length) diff = diff.slice(0, heads[0].at);
  let oldPath: string | null = null;
  let cur: FileStats | null = null;
  let inHunk = false;
  for (const raw of diff.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.startsWith("diff --git ")) {
      cur = null;
      oldPath = null;
      inHunk = false;
    } else if (!inHunk && line.startsWith("--- ")) {
      oldPath = headerPath(line.slice(4));
    } else if (!inHunk && line.startsWith("+++ ")) {
      const path = headerPath(line.slice(4)) ?? oldPath;
      if (path) cur = out[path] ??= { add: 0, del: 0 };
    } else if (line.startsWith("@@")) {
      inHunk = !!cur;
    } else if (inHunk && cur) {
      if (line.startsWith("+")) cur.add++;
      else if (line.startsWith("-")) cur.del++;
    }
  }
  return out;
}

/** «12:abc» o «archivo»: dónde va el comentario, para mostrarlo. */
export function where(c: Pick<ReviewComment, "path" | "line">): string {
  return c.line == null ? `${c.path} (archivo)` : `${c.path}:${c.line}`;
}

/** Orden estable: por archivo y, dentro, el comentario del archivo primero y luego por línea. */
export function sortComments(list: ReviewComment[]): ReviewComment[] {
  return [...list].sort((a, b) => a.path.localeCompare(b.path) || (a.line ?? 0) - (b.line ?? 0));
}

/** La petición que recibe el agente al pulsar «Pedir cambios». */
export function changeRequest(comments: ReviewComment[], general: string): string {
  const parts = ["Revisé los cambios del intento y pido estos ajustes:"];
  const list = sortComments(comments).filter((c) => c.text.trim());
  if (list.length) {
    parts.push(
      list
        .map((c, i) => {
          const head = `${i + 1}. \`${where(c)}\`: ${c.text.trim().replace(/\n+/g, " ")}`;
          return c.line != null && c.code.trim() ? `${head}\n   Línea: \`${c.code.trim().replace(/`/g, "'")}\`` : head;
        })
        .join("\n"),
    );
  }
  if (general.trim()) parts.push(list.length ? `Además: ${general.trim()}` : general.trim());
  parts.push("Cuando termines, resume qué cambiaste en cada punto.");
  return parts.join("\n\n");
}

// ---------------------------------------------------------------------------------------------
// Persistencia local: los comentarios y lo visto sobreviven a recargar la ventana.

const commentsKey = (project: string, attempt: number) => `rascal.review.comments.${project}.${attempt}`;
const seenKey = (project: string, attempt: number) => `rascal.review.seen.${project}.${attempt}`;

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown) {
  try {
    if (value == null || (Array.isArray(value) && !value.length)) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* sin localStorage: solo en memoria */
  }
}

export const loadComments = (project: string, attempt: number) => read<ReviewComment[]>(commentsKey(project, attempt), []);
export const saveComments = (project: string, attempt: number, list: ReviewComment[]) => write(commentsKey(project, attempt), list);

/** Archivo → contenido visto (sha256, o «borrado»). Si el archivo cambia después, deja de contar como visto. */
export const loadSeen = (project: string, attempt: number) => read<Record<string, string>>(seenKey(project, attempt), {});
export const saveSeen = (project: string, attempt: number, seen: Record<string, string>) =>
  write(seenKey(project, attempt), Object.keys(seen).length ? seen : null);

/** Lo que identifica el contenido revisado de un archivo. */
export const contentId = (f: { sha256: string | null; kind: string }) => f.sha256 ?? `sin-contenido:${f.kind}`;
