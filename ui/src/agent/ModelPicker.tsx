import { useEffect, useMemo, useState } from "react";
import { Cpu, RefreshCw, Sparkles } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { reloadProjects, type ClaudeOptions, type OpenCodeOptions } from "../projects";
import { useAgents, type AgentKind, type SessionView } from "./store";
import { useCatalog } from "./catalog";
import { effortAllowed } from "./models";
import { isFree, matches, openCodeEntries } from "./opencode";
import { knownName, recommend } from "./recommend";
import { useModelSelection } from "./SessionPickers";
import { useOpenCodeCatalog } from "./OpenCodePickers";
import { PickerMenu, type PickerItem } from "./PickerMenu";

type ModelAgent = Extract<AgentKind, "claude" | "opencode">;

/** Valor de un ítem: agente y modelo, para que «default» de cada uno no choque. */
const key = (agent: ModelAgent, model: string) => `${agent}:${model}`;
const REC = "rec:";

function parseKey(value: string): { agent: ModelAgent; model: string } {
  const v = value.startsWith(REC) ? value.slice(REC.length) : value;
  const i = v.indexOf(":");
  return { agent: v.slice(0, i) as ModelAgent, model: v.slice(i + 1) };
}

function ago(at: number | null) {
  if (!at) return "nunca";
  const min = Math.round((Date.now() - at) / 60000);
  return min < 1 ? "ahora" : min < 60 ? `hace ${min} min` : `hace ${Math.round(min / 60)} h`;
}

/**
 * Un solo selector de modelo para Claude Code y OpenCode: búsqueda arriba, una sección por
 * proveedor y, si la petición escrita encaja en un tipo de tarea, los recomendados primero
 * (`recommend.ts`, sin tokens). En un intento nuevo, elegir un modelo elige también el
 * agente; en uno abierto, el agente queda fijo y solo salen sus modelos.
 */
