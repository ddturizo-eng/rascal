import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";

/**
 * Las sesiones de terminal viven fuera de React. Un panel que se oculta,
 * se mueve o cambia de actividad reutiliza la misma sesión y su scrollback.
 * La sesión solo termina cuando el usuario cierra el panel.
 */
export interface TermSession {
  term: Terminal;
  fit: FitAddon;
  ptyId: number | null;
  exited: boolean;
}

const sessions = new Map<string, TermSession>();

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

async function startPty(s: TermSession, cwd?: string) {
  if (!isTauri()) {
    s.term.writeln("\x1b[2mLa terminal real solo funciona dentro de la app de escritorio (Tauri).\x1b[0m");
    s.exited = true;
    return;
  }
  const onData = new Channel<ArrayBuffer | number[]>();
  onData.onmessage = (chunk) => {
    s.term.write(chunk instanceof ArrayBuffer ? new Uint8Array(chunk) : Uint8Array.from(chunk));
  };
  const onExit = new Channel<{ code: number | null }>();
  onExit.onmessage = ({ code }) => {
    s.exited = true;
    s.term.writeln(`\r\n\x1b[2m[proceso terminado${code === null ? "" : ` · código ${code}`}]\x1b[0m`);
  };
  try {
    s.ptyId = await invoke<number>("pty_spawn", {
      cols: s.term.cols,
      rows: s.term.rows,
      cwd: cwd ?? null,
      onData,
      onExit,
    });
  } catch (err) {
    s.exited = true;
    s.term.writeln(`\x1b[31mNo se pudo iniciar la terminal: ${String(err)}\x1b[0m`);
    return;
  }
  s.term.onData((data) => {
    if (s.ptyId !== null && !s.exited) void invoke("pty_write", { id: s.ptyId, data });
  });
  s.term.onResize(({ cols, rows }) => {
    if (s.ptyId !== null && !s.exited) void invoke("pty_resize", { id: s.ptyId, cols, rows });
  });
}

/** Devuelve la sesión del panel, creándola y montándola la primera vez. */
export function attachSession(panelId: string, host: HTMLElement, cwd?: string): TermSession {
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
  s = { term, fit, ptyId: null, exited: false };
  sessions.set(panelId, s);
  void startPty(s, cwd);
  return s;
}

/** Cierra la sesión: mata el proceso y libera la terminal. */
export function destroySession(panelId: string) {
  const s = sessions.get(panelId);
  if (!s) return;
  sessions.delete(panelId);
  if (s.ptyId !== null && !s.exited) void invoke("pty_kill", { id: s.ptyId }).catch(() => {});
  s.term.dispose();
}
