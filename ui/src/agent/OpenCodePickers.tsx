import { useState, type ReactNode } from "react";
import { Brain, ShieldAlert, ShieldCheck } from "lucide-react";
import { create } from "zustand";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { reloadProjects, type ClaudeMode, type OpenCodeOptions } from "../projects";
import { useAgents, type SessionView } from "./store";
import { OPENCODE_EFFORTS, pushRecent } from "./opencode";
import { EFFORT_INFO } from "./models";
import { PickerMenu } from "./PickerMenu";
import { MODES } from "./SessionPickers";

/** Modos de permisos en OpenCode: los de Claude salvo «Automático». Rascal responde los permisos según el modo. */
export const OPENCODE_MODES = MODES.filter((m) => m.value !== "auto").map((m) =>
  m.value === "plan" ? { ...m, hint: "Agente plan de OpenCode: solo lee y propone; lo demás pide permiso", scope: "solo lectura · propone un plan" } : m,
);

const KEY = "rascal.opencode.catalog.v1";
const RECENT_KEY = "rascal.opencode.recent.v1";
const TTL_MS = 24 * 3600 * 1000;

interface Catalog {
  models: string[];
  at: number | null;
  status: "idle" | "loading" | "ok" | "error";
  error: string | null;
  recent: string[];
  /** Pide `opencode models` (sin abrir sesión ni gastar tokens). Sin `force`, reutiliza el de las últimas 24 h. */
  load: (force?: boolean) => Promise<void>;
  used: (model: string) => void;
}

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
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* sin almacenamiento */
  }
}

function cached(): { models: string[]; at: number | null } {
  const c = read<{ models?: unknown; at?: unknown } | null>(KEY, null);
  if (c && Array.isArray(c.models) && c.models.length && typeof c.at === "number" && Date.now() - c.at < TTL_MS) return { models: c.models.filter((m) => typeof m === "string"), at: c.at };
  return { models: [], at: null };
}

/** Modelos configurados en OpenCode, compartidos por todos los proyectos. */
export const useOpenCodeCatalog = create<Catalog>((set, get) => ({
  ...cached(),
  status: "idle",
  error: null,
  recent: read<string[]>(RECENT_KEY, []).filter((m) => typeof m === "string"),
  load: async (force = false) => {
    if (!isTauri() || get().status === "loading") return;
    if (!force && get().models.length) return set({ status: "ok" });
    set({ status: "loading", error: null });
    try {
      const models = await invoke<string[]>("opencode_catalog");
      const at = Date.now();
      set({ models, at, status: "ok" });
      write(KEY, { models, at });
    } catch (e) {
      set({ status: "error", error: String(e) });
    }
  },
  used: (model) => {
    const recent = pushRecent(get().recent, model);
    set({ recent });
    write(RECENT_KEY, recent);
  },
}));

/**
 * Esfuerzo de OpenCode, junto a Enviar, tras el selector de modelo común (`ModelPicker`). Con
 * la sesión abierta se aplica en caliente; sin ella, al abrirla. Queda guardado en el proyecto.
 */
export function OpenCodePickers({ project, view, saved, modelPicker }: { project: string; view: SessionView | undefined; saved: OpenCodeOptions; modelPicker: ReactNode }) {
  const state = view?.state.state;
  const live = (state === "idle" || state === "running") && view?.attempt?.agent === "opencode";
  const effort = (live ? view?.effort : saved.effort) ?? "default";
  const savedMode = saved.mode && saved.mode !== "auto" ? saved.mode : "acceptEdits";
  const mode: ClaudeMode = (live ? view?.mode : null) ?? savedMode;
  const curMode = OPENCODE_MODES.find((m) => m.value === mode) ?? OPENCODE_MODES[1];
  const full = mode === "bypassPermissions";
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const locked = busy || state === "starting" || state === "stopping";

  const run = async (command: string, args: Record<string, unknown>) => {
    setBusy(true);
    try {
      await invoke(command, { project, ...args });
    } catch (e) {
      useAgents.setState((s) => ({ errors: { ...s.errors, [project]: String(e) } }));
    }
    await reloadProjects();
    setBusy(false);
  };

  return (
    <>
      <PickerMenu
        label="Modo de permisos"
        icon={full ? <ShieldAlert size={12} /> : <ShieldCheck size={12} />}
        value={mode}
        buttonText={curMode.label}
        buttonHint={curMode.scope}
        title={`${curMode.hint}. Vale en caliente (Alt+P)`}
        danger={full}
        caution={mode === "acceptEdits"}
        disabled={locked}
        hotkey="p"
        items={OPENCODE_MODES.map((m) => ({ value: m.value, label: m.label, detail: m.scope, badges: m.value === "bypassPermissions" ? [{ text: "confirma", tone: "warn" as const }] : undefined }))}
        onPick={(v) => {
          if (v === "bypassPermissions") setConfirm(true);
          else void run("opencode_set_mode", { mode: v });
        }}
      />
      {modelPicker}
      <PickerMenu
        label="Esfuerzo"
        className="pk-effort"
        icon={<Brain size={12} />}
        value={effort}
        buttonText={effort === "default" ? "Esfuerzo: normal" : (EFFORT_INFO[effort]?.label ?? effort)}
        title="Esfuerzo de razonamiento del modelo, si lo admite. Vale desde el próximo mensaje (Alt+E)"
        disabled={locked}
        hotkey="e"
        items={["default", ...OPENCODE_EFFORTS].map((e) => ({ value: e, label: EFFORT_INFO[e].label, detail: e === "default" ? "El de tu configuración de OpenCode" : EFFORT_INFO[e].detail }))}
        onPick={(v) => void run("opencode_set_effort", { effort: v === "default" ? null : v })}
      />
      {confirm && (
        <div className="ag-confirm" role="alertdialog" aria-label="Confirmar acceso completo">
          <ShieldAlert size={14} />
          <span>
            <strong>Acceso completo:</strong> OpenCode editará, ejecutará comandos, usará la web y tocará archivos fuera del worktree sin preguntarte, con tus permisos.
            No hay sandbox: Rascal solo puede rastrear y detener los procesos.
          </span>
          <button
            className="tb-btn danger"
            onClick={() => {
              setConfirm(false);
              void run("opencode_set_mode", { mode: "bypassPermissions" });
            }}
          >
            Activar
          </button>
          <button className="tb-btn" onClick={() => setConfirm(false)}>
            Cancelar
          </button>
        </div>
      )}
    </>
  );
}
