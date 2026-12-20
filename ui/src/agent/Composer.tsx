import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { AlertTriangle, ClipboardPaste, CornerDownLeft, FileText, FolderGit2, GitBranchPlus, GitCompare, ListChecks, ListOrdered, Plug, Plus, SendHorizontal, Sparkles, X } from "lucide-react";
import { AGENT_LABEL, type AgentKind, type Attempt, type SessionView } from "./store";
import { isLongPaste, lineCount, normalizePaste, pastedBlock, previewLines } from "./paste";
import { NAV_START, arrowNavigates, stepHistory, type HistoryNav } from "./promptHistory";
import { useDismiss } from "../useDismiss";
import type { CleanContext } from "./AgentPanel";

/** «45 min», «3 h», «2 días». */
function idleText(min: number) {
  if (min < 90) return `${min} min`;
  const h = Math.round(min / 60);
  return h < 36 ? `${h} h` : `${Math.round(h / 24)} días`;
}

export const AGENT_KEY = "rascal.agent.kind";

export function preferredAgent(): AgentKind {
  try {
    const kind = localStorage.getItem(AGENT_KEY);
    return kind === "codex" || kind === "opencode" ? kind : "claude";
  } catch {
    return "claude";
  }
}

/** Ramas locales del checkout principal (la actual primero). Se recargan al volver a la ventana. */
export function useBranches(project: string | null) {
  const [branches, setBranches] = useState<string[]>([]);
  useEffect(() => {
    if (!project || !isTauri()) return setBranches([]);
    const p = project;
    const load = () => invoke<string[]>("project_branches", { id: p }).then(setBranches, () => setBranches([]));
    void load();
    addEventListener("focus", load);
    return () => removeEventListener("focus", load);
  }, [project]);
  return branches;
}

/** El intento mostrado admite seguir trabajando en él (si no, enviar crea uno nuevo). */
export function continuable(a: Attempt | null | undefined) {
  return !!a && a.state !== "closed" && a.state !== "failed" && a.state !== "creating";
}

interface OpenTask {
  key: string;
  title: string;
  acceptance: string;
  state: string;
  attempts: { state: string }[];
}

/** Tareas abiertas sin un intento en marcha: sugerencias para empezar. */
function useStartableTasks(project: string | null) {
  const [tasks, setTasks] = useState<OpenTask[]>([]);
  useEffect(() => {
    if (!project || !isTauri()) return setTasks([]);
    const p = project;
    invoke<{ tasks: OpenTask[] }>("tasks_list", { project: p }).then(
      (b) => setTasks(b.tasks.filter((t) => !["closed", "done", "discarded"].includes(t.state) && !t.attempts.some((a) => a.state === "active" || a.state === "ready" || a.state === "stopped"))),
      () => setTasks([]),
    );
  }, [project]);
  return tasks;
}

/** Petición propuesta a partir de una tarea: su título y su criterio de aceptación. */
export function taskRequest(t: { key: string; title: string; acceptance: string }) {
  const criteria = t.acceptance.trim();
  // Con la clave, Claude puede consultarla o cambiar su estado con las herramientas de Rascal.
  const head = `Trabaja en la tarea ${t.key}: ${t.title}`;
  return criteria ? `${head}\n\nCriterio de aceptación: ${criteria}` : head;
}

