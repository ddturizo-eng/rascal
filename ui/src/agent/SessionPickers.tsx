import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Brain, ShieldAlert, ShieldCheck } from "lucide-react";
import type { ClaudeMode, ClaudeOptions } from "../projects";
import { useAgents, type SessionView } from "./store";
import { useCatalog } from "./catalog";
import { EFFORT_INFO, EFFORT_LEVELS, effortAllowed, effortLevelsOf, modelEntries, validateSelection } from "./models";
import { PickerMenu, type PickerItem } from "./PickerMenu";

/** Modos de permisos de Claude Code, en el orden en que se ofrecen, con su alcance. */
export const MODES: { value: ClaudeMode; label: string; hint: string; scope: string }[] = [
  { value: "default", label: "Manual", hint: "Pide permiso para cada edición y cada comando", scope: "lee · edición y comandos piden permiso" },
  { value: "acceptEdits", label: "Editar sin preguntar", hint: "Edita el worktree sin preguntar; los comandos sí piden permiso", scope: "edita el worktree · comandos piden permiso" },
  { value: "plan", label: "Plan", hint: "Solo lee y propone un plan: no edita ni ejecuta hasta que lo apruebes", scope: "solo lectura · propone un plan" },
  { value: "auto", label: "Automático", hint: "Claude Code decide qué acciones necesitan tu permiso", scope: "Claude decide qué pide permiso" },
  { value: "bypassPermissions", label: "Acceso completo", hint: "Edita y ejecuta comandos sin preguntar nada", scope: "todo sin preguntar · sin sandbox en Windows" },
];

/** Selección efectiva (sesión abierta o lo guardado en el proyecto) y si se puede enviar con ella. */
export function useModelSelection(project: string | null, view: SessionView | undefined, saved: ClaudeOptions) {
  const live = view?.mode != null;
  const model = (live ? view?.model : saved.model) ?? "default";
  const effort = (live ? view?.effort : saved.effort) ?? "default";
  const catalog = useCatalog((s) => s.models);
  const load = useCatalog((s) => s.load);
  // Al elegir proyecto se pide el catálogo (si no hay uno reciente guardado).
  useEffect(() => {
    if (project) void load(project);
  }, [project, load]);
  const { source, entries } = useMemo(() => modelEntries(view?.models, catalog, model), [view?.models, catalog, model]);
  const current = entries.find((e) => e.value === model);
  return { model, effort, source, entries, current, problem: validateSelection(entries, source, model, effort) };
}

/**
 * Modo de permisos, modelo y esfuerzo de Claude, junto a Enviar. Con la sesión abierta se
 * aplican en caliente; sin ella, al abrirla. Los tres quedan guardados en el proyecto.
 */
export function SessionPickers({ project, view, saved, modelPicker }: { project: string; view: SessionView | undefined; saved: ClaudeOptions; modelPicker: ReactNode }) {
  const mode: ClaudeMode = view?.mode ?? saved.permissionMode;
  const { model, effort, current } = useModelSelection(project, view, saved);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const state = view?.state.state;
  const locked = busy || state === "starting" || state === "stopping";
  const { setMode, setEffort } = useAgents.getState();
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    await f();
    setBusy(false);
  };

  const curMode = MODES.find((m) => m.value === mode) ?? MODES[0];
  const full = mode === "bypassPermissions";

  const levels = effortLevelsOf(current);
  const effortItems: PickerItem[] = ["default", ...EFFORT_LEVELS].map((e) => ({
    value: e,
    label: EFFORT_INFO[e].label,
    detail: EFFORT_INFO[e].detail,
    disabled: e !== "default" && !levels.includes(e),
    reason: current?.effortLevels && !current.effortLevels.length ? `${current.label || current.value} no admite esfuerzo` : `${current?.label || model} no admite este nivel`,
  }));

  return (
    <>
      <PickerMenu
        label="Modo de permisos"
        icon={full ? <ShieldAlert size={12} /> : <ShieldCheck size={12} />}
        value={mode}
        buttonText={curMode.label}
        buttonHint={curMode.scope}
        title={`${curMode.hint} (Alt+P)`}
        danger={full}
        caution={mode === "acceptEdits" || mode === "auto"}
        disabled={locked}
        hotkey="p"
        items={MODES.map((m) => ({ value: m.value, label: m.label, detail: m.scope, badges: m.value === "bypassPermissions" ? [{ text: "confirma", tone: "warn" }] : undefined }))}
        onPick={(v) => {
          if (v === "bypassPermissions") setConfirm(true);
          else void run(() => setMode(project, v as ClaudeMode));
        }}
      />
      {modelPicker}
      <PickerMenu
        label="Esfuerzo"
        className="pk-effort"
        icon={<Brain size={12} />}
        value={effort}
        buttonText={effort === "default" ? "Esfuerzo: normal" : EFFORT_INFO[effort]?.label ?? effort}
        title="Esfuerzo de razonamiento: más alto piensa más y tarda más. Vale desde el próximo mensaje (Alt+E)"
        danger={!effortAllowed(current, effort)}
        disabled={locked}
        hotkey="e"
        items={effortItems}
        onPick={(v) => void run(() => setEffort(project, v === "default" ? null : v))}
      />
      {confirm && (
        <div className="ag-confirm" role="alertdialog" aria-label="Confirmar acceso completo">
          <ShieldAlert size={14} />
          <span>
            <strong>Acceso completo:</strong> Claude editará y ejecutará comandos sin preguntarte, con tus permisos. En Windows no hay sandbox: Rascal solo puede
            rastrear y detener los procesos.
          </span>
          <button
            className="tb-btn danger"
            onClick={() => {
              setConfirm(false);
              void run(() => setMode(project, "bypassPermissions"));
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
