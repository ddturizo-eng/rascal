import { create } from "zustand";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";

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

export type AgentKind = "codex" | "claude";

/** Claude primero: es el agente por defecto (la suscripción en uso). */
export const AGENT_LABEL: Record<AgentKind, string> = { claude: "Claude", codex: "Codex" };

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
}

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

interface AgentsState {
  sessions: Record<string, SessionView>;
  /** Último error de una acción, por proyecto. */
  errors: Record<string, string | undefined>;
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

export const useAgents = create<AgentsState>((set) => {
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
