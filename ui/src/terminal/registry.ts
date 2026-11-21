import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { SerializeAddon } from "@xterm/addon-serialize";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { defaultProject } from "../projects";

/**
 * Las sesiones de terminal viven fuera de React. Un panel que se oculta,
 * se mueve o cambia de actividad reutiliza la misma sesión y su scrollback.
 *
 * El shell vive en Rust con el id del panel como clave. Si la ventana se recarga,
 * el panel se reconecta al mismo shell y recibe su salida reciente. Para la próxima
 * ejecución, xterm serializa lo que muestra y Rust lo escribe en disco al cerrar la app.
 * La sesión solo termina cuando el usuario cierra el panel.
 */
export interface TermSession {
  term: Terminal;
  fit: FitAddon;
  serialize: SerializeAddon;
  saveTimer: ReturnType<typeof setTimeout> | null;
  ptyId: number | null;
  exited: boolean;
  /** Mientras se repite la salida guardada, las respuestas de xterm no van al shell. */
  replaying: boolean;
}

/** Parámetros del panel de terminal (se guardan con el layout). */
export interface TermParams {
  cwd?: string;
  shell?: string;
}

interface Opened {
  id: number;
  reattached: boolean;
  restored: boolean;
}

const sessions = new Map<string, TermSession>();

/** Al cargar la página, las conexiones de una carga anterior se sueltan antes de reconectar. */
const detached: Promise<unknown> = isTauri() ? invoke("pty_detach_all").catch(() => {}) : Promise.resolve();

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function createTerminal(): Terminal {
  return new Terminal({
    allowTransparency: true,
    cursorBlink: true,
    cursorStyle: "bar",
    fontFamily: '"JetBrains Mono", "Cascadia Code", Consolas, monospace',
    fontSize: 12.5,
    lineHeight: 1.35,
    scrollback: 10000,
    theme: {
      background: "#00000000",
      foreground: cssVar("--s-text-primary") || "#ebebee",
      cursor: cssVar("--s-accent") || "#ece6da",
      cursorAccent: "#0c0c0b",
      selectionBackground: "rgba(236, 230, 218, 0.22)",
      black: "#2b2b30",
      red: "#ff6f66",
      green: "#52cf8e",
      yellow: "#f7bd55",
      blue: "#6aa4ff",
      magenta: "#c49bff",
      cyan: "#45c9c1",
      white: "#d5d5da",
      brightBlack: "#6c6c74",
      brightRed: "#ff8f87",
      brightGreen: "#7adca8",
      brightYellow: "#ffd27f",
      brightBlue: "#92bcff",
      brightMagenta: "#d6b8ff",
      brightCyan: "#73dcd5",
      brightWhite: "#ffffff",
    },
  });
}

function markExited(s: TermSession, code: number | null) {
  s.exited = true;
  s.term.writeln(`\r\n\x1b[2m[proceso terminado${code === null ? "" : ` · código ${code}`}]\x1b[0m`);
}

/** Líneas de scrollback que se guardan para la próxima ejecución. */
const SAVED_LINES = 5000;
/** Espera tras la última salida antes de serializar. */
const SAVE_DELAY_MS = 1500;

function scheduleSave(s: TermSession, key: string) {
  if (s.saveTimer) clearTimeout(s.saveTimer);
  s.saveTimer = setTimeout(() => {
    s.saveTimer = null;
    const data = s.serialize.serialize({ scrollback: SAVED_LINES, excludeAltBuffer: true, excludeModes: true });
    void invoke("pty_scrollback_set", { key, data }).catch(() => {});
  }, SAVE_DELAY_MS);
}

type Pending = { data: Uint8Array } | { exit: number | null };

async function connect(s: TermSession, key: string, params: TermParams) {
  if (!isTauri()) {
    s.term.writeln("\x1b[2mLa terminal real solo funciona dentro de la app de escritorio (Tauri).\x1b[0m");
    s.exited = true;
    return;
  }
  try {
    await detached;
    let { cwd, shell } = params;
    if (!cwd) {
      const project = await defaultProject();
      cwd = project?.root;
      shell ??= project?.shell ?? undefined;
    }
    const opened = await invoke<Opened>("pty_open", {
      key,
      cols: s.term.cols,
      rows: s.term.rows,
      cwd: cwd ?? null,
      shell: shell ?? null,
    });
    s.ptyId = opened.id;

    // La salida en vivo puede llegar antes que la respuesta de pty_attach:
    // se guarda en cola y se escribe después del búfer.
    let ready = false;
    const queue: Pending[] = [];
    const write = (data: Uint8Array) => {
      s.term.write(data);
      scheduleSave(s, key);
    };
    const apply = (p: Pending) => ("data" in p ? write(p.data) : markExited(s, p.exit));
    const onData = new Channel<ArrayBuffer | number[]>();
    onData.onmessage = (chunk) => {
      const data = chunk instanceof ArrayBuffer ? new Uint8Array(chunk) : Uint8Array.from(chunk);
      if (ready) write(data);
      else queue.push({ data });
    };
    const onExit = new Channel<{ code: number | null }>();
    onExit.onmessage = ({ code }) => (ready ? markExited(s, code) : queue.push({ exit: code }));

    const snapshot = await invoke<ArrayBuffer>("pty_attach", { id: opened.id, onData, onExit });
    s.replaying = true;
    s.term.write(new Uint8Array(snapshot), () => {
      s.replaying = false;
    });
    ready = true;
    queue.forEach(apply);
  } catch (err) {
    s.exited = true;
    s.term.writeln(`\x1b[31mNo se pudo iniciar la terminal: ${String(err)}\x1b[0m`);
  }
}

/** Devuelve la sesión del panel, creándola y montándola la primera vez. */
export function attachSession(panelId: string, host: HTMLElement, params: TermParams = {}): TermSession {
  let s = sessions.get(panelId);
  if (s) {
    host.appendChild(s.term.element!);
    requestAnimationFrame(() => s!.fit.fit());
    return s;
  }
  const term = createTerminal();
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(host);
  try {
    const webgl = new WebglAddon();
    webgl.onContextLoss(() => webgl.dispose());
    term.loadAddon(webgl);
  } catch {
    // Sin WebGL: xterm sigue con su renderizador DOM.
  }
  fit.fit();
  const serialize = new SerializeAddon();
  term.loadAddon(serialize);
  const session: TermSession = { term, fit, serialize, saveTimer: null, ptyId: null, exited: false, replaying: false };
  term.onData((data) => {
    if (session.ptyId !== null && !session.exited && !session.replaying) {
      void invoke("pty_write", { id: session.ptyId, data });
    }
  });
  term.onResize(({ cols, rows }) => {
    if (session.ptyId !== null && !session.exited) void invoke("pty_resize", { id: session.ptyId, cols, rows });
  });
  sessions.set(panelId, session);
  void connect(session, panelId, params);
  return session;
}

/** Cierra la sesión: mata el proceso, borra su scrollback y libera la terminal. */
export function destroySession(panelId: string) {
  const s = sessions.get(panelId);
  if (isTauri()) void invoke("pty_close", { key: panelId }).catch(() => {});
  if (!s) return;
  sessions.delete(panelId);
  if (s.saveTimer) clearTimeout(s.saveTimer);
  s.term.dispose();
}

/** Cierra las sesiones cuyo panel ya no existe en ningún layout. */
export function pruneSessions(keep: Set<string>) {
  for (const id of [...sessions.keys()]) {
    if (!keep.has(id)) destroySession(id);
  }
}