export function ModelPicker({
  project,
  view,
  agent,
  setAgent,
  fixed,
  savedClaude,
  savedOpenCode,
  draft,
  taskText,
  newAttempt,
}: {
  project: string;
  view: SessionView | undefined;
  /** Agente efectivo: el del intento abierto o el elegido para el nuevo. */
  agent: AgentKind;
  setAgent: (a: AgentKind) => void;
  /** Hay un intento abierto: su agente no cambia. */
  fixed: boolean;
  savedClaude: ClaudeOptions;
  savedOpenCode: OpenCodeOptions;
  draft: string;
  /** Título y criterio de la tarea del intento: se usan si el borrador no encaja en ningún tipo. */
  taskText: string;
  /** Pasa a «intento nuevo»: elegir un modelo del otro agente en un intento abierto. `null` con la sesión viva. */
  newAttempt: (() => void) | null;
}) {
  const claudeView = view?.attempt?.agent === "claude" ? view : undefined;
  const openView = view?.attempt?.agent === "opencode" ? view : undefined;
  const claude = useModelSelection(project, claudeView, savedClaude);
  const claudeCatalog = useCatalog();
  const oc = useOpenCodeCatalog();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const state = view?.state.state;
  const locked = busy || state === "starting" || state === "stopping";

  useEffect(() => {
    void useOpenCodeCatalog.getState().load();
  }, []);

  const ocLive = (openView?.state.state === "idle" || openView?.state.state === "running") && !!openView;
  const ocModel = (ocLive ? openView?.model : savedOpenCode.model) ?? "default";
  // Con un intento abierto su agente no cambia: el otro sale igual, pero como intento nuevo.
  const own: ModelAgent | null = agent === "claude" || agent === "opencode" ? agent : null;
  const agents: ModelAgent[] = ["claude", "opencode"];
  const other = (a: ModelAgent) => fixed && a !== own;
  const otherGroup = (a: ModelAgent, g: string) => (other(a) ? `${g} · intento nuevo` : g);
  const otherItem = (a: ModelAgent) =>
    other(a)
      ? { disabled: !newAttempt, reason: "Cierra la sesión para empezar un intento nuevo con este modelo" }
      : {};
  const value = agent === "opencode" ? key("opencode", ocModel) : key("claude", claude.model);

  const rec = useMemo(() => {
    const available = { claude: claude.entries.filter((e) => !e.unavailable).map((e) => e.value), opencode: oc.models };
    return recommend(draft, available, agents) ?? recommend(taskText, available, agents);
    // `agents` cambia con `fixed` y `agent`.
  }, [draft, taskText, claude.entries, oc.models, fixed, agent]);
  const { entries: ocEntries, hidden } = useMemo(() => openCodeEntries(oc.models, query, oc.recent), [oc.models, query, oc.recent]);

  const items: PickerItem[] = [];
  if (rec && !query) {
    for (const p of rec.picks) {
      items.push({
        value: REC + key(p.agent, p.value),
        label: p.name,
        meta: p.agent === "claude" ? "Claude Code" : p.value,
        detail: other(p.agent) ? `Intento nuevo. ${p.why}` : p.why,
        group: `Recomendado para «${rec.label}»`,
        ...otherItem(p.agent),
      });
    }
  }
  if (agents.includes("claude")) {
    for (const m of claude.entries) {
      if (query && !matches(`${m.label} ${m.value} ${m.resolved ?? ""} claude`, query)) continue;
      items.push({
        value: key("claude", m.value),
        label: m.label || m.value,
        detail: m.description || undefined,
        meta: m.resolved && m.resolved !== m.value ? m.resolved : m.kind === "pinned" ? m.value : undefined,
        group: otherGroup("claude", "Claude Code"),
        badges: [
          ...(m.unavailable ? [{ text: "no disponible", tone: "warn" as const }] : []),
          ...(m.effortLevels && !m.effortLevels.length ? [{ text: "sin esfuerzo", tone: "muted" as const }] : []),
        ],
        disabled: m.unavailable && m.value !== claude.model,
        reason: "Tu cuenta no ofrece este modelo",
        ...otherItem("claude"),
      });
    }
  }
  if (agents.includes("opencode")) {
    if (!query) items.push({ value: key("opencode", "default"), label: "El de tu configuración", detail: "El modelo por defecto de OpenCode (opencode.json)", group: otherGroup("opencode", "OpenCode"), ...otherItem("opencode") });
    if (oc.status === "error" && !oc.models.length && !query) {
      items.push({ value: key("opencode", "-"), label: "OpenCode no responde", group: otherGroup("opencode", "OpenCode"), disabled: true, reason: oc.error ?? "Sin catálogo" });
    }
    for (const e of ocEntries) {
      items.push({
        value: key("opencode", e.value),
        label: e.name,
        meta: e.group === "Recientes" ? e.provider : undefined,
        group: otherGroup("opencode", `OpenCode · ${e.group}`),
        badges: e.free ? [{ text: "gratis", tone: "ok" }] : undefined,
        detail: e.free ? "Gratuito: con límites de uso; algunos proveedores pueden entrenar con lo que envías" : undefined,
        ...otherItem("opencode"),
      });
    }
    if (ocModel !== "default" && !items.some((i) => i.value === key("opencode", ocModel)) && !query) {
      items.push({ value: key("opencode", ocModel), label: ocModel, group: otherGroup("opencode", "OpenCode · Elegido"), ...otherItem("opencode") });
    }
  }

  const apply = async (v: string) => {
    const { agent: a, model } = parseKey(v);
    setQuery("");
    setBusy(true);
    try {
      if (a !== agent) {
        // En un intento abierto, el otro agente es un intento nuevo con ese modelo.
        if (fixed) newAttempt?.();
        setAgent(a);
      }
      if (a === "claude") {
        const { setModel, setEffort } = useAgents.getState();
        await setModel(project, model === "default" ? null : model);
        // Sin sesión, el backend no conoce la lista: la compatibilidad del esfuerzo se arregla aquí.
        const next = claude.entries.find((e) => e.value === model);
        if (!claudeView && !effortAllowed(next, claude.effort)) await setEffort(project, null);
      } else {
        if (model !== "default") oc.used(model);
        try {
          await invoke("opencode_set_model", { project, model: model === "default" ? null : model });
        } catch (e) {
          useAgents.setState((s) => ({ errors: { ...s.errors, [project]: String(e) } }));
        }
        await reloadProjects();
      }
    } finally {
      setBusy(false);
    }
  };

  // El chip no cambia de intento por sorpresa: en uno abierto, solo sugiere modelos de su agente.
  const top = rec?.picks.find((p) => !other(p.agent));
  const suggest = top && value !== key(top.agent, top.value) && !rec!.picks.some((p) => key(p.agent, p.value) === value) ? top : null;

  const shown =
    agent === "opencode"
      ? ocModel === "default"
        ? "Modelo de OpenCode"
        : (knownName(ocModel) ?? (ocModel.split("/").slice(1).join("/") || ocModel))
      : claude.current?.label || claude.model;

  const claudeLine =
    claudeCatalog.status === "loading" ? "Claude: consultando…" : claudeCatalog.status === "error" ? "Claude: sin catálogo" : `Claude: ${ago(claudeCatalog.at)}`;
  const ocLine = oc.status === "loading" ? "OpenCode: consultando…" : oc.status === "error" ? "OpenCode: no responde" : `${oc.models.length} modelos de OpenCode · ${ago(oc.at)}`;

  return (
    <>
      <PickerMenu
        className="pk-model"
        label="Modelo"
        icon={<Cpu size={12} />}
        value={value}
        // En un intento nuevo el modelo decide también el agente: se ve siempre cuál, aun en estrecho.
        buttonText={fixed ? shown : `${agent === "opencode" ? "OpenCode" : "Claude"} · ${shown}`}
        title={
          agent === "opencode"
            ? `${ocModel === "default" ? "El modelo de tu configuración de OpenCode" : ocModel}. Vale desde el próximo mensaje (Alt+M)`
            : `${claude.current?.resolved ? `${claude.current.resolved} · ` : ""}Modelo de Claude: vale desde el próximo mensaje (Alt+M). Cambiarlo a mitad de conversación vuelve a crear la caché de todo el contexto`
        }
        danger={agent === "claude" && !!claude.current?.unavailable}
        disabled={locked}
        hotkey="m"
        items={items}
        onPick={(v) => void apply(v)}
        search={{ value: query, onChange: setQuery, placeholder: fixed ? "Buscar modelo" : "Buscar modelo (opus, deepseek, qwen coder, gratis…)" }}
        footer={
          <div className="pk-foot">
            <span className={oc.status === "error" && agents.includes("opencode") ? "pk-foot-error" : undefined} title={[claudeCatalog.error, oc.error].filter(Boolean).join("\n") || undefined}>
              {[agents.includes("claude") ? claudeLine : null, agents.includes("opencode") ? ocLine : null].filter(Boolean).join(" · ")}
              {hidden && agents.includes("opencode") ? ` · ${hidden} más: escribe para filtrar` : ""}
            </span>
            <button
              type="button"
              className="grp-btn"
              title="Volver a pedir las listas a Claude Code y OpenCode (no gasta tokens)"
              aria-label="Refrescar modelos"
              disabled={claudeCatalog.status === "loading" || oc.status === "loading"}
              onClick={() => {
                if (agents.includes("claude")) void claudeCatalog.load(project, true);
                if (agents.includes("opencode")) void oc.load(true);
              }}
            >
              <RefreshCw size={12} className={claudeCatalog.status === "loading" || oc.status === "loading" ? "spin" : undefined} />
            </button>
          </div>
        }
      />
      {suggest && (
        <button
          type="button"
          className="ag-suggest"
          title={`Recomendado para «${rec!.label}»: ${suggest.why}\nFuentes: ${rec!.sources.map((s) => s.label).join("; ")}${isFree(suggest.value) ? "\nGratuito: algunos proveedores pueden entrenar con lo que envías; no lo uses con código privado." : ""}\nUn clic lo elige.`}
          aria-label={`Usar el modelo recomendado: ${suggest.name}${isFree(suggest.value) ? " (gratuito: puede usar tus datos)" : ""}`}
          disabled={locked}
          onClick={() => void apply(key(suggest.agent, suggest.value))}
        >
          <Sparkles size={11} />
          <span>
            Sugerido: <strong>{suggest.name}</strong>
          </span>
          {/* El riesgo se ve antes del clic, no solo en el detalle del menú. */}
          {isFree(suggest.value) && <span className="ag-suggest-warn">puede usar tus datos</span>}
        </button>
      )}
    </>
  );
}
