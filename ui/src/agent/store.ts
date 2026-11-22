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

export interface Item {
  id: string;
  kind: "user" | "agent" | "command" | "fileChange" | "notice";
  status: string;
  text: string;
  command?: string;
  exitCode?: number;
}

export interface Approval {
  requestId: string;
  kind: "command" | "fileChange";
  command: string | null;
  cwd: string | null;
  reason: string | null;
  decisions: string[];
  outsideSandbox: boolean;
}

export interface SessionView {
  project: string;
  rev: number;
  state: AgentState;
  items: Item[];
  approvals: Approval[];
  usagePercent: number | null;
  canResume: boolean;
}

type AgentEvent =
  | { kind: "session"; view: SessionView }
  | { kind: "delta"; project: string; rev: number; itemId: string; delta: string };

interface AgentsState {
  sessions: Record<string, SessionView>;
  /** Último error de una acción, por proyecto. */
  errors: Record<string, string | undefined>;
  start: (project: string, resume: boolean) => Promise<void>;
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
      return s.confirmed ? "Cerrada" : "Cerrada · sin confirmar";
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
    start: async (project, resume) => void (await run(project, () => invoke("agent_start", { project, resume }))),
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
