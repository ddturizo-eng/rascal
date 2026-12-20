import { create } from "zustand";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { reloadProjects, type ClaudeMode } from "../projects";
import type { ModelChoice } from "./models";

/** Espejo de `agent::AgentState` (serde, etiqueta `state`). */
export type AgentState =
  | { state: "closed" }
  | { state: "starting" }
  | { state: "idle" }
  | { state: "running"; turn: string }
  | { state: "stopping" }
  | { state: "stopped"; confirmed: boolean; strays: number }
  | { state: "failed"; error: string }
  | { state: "blocked"; reason: string };

export type AgentKind = "codex" | "claude" | "opencode";

/** Pedido de trabajar una tarea, de Tareas al compositor. `fresh`: en un intento nuevo. */
export interface TaskAsk {
  task: { key: string; title: string; acceptance: string };
  fresh: boolean;
  at: number;
}

/** Claude primero: es el agente por defecto (la suscripción en uso). */
export const AGENT_LABEL: Record<AgentKind, string> = { claude: "Claude", opencode: "OpenCode", codex: "Codex" };

export function agentLabel(agent: string | undefined): string {
  return AGENT_LABEL[agent as AgentKind] ?? "Agente";
}

export interface Item {
  id: string;
  kind: "user" | "agent" | "command" | "fileChange" | "tool" | "notice";
  status: string;
  text: string;
  command?: string;
  exitCode?: number;
  /** Herramienta de Claude que lo produjo (`Read`, `Edit`, `TodoWrite`, `mcp__…`). */
  tool?: string;
  /** Archivo que lee o cambia. */
  path?: string;
  added?: number;
  removed?: number;
  /** Imágenes del resultado, ya guardadas en disco por la app. */
  images?: { mediaType: string; path: string }[];
  /** Lo que la herramienta dice que hace (`description` de Bash). */
  title?: string;
  /** Lista de tareas del agente (`TodoWrite`). */
  todos?: AgentTodo[];
}

export interface AgentTodo {
  content: string;
  status: "pending" | "in_progress" | "completed";
  activeForm?: string;
}

export interface Approval {
  requestId: string;
  kind: "command" | "fileChange" | "tool";
  /** Herramienta que pide permiso (Claude). */
  tool: string | null;
  command: string | null;
  cwd: string | null;
  reason: string | null;
  decisions: string[];
  outsideSandbox: boolean;
}

/** Espejo de `rascal_core::attempt::Attempt`. */
/** Borrador propuesto al compositor desde otro panel. */
export interface ComposeAsk {
  text: string;
  files: string[];
  at: number;
}

export interface Attempt {
  id: number;
  project: string;
  name: string;
  task: string | null;
  agent: string;
  repo: string;
  baseRef: string;
  baseCommit: string;
  branch: string;
  worktree: string;
  state: "creating" | "ready" | "active" | "stopped" | "blocked" | "failed" | "checking" | "closed";
  sessionRef: string | null;
  note: string | null;
  createdAt: number;
  updatedAt: number;
}

/** Espejo de `rascal_core::git::Review`. */
export interface Review {
  base: string;
  files: { path: string; kind: "added" | "modified" | "deleted" | "other" | "untracked"; sha256: string | null; binary: boolean; size: number }[];
  diff: string;
  fingerprint: string;
}

export type StartMode = "resume" | "newThread" | "newAttempt";

export interface SessionView {
  project: string;
  rev: number;
  state: AgentState;
  items: Item[];
  approvals: Approval[];
  /** Límites de la suscripción (5 h y semanal). */
  limits: Limits | null;
  /** Cifras del último turno terminado. */
  lastTurn: TurnStats | null;
  /** Suma del coste de los turnos de la sesión, a precio de lista (no se cobra con suscripción). */
  sessionCostUsd: number;
  canResume: boolean;
  attempt: Attempt | null;
  /** Modo de permisos de la sesión abierta (solo Claude). */
  mode: ClaudeMode | null;
  /** Modelo elegido en la sesión abierta; `null`: el de la cuenta. */
  model: string | null;
  /** Modelos que ofrece el agente de la sesión abierta. */
  models: ModelChoice[];
  /** Esfuerzo de la sesión abierta (`low`…`max`); `null`: el de la configuración. */
  effort: string | null;
  /** Última llamada al modelo de la conversación (ms Unix), también de una que se puede reanudar. */
  lastActivityMs: number | null;
}