/** Vista sin conversación: qué pasará al enviar y, en un intento nuevo, tareas para empezar. */
export function StartView({
  project,
  projectName,
  newMode,
  base,
  agent,
  attempt,
  blocked,
  onPickTask,
}: {
  project: string | null;
  projectName: string;
  newMode: boolean;
  base: string;
  agent: AgentKind;
  attempt: Attempt | null;
  blocked: string | null;
  onPickTask: (t: OpenTask) => void;
}) {
  // En un intento que sigue sin tarea, también se ofrecen: la tarea pasa a ser la del intento.
  const tasks = useStartableTasks(newMode || (attempt && !attempt.task) ? project : null);
  const taskList = tasks.length > 0 && (
    <div className="ag-start-tasks">
      <div className="ag-start-label">
        <ListChecks size={12} /> {newMode ? "O empieza una tarea" : `O trabaja una tarea en ${attempt?.name}`}
      </div>
      {tasks.slice(0, 6).map((t) => (
        <button key={t.key} className="ag-start-task" title="Propone la petición con el título y el criterio de la tarea" onClick={() => onPickTask(t)}>
          <code>{t.key}</code>
          <span>{t.title}</span>
        </button>
      ))}
    </div>
  );
  if (blocked) return <div className="svc-empty">{blocked}</div>;
  if (!newMode && attempt) {
    return (
      <div className="ag-start">
        <div className="ag-start-title">Sigue en {attempt.name}</div>
        <p>
          Escribe abajo para seguir con {AGENT_LABEL[attempt.agent as AgentKind] ?? "el agente"} en la rama <code>{attempt.branch}</code>. La sesión se abre sola al
          enviar.
        </p>
        {taskList}
      </div>
    );
  }
  return (
    <div className="ag-start">
      <div className="ag-start-title">
        <Sparkles size={15} /> ¿Qué hacemos en {projectName}?
      </div>
      <p>
        Escribe abajo y envía. Rascal crea una rama nueva desde <code>{base || "HEAD"}</code>, abre {AGENT_LABEL[agent]} en una copia aparte (worktree) y le
        pasa tu petición. Tu carpeta del proyecto no se toca.
      </p>
      {taskList}
    </div>
  );
}

/** Contexto adjunto a la próxima petición. `text`: un pegado largo, que viaja entero. */
export type Attachment = { kind: "file"; path: string } | { kind: "changes" } | { kind: "text"; id: string; text: string };

const attachmentKey = (a: Attachment) => (a.kind === "file" ? `file:${a.path}` : a.kind === "text" ? `text:${a.id}` : "changes");

let pasteSeq = 0;

