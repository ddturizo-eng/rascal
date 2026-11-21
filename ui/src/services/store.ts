import { create } from "zustand";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";

/** Espejo de `rascal_core::process::Status` (serde, etiqueta `state`). */
export type Status =
  | { state: "running" }
  | { state: "ready" }
  | { state: "stopping" }
  | { state: "exited"; code: number | null }
  | { state: "stopped"; confirmed: boolean }
  | { state: "timedOut"; confirmed: boolean }
  | { state: "failed"; error: string };

export interface LogLine {
  seq: number;
  ts: number;
  stream: "stdout" | "stderr" | "system";
  text: string;
}

interface RunInfo {
  key: string;
  status: Status;
  pid: number | null;
  startedMs: number;
}

type Event =
  | { kind: "log"; key: string; line: LogLine }
  | { kind: "status"; key: string; status: Status; pid: number | null };

export interface Run {
  status: Status;
  pid: number | null;
  logs: LogLine[];
}

const MAX_LINES = 5000;

interface ServicesState {
  runs: Record<string, Run>;
  start: (project: string, service: string) => Promise<void>;
  stop: (key: string) => Promise<void>;
}

export const serviceKey = (project: string, service: string) => `${project}/${service}`;

export function isActive(s: Status | undefined) {
  return s?.state === "running" || s?.state === "ready" || s?.state === "stopping";
}

export function statusLabel(s: Status | undefined): string {
  switch (s?.state) {
    case undefined:
      return "Detenido";
    case "running":
      return "En marcha";
    case "ready":
      return "Listo";
    case "stopping":
      return "Deteniendo…";
    case "exited":
      return s.code === 0 ? "Terminó" : `Salió · código ${s.code ?? "?"}`;
    case "stopped":
      return s.confirmed ? "Detenido" : "Detenido · sin confirmar";
    case "timedOut":
      return s.confirmed ? "Tiempo agotado" : "Tiempo agotado · sin confirmar";
    case "failed":
      return "Error";
  }
}

export const useServices = create<ServicesState>((set) => ({
  runs: {},
  start: async (project, service) => {
    const key = serviceKey(project, service);
    // La ejecución nueva empieza con logs vacíos; el backend manda el estado y las líneas.
    set((st) => ({ runs: { ...st.runs, [key]: { status: { state: "running" }, pid: null, logs: [] } } }));
    try {
      await invoke("service_start", { project, service });
    } catch (err) {
      set((st) => ({
        runs: { ...st.runs, [key]: { ...st.runs[key], status: { state: "failed", error: String(err) } } },
      }));
    }
  },
  stop: async (key) => {
    await invoke("service_stop", { key });
  },
}));

function apply(e: Event) {
  useServices.setState((st) => {
    const run = st.runs[e.key] ?? { status: { state: "running" } as Status, pid: null, logs: [] };
    if (e.kind === "status") return { runs: { ...st.runs, [e.key]: { ...run, status: e.status, pid: e.pid } } };
    const last = run.logs[run.logs.length - 1];
    if (last && e.line.seq <= last.seq) return st; // repetida tras reconectar
    const logs = run.logs.length >= MAX_LINES ? [...run.logs.slice(1), e.line] : [...run.logs, e.line];
    return { runs: { ...st.runs, [e.key]: { ...run, logs } } };
  });
}

/** Se suscribe a los eventos y carga el estado actual (también tras recargar la ventana). */
async function connect() {
  if (!isTauri()) return;
  const channel = new Channel<Event>();
  channel.onmessage = apply;
  await invoke("services_subscribe", { onEvent: channel });
  const list = await invoke<RunInfo[]>("services_list");
  for (const r of list) {
    const logs = await invoke<LogLine[]>("service_logs", { key: r.key });
    useServices.setState((st) => {
      const live = st.runs[r.key]?.logs ?? [];
      // Las líneas que llegaron por el canal mientras se pedía el historial se conservan.
      const lastSeq = logs[logs.length - 1]?.seq ?? -1;
      const merged = [...logs, ...live.filter((l) => l.seq > lastSeq)];
      return { runs: { ...st.runs, [r.key]: { status: r.status, pid: r.pid, logs: merged } } };
    });
  }
}

void connect().catch((err) => console.error("services", err));