export type { ModelChoice } from "./models";

export interface LimitWindow {
  /** 0–100. */
  percent: number;
  /** Segundos Unix. */
  resetsAt: number | null;
}

export interface Limits {
  fiveHour: LimitWindow | null;
  weekly: LimitWindow | null;
}

export interface TurnStats {
  costUsd: number | null;
  contextTokens: number | null;
  contextWindow: number | null;
  outputTokens: number | null;
  durationMs: number | null;
}

/** Estado de la cuenta del agente, sin datos personales. */
export interface Account {
  loggedIn: boolean;
  method: string | null;
  plan: string | null;
  loginCommand: string;
}

type AgentEvent =
  | { kind: "session"; view: SessionView }
  | { kind: "delta"; project: string; rev: number; itemId: string; delta: string };

/** Datos del intento que se crea al enviar en modo «intento nuevo». */
export interface NewAttemptOptions {
  /** Rama o commit de partida; vacío = HEAD del checkout principal. */
  base?: string;
  task?: string;
  agent: AgentKind;
  /**
   * Seguir en el intento pero con una conversación nueva: se cierra la sesión abierta y se abre
   * otra sin el contexto anterior (cada llamada al modelo relee todo el contexto: una tarea
   * nueva no necesita el de las anteriores).
   */
  newThread?: boolean;
}

interface AgentsState {
  sessions: Record<string, SessionView>;
  /** Último error de una acción, por proyecto. */
  errors: Record<string, string | undefined>;
  /** El compositor creará un intento nuevo al enviar (en vez de seguir el que se muestra). */
  fresh: Record<string, boolean>;
  /** Petición que se envía en cuanto la sesión que se está abriendo quede lista. */
  pending: Record<string, string | undefined>;
  setFresh: (project: string, on: boolean) => void;
  /**
   * Tarea que el usuario quiere trabajar (Tareas → Empezar): el panel Sesión la recoge y
   * propone la petición en el compositor, en la sesión en curso o en un intento nuevo.
   */
  taskAsk: Record<string, TaskAsk | undefined>;
  askTask: (project: string, task: TaskAsk["task"], fresh: boolean) => void;
  takeTaskAsk: (project: string) => TaskAsk | undefined;
  /**
   * Borrador que otro panel propone al compositor (Design → «Enviar a Claude»): texto que se
   * añade a lo escrito y archivos que se adjuntan. El panel Sesión lo recoge al montarse o al
   * cambiar.
   */
  composeAsk: Record<string, ComposeAsk | undefined>;
  askCompose: (project: string, text: string, files: string[]) => void;
  takeCompose: (project: string) => ComposeAsk | undefined;
  /**
   * Envía `text` al agente y hace lo necesario antes: crear el intento (modo nuevo, o si no hay
   * uno que se pueda seguir) o abrir la sesión del intento mostrado. Devuelve `false` si no se
   * pudo empezar; la petición no se pierde: queda en `pending` hasta enviarse o devolverse.
   */
  ask: (project: string, text: string, fresh: NewAttemptOptions) => Promise<boolean>;
  /** Saca la petición pendiente (para devolverla al compositor si la sesión no se abrió). */
  takePending: (project: string) => string | undefined;
  start: (project: string, mode: StartMode, task?: string, base?: string, agent?: AgentKind) => Promise<void>;
  /** Intentos del proyecto, del más reciente al más antiguo. */
  list: (project: string) => Promise<Attempt[]>;
  /** Muestra otro intento en el panel (sin sesión abierta). */
  select: (project: string, id: number) => Promise<void>;
  review: (project: string) => Promise<Review | null>;
  /** Abre en VS Code el worktree del intento (con `attempt`) o la raíz del proyecto. */
  openEditor: (project: string, attempt?: number) => Promise<void>;
  send: (project: string, text: string) => Promise<boolean>;
  decide: (project: string, requestId: string, decision: string) => Promise<void>;
  cancel: (project: string) => Promise<void>;
  stop: (project: string) => Promise<void>;
  /** Cambia el modo de permisos: en caliente si hay sesión, y para las siguientes. */
  setMode: (project: string, mode: ClaudeMode) => Promise<boolean>;
  /** Cambia el modelo (`null`: el de la cuenta): desde el próximo mensaje y para las siguientes. */
  setModel: (project: string, model: string | null) => Promise<boolean>;
  /** Cambia el esfuerzo (`null`: el de la configuración): desde el próximo mensaje y para las siguientes. */
  setEffort: (project: string, effort: string | null) => Promise<boolean>;
}