/** Bloque que se añade a la petición con el contexto adjunto. */
export function withAttachments(text: string, attachments: Attachment[], base: string | null): string {
  if (!attachments.length) return text;
  // Los pegados van enteros tras la petición; archivos y cambios, como lista a leer.
  const pasted = attachments.flatMap((a) => (a.kind === "text" ? [pastedBlock(a.text)] : []));
  const lines = attachments.flatMap((a) =>
    a.kind === "file"
      ? [`- Archivo: ${a.path}`]
      : a.kind === "changes"
        ? [`- Cambios del intento: revisa \`git status\` y \`git diff\`${base ? `, y los commits de la rama frente a \`${base}\`` : ""}`]
        : [],
  );
  const context = lines.length ? [`Contexto adjunto (léelo antes de responder):\n${lines.join("\n")}`] : [];
  return [text.trim(), ...pasted, ...context].filter(Boolean).join("\n\n");
}

/** Hay algo que enviar aunque el texto esté vacío: un pegado adjunto es la petición. */
export const hasPasted = (attachments: Attachment[]) => attachments.some((a) => a.kind === "text");

/** Menú de adjuntar: archivos del worktree (o del proyecto) y los cambios del intento. */
function AttachMenu({ onFiles, onChanges, canChanges }: { onFiles: () => void; onChanges: () => void; canChanges: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(open, () => setOpen(false), ref);
  return (
    <div className="pk" ref={ref}>
      <button type="button" className="pk-btn icon" aria-label="Adjuntar contexto" aria-expanded={open} title="Adjuntar archivos o los cambios del intento" onClick={() => setOpen((v) => !v)}>
        <Plus size={15} />
      </button>
      {open && (
        <div className="pk-menu left" role="menu" aria-label="Adjuntar contexto">
          <button
            type="button"
            role="menuitem"
            className="pk-item"
            onClick={() => {
              setOpen(false);
              onFiles();
            }}
          >
            <span className="pk-check">
              <FileText size={12} />
            </span>
            <span className="pk-body">
              <span className="pk-label">Archivos…</span>
              <span className="pk-detail">Se citan en la petición para que Claude los lea</span>
            </span>
          </button>
          <button
            type="button"
            role="menuitem"
            className={`pk-item${canChanges ? "" : " disabled"}`}
            aria-disabled={!canChanges || undefined}
            onClick={() => {
              if (!canChanges) return;
              setOpen(false);
              onChanges();
            }}
          >
            <span className="pk-check">
              <GitCompare size={12} />
            </span>
            <span className="pk-body">
              <span className="pk-label">Cambios del intento</span>
              <span className="pk-detail">{canChanges ? "Pide revisar el diff y los commits de la rama" : "Solo en un intento existente"}</span>
            </span>
          </button>
        </div>
      )}
    </div>
  );
}

/** Compositor: escribir y enviar basta. Debajo, dónde va la petición (intento nuevo o el actual). */
export function Composer({
  view,
  label,
  newMode,
  canNew,
  draft,
  setDraft,
  task,
  clearTask,
  cleanContext,
  toggleCleanContext,
  base,
  setBase,
  branches,
  agent,
  setAgent,
  onNew,
  onFollow,
  onSend,
  inputRef,
  controls,
  attachments,
  setAttachments,
  onAttachFiles,
  queue,
  clearQueue,
  problem,
  history,
}: {
  view: SessionView | undefined;
  label: string;
  newMode: boolean;
  /** Se puede pasar a intento nuevo (no hay una sesión abierta). */
  canNew: boolean;
  draft: string;
  setDraft: (s: string) => void;
  task: string | null;
  clearTask: () => void;
  /** Tarea pedida en una conversación ya cargada: enviarla con contexto limpio (activable). */
  cleanContext: CleanContext | null;
  toggleCleanContext: () => void;
  base: string;
  setBase: (s: string) => void;
  branches: string[];
  agent: AgentKind;
  setAgent: (a: AgentKind) => void;
  onNew: () => void;
  /** Volver al intento mostrado (salir del modo nuevo). */
  onFollow: (() => void) | null;
  onSend: () => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  /** Modo de permisos y modelo del agente, junto a Enviar. */
  controls?: ReactNode;
  attachments: Attachment[];
  setAttachments: (a: Attachment[]) => void;
  onAttachFiles: () => void;
  /** Peticiones en espera de que termine el turno en curso. */
  queue: string[];
  clearQueue: () => void;
  /** Motivo por el que no se puede enviar con la selección actual (modelo, esfuerzo). */
  problem: string | null;
  /** Peticiones enviadas en este proyecto, la más reciente primero (↑/↓ las recorren). */
  history: string[];
}) {
  const state = view?.state.state;
  const attempt = view?.attempt ?? null;
  const running = state === "running";
  // Mientras Claude trabaja se puede seguir escribiendo: Enter deja la petición en cola.
  const busy = state === "starting" || state === "stopping";
  const checking = !newMode && attempt?.state === "checking";
  const disabled = busy || checking;
  const target = newMode ? AGENT_LABEL[agent] : label;
  const placeholder =
    state === "running"
      ? `${label} está trabajando… Escribe y Enter lo deja en cola para cuando termine`
      : state === "starting"
        ? "Abriendo la sesión…"
        : checking
          ? "Hay un check en curso en este intento"
          : newMode
            ? `Describe qué quieres hacer: ${target} trabaja en una rama nueva`
            : state === "idle"
              ? `Escribe a ${label}…`
              : `Escribe para seguir con ${label} en este intento: la sesión se abre al enviar`;
  // El historial con ↑ no se descubre solo: la pista va en la caja mientras está vacía.
  const hint = history.length && !draft && state !== "starting" && !checking ? `${placeholder}  ·  ↑ peticiones anteriores` : placeholder;
  const options = base && !branches.includes(base) ? [base, ...branches] : branches;
  const blocked = !!problem;
  // Como en Claude: la caja crece con el texto hasta un tope y a partir de ahí se desplaza dentro.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    // Tope del 25 % del panel: los textos largos se pegan como adjunto y no deberían llegar aquí.
    const max = Math.max(120, Math.round((el.closest(".dv-content-container")?.clientHeight ?? window.innerHeight) * 0.25));
    el.style.height = `${Math.min(el.scrollHeight + 2, max)}px`;
    el.style.overflowY = el.scrollHeight + 2 > max ? "auto" : "hidden";
  }, [draft, inputRef]);
  // Pegado largo: adjunto con vista previa en lugar de texto en la caja.
  const [peek, setPeek] = useState<string | null>(null);
  const pasted = attachments.find((a): a is Extract<Attachment, { kind: "text" }> => a.kind === "text" && a.id === peek);
  const removeAttachment = (a: Attachment) => {
    if (a.kind === "text" && a.id === peek) setPeek(null);
    setAttachments(attachments.filter((x) => attachmentKey(x) !== attachmentKey(a)));
  };
  // Devuelve el pegado al compositor para editarlo.
  const expandPaste = (a: Extract<Attachment, { kind: "text" }>) => {
    removeAttachment(a);
    setDraft(draft.trim() ? `${draft.trimEnd()}\n\n${a.text}` : a.text);
    inputRef.current?.focus();
  };
  // Posición en el historial (↑/↓); vuelve al borrador al enviar o al cambiar de historial.
  const [nav, setNav] = useState<HistoryNav>(NAV_START);
  useEffect(() => setNav(NAV_START), [history]);
  const sendable = !!draft.trim() || hasPasted(attachments);
  return (
    <div className="ag-compose">
      <div className="ag-box">
      {(attachments.length > 0 || queue.length > 0) && (
        <div className="ag-compose-chips">
          {attachments.map((a) =>
            a.kind === "text" ? (
              <span key={attachmentKey(a)} className={`ag-compose-chip paste ${peek === a.id ? "on" : ""}`}>
                <button
                  type="button"
                  className="ag-chip-open"
                  aria-expanded={peek === a.id}
                  title="Ver el texto pegado"
                  onClick={() => setPeek((cur) => (cur === a.id ? null : a.id))}
                >
                  <ClipboardPaste size={11} /> Texto pegado · {lineCount(a.text)} {lineCount(a.text) === 1 ? "línea" : "líneas"}
                </button>
                <button aria-label="Quitar el adjunto" onClick={() => removeAttachment(a)}>
                  <X size={11} />
                </button>
              </span>
            ) : (
              <span key={attachmentKey(a)} className="ag-compose-chip" title={a.kind === "file" ? a.path : "Se pide revisar git status, git diff y los commits de la rama"}>
                {a.kind === "file" ? <FileText size={11} /> : <GitCompare size={11} />}
                {a.kind === "file" ? a.path.split(/[\\/]/).pop() : "Cambios del intento"}
                <button aria-label="Quitar el adjunto" onClick={() => removeAttachment(a)}>
                  <X size={11} />
                </button>
              </span>
            ),
          )}
          {queue.length > 0 && (
            <span className="ag-compose-chip queue" title={queue.map((q, i) => `${i + 1}. ${q.slice(0, 120)}`).join("\n")}>
              <ListOrdered size={11} /> {queue.length} en cola
              <button aria-label="Vaciar la cola" onClick={clearQueue}>
                <X size={11} />
              </button>
            </span>
          )}
        </div>
      )}
      {pasted && (
        <div className="ag-paste-preview" role="region" aria-label="Texto pegado">
          <pre>
            {previewLines(pasted.text).head}
            {previewLines(pasted.text).rest > 0 && <span className="ag-paste-more">{`\n… y ${previewLines(pasted.text).rest} líneas más`}</span>}
          </pre>
          <div className="ag-paste-actions">
            <span>Se envía entero con la petición, tal cual.</span>
            <button type="button" className="tb-btn" onClick={() => expandPaste(pasted)} title="Pasar el texto al compositor para editarlo">
              <CornerDownLeft size={12} /> Editar en el compositor
            </button>
            <button type="button" className="tb-btn" onClick={() => removeAttachment(pasted)}>
              <X size={12} /> Quitar
            </button>
          </div>
        </div>
      )}
      {problem && (
        <div className="ag-compose-problem" role="alert">
          <AlertTriangle size={12} /> {problem}
        </div>
      )}
        <textarea
          ref={inputRef}
          value={draft}
          placeholder={hint}
          disabled={disabled}
          rows={1}
          aria-label="Petición al agente"
          aria-keyshortcuts="Enter Shift+Enter"
          title="Enter envía · Mayús+Enter salto de línea · ↑/↓ peticiones anteriores · Alt+P permisos · Alt+M modelo · Alt+E esfuerzo"
          onChange={(e) => {
            setNav(NAV_START);
            setDraft(e.target.value);
          }}
          onPaste={(e) => {
            const raw = e.clipboardData.getData("text/plain");
            if (!raw || !isLongPaste(raw)) return;
            e.preventDefault();
            setAttachments([...attachments, { kind: "text", id: `p${++pasteSeq}`, text: normalizePaste(raw) }]);
          }}
          onKeyDown={(e) => {
            // ↑/↓ desde la primera o la última línea: peticiones anteriores, como en una terminal.
            if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.nativeEvent.isComposing) {
              const dir = e.key === "ArrowUp" ? "up" : "down";
              const el = e.currentTarget;
              if (arrowNavigates(el.value, el.selectionStart, el.selectionEnd, dir)) {
                const r = stepHistory(history, nav, draft, dir);
                if (r) {
                  e.preventDefault();
                  setNav(r.nav);
                  setDraft(r.text);
                  // ↑ deja el cursor al principio (para seguir subiendo); ↓, al final.
                  requestAnimationFrame(() => {
                    const pos = dir === "up" ? 0 : r.text.length;
                    el.setSelectionRange(pos, pos);
                  });
                  return;
                }
              }
            }
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (!blocked) onSend();
            }
          }}
        />
      <div className="ag-box-actions">
        <AttachMenu onFiles={onAttachFiles} onChanges={() => !attachments.some((a) => a.kind === "changes") && setAttachments([...attachments, { kind: "changes" }])} canChanges={!newMode && !!attempt} />
        <span className="spacer" />
        <button
          className="tb-btn icon primary ag-send"
          title={blocked ? problem! : running ? "Dejar en cola (Enter)" : "Enviar (Enter)"}
          aria-label={running ? "Dejar en cola" : "Enviar"}
          disabled={disabled || blocked || !sendable}
          onClick={onSend}
        >
          {running ? <ListOrdered size={14} /> : <SendHorizontal size={14} />}
        </button>
      </div>
      </div>
      {/* Dos filas de orden fijo: arriba «dónde» (rama, tarea, conversación, herramientas),
          abajo «cómo» (permisos, modelo, esfuerzo). No se reordenan al estrechar el panel. */}
      <div className="ag-compose-bar">
        <div className="ag-bar-where">
        {newMode ? (
          <>
            <span className="ag-compose-target" title="Rascal crea un worktree aparte y una rama rascal/… desde esta base; tu carpeta no se toca">
              <GitBranchPlus size={12} /> Rama nueva desde
            </span>
            <select className="ag-compose-pick" value={base} aria-label="Rama base" onChange={(e) => setBase(e.target.value)}>
              {options.length === 0 && <option value="">HEAD</option>}
              {options.map((b, i) => (
                <option key={b} value={b}>
                  {b}
                  {i === 0 && branches[0] === b ? " (actual)" : ""}
                </option>
              ))}
            </select>
            {/* Claude y OpenCode se eligen con el modelo (un solo control); este selector solo
                aparece para salir de un agente que el selector de modelo no cubre (Codex, en pausa). */}
            {agent !== "claude" && agent !== "opencode" && (
              <select className="ag-compose-pick" value={agent} aria-label="Agente" title="El agente queda fijo para el intento" onChange={(e) => setAgent(e.target.value as AgentKind)}>
                {(Object.keys(AGENT_LABEL) as AgentKind[]).map((k) => (
                  <option key={k} value={k}>
                    {AGENT_LABEL[k]}
                  </option>
                ))}
              </select>
            )}
            {task && (
              <span className="ag-compose-chip" title="El intento queda asociado a esta tarea">
                Tarea <code>{task}</code>
                <button aria-label="Quitar la tarea" onClick={clearTask}>
                  <X size={11} />
                </button>
              </span>
            )}
            {onFollow && attempt && (
              <button className="ag-compose-link" onClick={onFollow} title={`Seguir en ${attempt.branch}`}>
                o seguir en {attempt.name}
              </button>
            )}
          </>
        ) : (
          attempt && (
            <>
              <span className="ag-branch-pill" title={`Rama ${attempt.branch}, desde ${attempt.baseRef}\nWorktree: ${attempt.worktree}`}>
                <FolderGit2 size={12} />
                <code>{attempt.branch}</code>
                <span className="ag-branch-base">desde {attempt.baseRef}</span>
              </span>
              <button
                className="ag-new-attempt"
                disabled={!canNew}
                title={canNew ? `Crea otra rama rascal/… y otro worktree (desde ${base || attempt.baseRef}); este intento queda como está` : "Cierra la sesión para empezar otro intento"}
                onClick={onNew}
              >
                <GitBranchPlus size={12} /> Intento nuevo
              </button>
              {task && (
                <span className="ag-compose-chip" title={attempt.task ? `El intento ya es de la tarea ${attempt.task}` : `Al enviar, ${attempt.name} pasa a ser el intento de ${task}`}>
                  Tarea <code>{task}</code>
                  {!attempt.task && <span className="ag-chip-note">en {attempt.name}</span>}
                  <button aria-label="Quitar la tarea" onClick={clearTask}>
                    <X size={11} />
                  </button>
                </span>
              )}
              {cleanContext && (
                <button
                  type="button"
                  role="switch"
                  aria-checked={cleanContext.on}
                  className={`ag-compose-chip ag-clean ${cleanContext.on ? "on" : ""}`}
                  onClick={toggleCleanContext}
                  title={
                    cleanContext.idleMin !== undefined
                      ? cleanContext.on
                        ? `Se envía en una conversación nueva del mismo intento. La actual lleva ${idleText(cleanContext.idleMin)} parada: su caché caducó y seguirla vuelve a escribir sus ${Math.round(cleanContext.tokens / 1000)}k tokens de contexto, que gasta más uso que empezar de cero. Pulsa para seguir en la misma.`
                        : `Se envía en la conversación actual: vuelve a escribir en caché sus ${Math.round(cleanContext.tokens / 1000)}k tokens (lleva ${idleText(cleanContext.idleMin)} parada). Pulsa para empezar una nueva.`
                      : cleanContext.on
                      ? `Se envía en una conversación nueva del mismo intento: la actual lleva ${Math.round(cleanContext.tokens / 1000)}k tokens de contexto y cada paso del agente los vuelve a leer. Pulsa para seguir en la misma.`
                      : "Se envía en la conversación actual, con todo su contexto. Pulsa para empezar una nueva."
                  }
                >
                  <Sparkles size={11} /> {cleanContext.on ? "Conversación nueva" : `Sigue la conversación · ${Math.round(cleanContext.tokens / 1000)}k`}
                </button>
              )}
            </>
          )
        )}
        {(newMode ? agent : attempt?.agent) === "claude" ? (
          <span className="ag-mcp" title="Claude tiene las herramientas de tareas de Rascal (ver, crear, editar, cambiar estado, preparar intentos). Ningún otro servidor MCP: ni los tuyos ni los de plugins (--strict-mcp-config)">
            <Plug size={11} /> Herramientas: tareas de Rascal
          </span>
        ) : (newMode ? agent : attempt?.agent) === "opencode" ? (
          <span className="ag-mcp" title="OpenCode no tiene las herramientas de tareas de Rascal; carga los servidores MCP de su propia configuración (opencode.json)">
            <Plug size={11} /> Herramientas: las de OpenCode
          </span>
        ) : (
          <span className="ag-mcp" title="Sin servidores MCP en los intentos">
            <Plug size={11} /> Sin herramientas extra
          </span>
        )}
        </div>
        {controls && <div className="ag-bar-how">{controls}</div>}
      </div>
    </div>
  );
}