export function isOpen(s: AgentState | undefined) {
  return s?.state === "idle" || s?.state === "running";
}

export function stateLabel(s: AgentState | undefined): string {
  switch (s?.state) {
    case undefined:
    case "closed":
      return "Sin sesión";
    case "starting":
      return "Abriendo…";
    case "idle":
      return "Lista";
    case "running":
      return "Trabajando";
    case "stopping":
      return "Deteniendo…";
    case "stopped":
      return s.confirmed ? "Sin sesión" : "Detención sin confirmar";
    case "failed":
      return "Error";
    case "blocked":
      return "Bloqueada";
  }
}

export const useAgents = create<AgentsState>((set, get) => {
  const run = async (project: string, f: () => Promise<unknown>) => {
    set((st) => ({ errors: { ...st.errors, [project]: undefined } }));
    try {
      await f();
      return true;
    } catch (err) {
      set((st) => ({ errors: { ...st.errors, [project]: String(err) } }));
      return false;
    }
  };
  return {
    sessions: {},
    errors: {},
    fresh: {},
    pending: {},
    setFresh: (project, on) => set((st) => ({ fresh: { ...st.fresh, [project]: on } })),
    taskAsk: {},
    askTask: (project, task, fresh) => set((st) => ({ taskAsk: { ...st.taskAsk, [project]: { task, fresh, at: Date.now() } } })),
    takeTaskAsk: (project) => {
      const ask = get().taskAsk[project];
      if (ask) set((st) => ({ taskAsk: { ...st.taskAsk, [project]: undefined } }));
      return ask;
    },
    composeAsk: {},
    askCompose: (project, text, files) => set((st) => ({ composeAsk: { ...st.composeAsk, [project]: { text, files, at: Date.now() } } })),
    takeCompose: (project) => {
      const ask = get().composeAsk[project];
      if (ask) set((st) => ({ composeAsk: { ...st.composeAsk, [project]: undefined } }));
      return ask;
    },
    ask: async (project, text, opts) => {
      if (opts.newThread && get().sessions[project]?.state.state === "idle") {
        await run(project, () => invoke("agent_stop", { project }));
        // Espera a que la sesión se cierre (sin colgarse si no llega).
        await new Promise<void>((resolve) => {
          const closed = () => {
            const s = get().sessions[project]?.state.state;
            return s !== "idle" && s !== "running" && s !== "stopping";
          };
          if (closed()) return resolve();
          const timer = setTimeout(() => (unsub(), resolve()), 15_000);
          const unsub = useAgents.subscribe(() => {
            if (closed()) {
              clearTimeout(timer);
              unsub();
              resolve();
            }
          });
        });
        const view = get().sessions[project];
        if (!view || isOpen(view.state)) return false;
        set((s) => ({ pending: { ...s.pending, [project]: text } }));
        return run(project, () => invoke("agent_start", { project, mode: "newThread", attempt: null, agent: null, task: null, base: null }));
      }
      const st = get();
      const view = st.sessions[project];
      if (view?.state.state === "idle") return run(project, () => invoke("agent_send", { project, text }));
      // Sin sesión abierta y con contexto limpio: el mismo intento, sin reanudar la conversación.
      const newThread = !!opts.newThread && !st.fresh[project];
      if (view && (view.state.state === "running" || view.state.state === "starting" || view.state.state === "stopping")) return false;
      const attempt = view?.attempt ?? null;
      const continuable = !!attempt && attempt.state !== "closed" && attempt.state !== "failed" && attempt.state !== "creating" && attempt.state !== "checking";
      set((s) => ({ pending: { ...s.pending, [project]: text } }));
      const ok =
        st.fresh[project] || !continuable
          ? await run(project, () =>
              invoke("agent_start", { project, mode: "newAttempt", attempt: null, agent: opts.agent, task: opts.task || null, base: opts.base || null }),
            )
          : await run(project, () =>
              invoke("agent_start", { project, mode: view?.canResume && !newThread ? "resume" : "newThread", attempt: null, agent: null, task: null, base: null }),
            );
      if (ok) set((s) => ({ fresh: { ...s.fresh, [project]: false } }));
      return ok;
    },
    takePending: (project) => {
      const text = get().pending[project];
      if (text !== undefined) set((s) => ({ pending: { ...s.pending, [project]: undefined } }));
      return text;
    },
    start: async (project, mode, task, base, agent) =>
      void (await run(project, () =>
        invoke("agent_start", { project, mode, attempt: null, agent: agent ?? null, task: task ?? null, base: base ?? null }),
      )),
    list: async (project) => {
      let result: Attempt[] = [];
      await run(project, async () => {
        result = await invoke<Attempt[]>("attempt_list", { project });
      });
      return result;
    },
    select: async (project, id) => void (await run(project, () => invoke("attempt_select", { project, id }))),
    openEditor: async (project, attempt) => void (await run(project, () => invoke("open_in_editor", { project, attempt: attempt ?? null }))),
    review: async (project) => {
      let result: Review | null = null;
      await run(project, async () => {
        result = await invoke<Review>("attempt_review", { project });
      });
      return result;
    },
    send: (project, text) => run(project, () => invoke("agent_send", { project, text })),
    decide: async (project, requestId, decision) =>
      void (await run(project, () => invoke("agent_decide", { project, requestId, decision }))),
    cancel: async (project) => void (await run(project, () => invoke("agent_cancel", { project }))),
    stop: async (project) => void (await run(project, () => invoke("agent_stop", { project }))),
    setMode: async (project, mode) => {
      const ok = await run(project, () => invoke("agent_set_mode", { project, mode }));
      await reloadProjects();
      return ok;
    },
    setModel: async (project, model) => {
      const ok = await run(project, () => invoke("agent_set_model", { project, model }));
      await reloadProjects();
      return ok;
    },
    setEffort: async (project, effort) => {
      const ok = await run(project, () => invoke("agent_set_effort", { project, effort }));
      await reloadProjects();
      return ok;
    },
  };
});

function apply(e: AgentEvent) {
  useAgents.setState((st) => {
    if (e.kind === "session") {
      const cur = st.sessions[e.view.project];
      if (cur && cur.rev >= e.view.rev) return st;
      return { sessions: { ...st.sessions, [e.view.project]: e.view } };
    }
    const cur = st.sessions[e.project];
    if (!cur || cur.rev >= e.rev) return st;
    const items = cur.items.map((i) => (i.id === e.itemId ? { ...i, text: i.text + e.delta } : i));
    return { sessions: { ...st.sessions, [e.project]: { ...cur, rev: e.rev, items } } };
  });
}

/**
 * Envía la petición pendiente cuando su sesión queda lista. Si la sesión no llega a abrirse
 * (error o bloqueo), la petición se queda en `pending` y el compositor la recupera.
 */
useAgents.subscribe((st) => {
  for (const [project, text] of Object.entries(st.pending)) {
    if (text === undefined || st.sessions[project]?.state.state !== "idle") continue;
    useAgents.setState((s) => ({ pending: { ...s.pending, [project]: undefined } }));
    void st.send(project, text).then((ok) => {
      // Si falla el envío, la petición vuelve al compositor en vez de perderse.
      if (!ok) useAgents.setState((s) => ({ pending: { ...s.pending, [project]: text } }));
    });
  }
});

/** Se suscribe a los eventos y carga las sesiones (también tras recargar la ventana). */
async function connect() {
  if (!isTauri()) return;
  const channel = new Channel<AgentEvent>();
  channel.onmessage = apply;
  await invoke("agent_subscribe", { onEvent: channel });
  const list = await invoke<SessionView[]>("agent_list");
  for (const view of list) apply({ kind: "session", view });
}

void connect().catch((err) => console.error("agent", err));
