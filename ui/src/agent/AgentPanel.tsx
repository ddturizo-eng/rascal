import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AgentMarkdown } from "./Markdown";
import { invoke } from "@tauri-apps/api/core";
import { ArrowDown, Code, MoreHorizontal, FileDiff, FilePen, GitBranch, Play, Plus, Power, ShieldAlert, SlidersHorizontal, Square, TerminalSquare, Wrench } from "lucide-react";
import { CLAUDE_DEFAULTS, setClaudeOptions, useCurrentProject, useProjectList, type ClaudeOptions } from "../projects";
import { CheckBar } from "./CheckBar";
import { useDismiss } from "../useDismiss";
import { AgentText, ChangesCard, QuickReplies, Thinking, TodoCard, ToolLine } from "./Conversation";
import { type FileChangeSummary, isTodo, isToolItem, quickReplies, turnChanges } from "./turns";
import { TaskStrip } from "./TaskStrip";
import { ReadingMenu, readingStyle, useReading } from "./Reading";
import { AGENT_KEY, Composer, StartView, continuable, hasPasted, preferredAgent, taskRequest, useBranches, withAttachments, type Attachment } from "./Composer";
import { SessionPickers, useModelSelection } from "./SessionPickers";
import { OpenCodePickers } from "./OpenCodePickers";
import { ModelPicker } from "./ModelPicker";
import { CopyButton } from "../CopyButton";
import { loadHistory, pushHistory, saveHistory } from "./promptHistory";
import {
  agentLabel,
  isOpen,
  stateLabel,
  useAgents,
  type Account,
  type AgentKind,
  type Limits,
  type LimitWindow,
  type TurnStats,
  type AgentState,
  type Approval,
  type Attempt,
  type Item,
  type Review,
} from "./store";

// CodeMirror solo se carga al abrir el primer diff.
/** Contexto a partir del cual una tarea nueva se pide en una conversación nueva (tokens). */
export const CLEAN_FROM = 60_000;
/** Tras este tiempo sin llamadas la caché del prompt (1 h) ya caducó: seguir la conversación
 * vuelve a escribir todo su contexto, a más precio que una lectura. Con margen. */
export const COLD_AFTER_MS = 55 * 60_000;
/** Contexto a partir del cual una conversación fría se propone empezar de nuevo (tokens). */
export const COLD_FROM = 30_000;

/** Chip de contexto limpio: por una tarea nueva en una conversación cargada, o por una fría. */
export type CleanContext = { on: boolean; tokens: number; idleMin?: number };

const DiffViewer = lazy(() => import("./DiffViewer").then((m) => ({ default: m.DiffViewer })));

function dotClass(s: AgentState | undefined) {
  switch (s?.state) {
    case "idle":
      return "dot ok";
    case "running":
    case "starting":
    case "stopping":
      return "dot busy";
    case "failed":
    case "blocked":
      return "dot bad";
    case "stopped":
      return s.confirmed ? "dot" : "dot bad";
    default:
      return "dot";
  }
}

const DECISION_LABEL: Record<string, string> = {
  accept: "Permitir una vez",
  decline: "Rechazar",
  cancel: "Rechazar y terminar el turno",
};

const TOOL_STATUS: Record<string, string> = {
  completed: "terminado",
  failed: "falló",
  declined: "rechazado",
  stopped: "detenido",
  unconfirmed: "detención sin confirmar",
};

/** Ruta relativa al worktree cuando cae dentro: la absoluta no cabe y no dice nada nuevo. */
function relative(path: string, root: string | undefined) {
  if (!root) return path;
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const r = norm(root);
  const p = norm(path);
  return p.toLowerCase().startsWith(r.toLowerCase() + "/") ? p.slice(r.length + 1) : path;
}

function ItemRowView({ item, root }: { item: Item; root?: string }) {
  // Mensajes: copiar al pasar el ratón (o con el foco), sin texto que ensucie la conversación.
  if (item.kind === "user")
    return (
      <div className="ag-msg-row is-user">
        <CopyButton text={item.text.trim()} label="Copiar la petición" className="tb-btn icon ag-msg-copy" />
        <div className="ag-msg from-user">{item.text.trim()}</div>
      </div>
    );
  if (item.kind === "agent")
    return (
      <div className="ag-msg-row is-agent">
        <AgentText item={item} render={(text) => <AgentMarkdown text={text} />} />
        {item.status !== "inProgress" && item.text.trim() && <CopyButton text={item.text.trim()} label="Copiar la respuesta (Markdown)" className="tb-btn icon ag-msg-copy" />}
      </div>
    );
  if (item.kind === "notice") return <div className="ag-notice">{item.text}</div>;
  const running = item.status === "inProgress";
  const failed =
    ["failed", "declined", "unconfirmed"].includes(item.status) || (item.exitCode != null && item.exitCode !== 0);
  const Icon = item.kind === "command" ? TerminalSquare : item.kind === "tool" ? Wrench : FilePen;
  // El resumen se corta con elipsis; desplegado, el comando entero se lee, se ajusta y se copia.
  const command = item.kind !== "fileChange" ? item.command?.trim() : undefined;
  return (
    <details className={`ag-tool ${failed ? "bad" : ""}`} open={running}>
      <summary>
        <Icon size={13} />
        <code title={item.kind === "fileChange" ? item.text : item.command}>
          {item.kind === "fileChange" ? relative(item.text.split("\n")[0], root) || "Cambios de archivos" : item.command}
        </code>
        <span className="ag-tool-state">
          {running ? "en curso" : item.exitCode != null ? `código ${item.exitCode}` : (TOOL_STATUS[item.status] ?? item.status)}
        </span>
      </summary>
      {command && (
        <div className="ag-tool-cmd">
          <pre>{command}</pre>
          <CopyButton text={command} label="Copiar el comando" className="tb-btn icon ag-tool-copy" />
        </div>
      )}
      {item.text && item.kind !== "fileChange" && <pre className="ag-tool-out">{item.text}</pre>}
    </details>
  );
}

/**
 * Solo se vuelve a pintar la fila que cambia. Se compara por valor: un evento de sesión trae
 * todos los elementos como objetos nuevos aunque no hayan cambiado, y cada uno re-parsearía
 * su Markdown.
 */
const ItemRow = memo(
  ItemRowView,
  (a, b) =>
    a.root === b.root &&
    (a.item === b.item ||
      (a.item.id === b.item.id &&
        a.item.kind === b.item.kind &&
        a.item.status === b.item.status &&
        a.item.text === b.item.text &&
        a.item.command === b.item.command &&
        a.item.exitCode === b.item.exitCode)),
);

type Row =
  | { kind: "item"; item: Item }
  | { kind: "tools"; items: Item[] }
  | { kind: "todos"; item: Item }
  | { kind: "changes"; files: FileChangeSummary[]; key: string };

/**
 * Filas de la conversación: cada racha de acciones (aunque sea una) es una línea; la lista de
 * tareas del agente se ve una vez, la última, donde la escribió; y cada turno que cambió
 * archivos termina con su tarjeta de cambios (el último, solo cuando ha terminado).
 */
function rowsOf(items: Item[], finished: boolean): Row[] {
  const out: Row[] = [];
  const lastTodo = [...items].reverse().find((i) => isTodo(i) && i.todos?.length)?.id;
  let run: Item[] = [];
  let turn: Item[] = [];
  const flush = () => {
    if (run.length) out.push({ kind: "tools", items: run });
    run = [];
  };
  const endTurn = () => {
    const files = turnChanges(turn);
    if (files.length) out.push({ kind: "changes", files, key: `c:${turn[0].id}` });
    turn = [];
  };
  for (const i of items) {
    if (isTodo(i)) {
      if (i.id === lastTodo) {
        flush();
        out.push({ kind: "todos", item: i });
      }
      continue;
    }
    if (i.kind === "user") {
      flush();
      endTurn();
    }
    turn.push(i);
    if (isToolItem(i)) run.push(i);
    else {
      flush();
      out.push({ kind: "item", item: i });
    }
  }
  flush();
  if (finished) endTurn();
  return out;
}

type MoreItem = { label: string; hint: string; icon: React.ReactNode; run: () => void } | null;

/** «⋯» de la cabecera, como en Claude: lo que se usa de vez en cuando. */
function MoreMenu({ items }: { items: MoreItem[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(open, () => setOpen(false), ref);
  const list = items.filter((i): i is NonNullable<MoreItem> => !!i);
  if (!list.length) return null;
  return (
    <div className="menu-wrap" ref={ref}>
      <button className={`tb-btn icon ${open ? "on" : ""}`} aria-label="Más opciones" title="Más opciones" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <MoreHorizontal size={14} />
      </button>
      {open && (
        <div className="menu ag-more" role="menu">
          {list.map((i) => (
            <button
              key={i.label}
              role="menuitem"
              aria-label={i.label}
              title={i.hint}
              onClick={() => {
                setOpen(false);
                i.run();
              }}
            >
              {i.icon}
              <span>{i.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function approvalTitle(label: string, a: Approval) {
  if (a.kind === "command") return `${label} pide ejecutar un comando`;
  if (a.kind === "fileChange") return `${label} pide cambiar un archivo`;
  return `${label} pide usar ${a.tool ?? "una herramienta"}`;
}

function ApprovalCard({ approval, agent, onDecide }: { approval: Approval; agent: string | undefined; onDecide: (d: string) => void }) {
  return (
    <div className={`ag-approval ${approval.outsideSandbox ? "warn" : ""}`}>
      <div className="ag-approval-title">
        <ShieldAlert size={14} />
        {approvalTitle(agentLabel(agent), approval)}
      </div>
      {approval.reason && <div className="ag-approval-reason">{approval.reason}</div>}
      {approval.command && <pre>{approval.command}</pre>}
      {approval.cwd && <div className="ag-approval-cwd">en {approval.cwd}</div>}
      {approval.outsideSandbox &&
        (agent === "claude" || agent === "opencode" ? (
          <div className="ag-approval-warn">
            {agent === "claude" ? "Claude Code" : agentLabel(agent)} no tiene sandbox en Windows: el comando correrá con tus permisos, con acceso a tu equipo y a la
            red. Rascal lo contiene en un Job Object para poder detenerlo al cancelar.
          </div>
        ) : (
          <div className="ag-approval-warn">
            Correrá fuera del sandbox, con acceso a tu equipo y a la red. Windows no lo deja dentro del grupo de
            procesos: Rascal lo rastrea aparte para poder detenerlo al cancelar.
          </div>
        ))}
      <div className="row-actions">
        {approval.decisions.map((d) => (
          <button key={d} className={`tb-btn ${d === "accept" ? "primary" : ""}`} onClick={() => onDecide(d)}>
            {DECISION_LABEL[d] ?? d}
          </button>
        ))}
      </div>
    </div>
  );
}

export const ATTEMPT_STATE: Record<Attempt["state"], string> = {
  creating: "creando",
  ready: "listo",
  active: "sesión abierta",
  // Sin sesión y sin cerrar: lo mismo que la tarea llama «En revisión».
  stopped: "en revisión",
  blocked: "bloqueado",
  failed: "error",
  checking: "check en curso",
  closed: "cerrado",
};

const CHANGE_MARK: Record<Review["files"][number]["kind"], string> = {
  added: "A",
  modified: "M",
  deleted: "D",
  other: "T",
  untracked: "N",
};

/** Intentos que se pueden abrir: los que fallaron al crearse o siguen creándose no. */
function selectable(a: Attempt) {
  return a.state !== "failed" && a.state !== "creating";
}

/**
 * Intento en la cabecera: selector y su estado, una sola vez. Rama, base y worktree van en el
 * `title` (la rama también se ve en la píldora del compositor).
 */
function AttemptPick({
  attempt,
  attempts,
  locked,
  onSelect,
  onRefresh,
}: {
  attempt: Attempt;
  attempts: Attempt[];
  /** Hay sesión abierta: no se cambia de intento hasta cerrarla. */
  locked: boolean;
  onSelect: (id: number) => void;
  onRefresh: () => void;
}) {
  // La lista puede ir por detrás de la vista (intento recién creado): el actual siempre está.
  const options = attempts.some((a) => a.id === attempt.id) ? attempts : [attempt, ...attempts];
  const where = `Rama ${attempt.branch}, desde ${attempt.baseRef} · ${attempt.baseCommit.slice(0, 7)}\nWorktree: ${attempt.worktree}`;
  return (
    <span className="ag-attempt-pick-wrap" title={where}>
      <GitBranch size={12} />
      <select
        className="ag-attempt-pick"
        value={attempt.id}
        disabled={locked}
        aria-label="Intento"
        title={`${where}\n${locked ? "Cierra la sesión o espera al check para cambiar de intento" : "Cambiar de intento"}`}
        onFocus={onRefresh}
        onChange={(e) => onSelect(Number(e.target.value))}
      >
        {options.map((a) => (
          <option key={a.id} value={a.id} disabled={!selectable(a)}>
            {a.name}
            {a.task ? ` · ${a.task}` : ""}
            {/* El estado del actual va en su chip; en la lista ayuda a elegir. */}
            {a.id === attempt.id ? "" : ` · ${ATTEMPT_STATE[a.state]}`}
          </option>
        ))}
      </select>
      {/* Con la sesión abierta, el estado del agente («Lista», «Trabajando») ya lo dice. */}
      {attempt.state !== "active" && <span className={`ag-attempt-state s-${attempt.state}`}>{ATTEMPT_STATE[attempt.state]}</span>}
    </span>
  );
}

/** Archivos cambiados frente a la base, a pedido desde «Cambios». */
function ReviewList({ review, openFile, onOpenFile }: { review: Review; openFile: string | null; onOpenFile: (path: string) => void }) {
  return (
    <div className="ag-review">
      {review.files.length === 0 ? (
        <div className="ag-notice">Sin cambios frente a la base.</div>
      ) : (
        review.files.map((f) => (
          <button
            key={f.path}
            className={`ag-review-file k-${f.kind} ${openFile === f.path ? "on" : ""}`}
            title="Ver el diff de este archivo"
            onClick={() => onOpenFile(f.path)}
          >
            <span className="mark">{CHANGE_MARK[f.kind]}</span>
            <code>{f.path}</code>
            {f.binary && <span className="ag-attempt-base">binario</span>}
          </button>
        ))
      )}
      <div className="ag-attempt-base" title={review.fingerprint}>
        huella {review.fingerprint.slice(0, 12)}
      </div>
    </div>
  );
}

/** Opciones de Claude del proyecto: qué configuración del usuario carga y qué pide permiso. */
function ClaudeSettingsForm({
  initial,
  sessionOpen,
  onSave,
  onClose,
}: {
  initial: ClaudeOptions;
  sessionOpen: boolean;
  onSave: (o: ClaudeOptions) => Promise<void>;
  onClose: () => void;
}) {
  const [opts, setOpts] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="ag-new ag-settings"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(opts).then(onClose, (err) => setError(String(err)));
      }}
    >
      <span className="ag-settings-label">Claude</span>
      <select
        value={opts.profile}
        onChange={(e) => setOpts({ ...opts, profile: e.target.value as ClaudeOptions["profile"] })}
        aria-label="Configuración de Claude Code"
        title="Aislada: sin tus plugins, hooks ni skills de usuario; el CLAUDE.md del proyecto sí se carga"
      >
        <option value="isolated">Configuración aislada</option>
        <option value="user">Con mi configuración (plugins, hooks, skills)</option>
      </select>
      <select
        value={opts.allTools ? "all" : "lean"}
        onChange={(e) => setOpts({ ...opts, allTools: e.target.value === "all" })}
        aria-label="Herramientas de Claude Code"
        title="Cada definición de herramienta viaja en cada llamada al modelo. Las esenciales (shell, archivos, búsqueda, tareas, web, plan) son unos 14k tokens; todas, unos 35k. Las herramientas de Rascal siguen en ambos casos."
      >
        <option value="lean">Herramientas esenciales (menos tokens)</option>
        <option value="all">Todas las herramientas (subagentes, notebooks…)</option>
      </select>
      <span className="ag-settings-hint">{error ?? (sessionOpen ? "Vale desde la próxima sesión." : "Vale al abrir la sesión.")}</span>
      <button type="submit" className="tb-btn primary">
        Guardar
      </button>
      <button type="button" className="tb-btn" onClick={onClose}>
        Cerrar
      </button>
    </form>
  );
}

const NUM = new Intl.NumberFormat("es");
const DEC = new Intl.NumberFormat("es", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const USD = new Intl.NumberFormat("es", { style: "currency", currency: "USD", maximumFractionDigits: 4 });

function resetText(w: LimitWindow) {
  if (!w.resetsAt) return "";
  const d = new Date(w.resetsAt * 1000);
  const sameDay = d.toDateString() === new Date().toDateString();
  const when = sameDay
    ? d.toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleString("es", { weekday: "short", hour: "2-digit", minute: "2-digit" });
  return ` · se reinicia ${sameDay ? "a las" : "el"} ${when}`;
}

/** Uso de los límites de la suscripción: ventana de 5 h y semanal. */
function LimitsMeter({ limits }: { limits: Limits }) {
  const part = (name: string, w: LimitWindow | null) =>
    w && (
      <span className={w.percent >= 80 ? "warn" : undefined} title={`${name}: ${w.percent.toFixed(0)} % usado${resetText(w)}`}>
        {name === "Ventana de 5 h" ? "5 h" : "sem"} {Math.round(w.percent)} %
      </span>
    );
  return (
    <span className="ag-usage">
      {part("Ventana de 5 h", limits.fiveHour)}
      {part("Límite semanal", limits.weekly)}
    </span>
  );
}

/** Contexto ocupado en el último turno; el detalle (tokens, duración, coste) va en el título. */
function TurnMeter({ stats, sessionCost }: { stats: TurnStats; sessionCost: number }) {
  const ctx = stats.contextTokens;
  const win = stats.contextWindow;
  const lines = [
    ctx != null && `Memoria ocupada (contexto): ${NUM.format(ctx)} tokens${win ? ` de ${NUM.format(win)}` : ""}. Cerca del 100 %, mejor una conversación nueva.`,
    stats.outputTokens != null && `Salida del turno: ${NUM.format(stats.outputTokens)} tokens`,
    stats.durationMs != null && `Duración: ${DEC.format(stats.durationMs / 1000)} s`,
    stats.costUsd != null && `Coste del turno: ${USD.format(stats.costUsd)} a precio de lista`,
    sessionCost > 0 && `Sesión: ${USD.format(sessionCost)} a precio de lista`,
    "Con suscripción no se cobra: es una referencia del consumo.",
  ].filter(Boolean);
  if (ctx == null) return null;
  const pct = win ? (ctx / win) * 100 : null;
  return (
    <span className={`ag-usage ${pct != null && pct >= 80 ? "warn" : ""}`} title={lines.join("\n")}>
      {/* «Memoria»: lo que el agente tiene presente; al llenarse, conviene una conversación nueva. */}
      Memoria {pct != null ? `${pct < 1 ? DEC.format(pct) : Math.round(pct)} %` : `${NUM.format(Math.round(ctx / 1000))} k`}
    </span>
  );
}

/** Aviso cuando Claude Code no tiene sesión iniciada, con el comando para iniciarla. */
function AccountBar({ account, error, onRecheck }: { account: Account | null; error: string | null; onRecheck: () => void }) {
  const [copied, setCopied] = useState(false);
  if (!error && (!account || account.loggedIn)) return null;
  return (
    <div className="ag-account">
      <ShieldAlert size={13} />
      {error ? (
        <span>No se pudo comprobar la cuenta de Claude Code: {error}</span>
      ) : (
        <span>
          Claude Code no tiene sesión iniciada. En una terminal, ejecuta <code>{account!.loginCommand}</code> y vuelve a comprobar.
        </span>
      )}
      <span className="spacer" />
      {account && (
        <button
          className="tb-btn"
          onClick={() =>
            void navigator.clipboard.writeText(account.loginCommand).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            })
          }
        >
          {copied ? "Copiado" : "Copiar comando"}
        </button>
      )}
      <button className="tb-btn" onClick={onRecheck}>
        Comprobar de nuevo
      </button>
    </div>
  );
}

export function AgentPanel() {
  const projects = useProjectList();
  const project = useCurrentProject((s) => s.id);
  const [draft, setDraft] = useState("");
  // Peticiones enviadas en el proyecto, la más reciente primero: ↑/↓ en el compositor.
  const [history, setHistory] = useState<string[]>([]);
  useEffect(() => setHistory(project ? loadHistory(project) : []), [project]);
  const remember = (text: string) => {
    if (!project) return;
    const next = pushHistory(history, text);
    setHistory(next);
    saveHistory(project, next);
  };
  const [task, setTask] = useState<string | null>(null);
  const readWidth = useReading((s) => s.width);
  const readSize = useReading((s) => s.size);
  const [agentKind, setAgentKind] = useState<AgentKind>(preferredAgent);
  const branches = useBranches(project);
  const [base, setBase] = useState("");
  // La base por defecto es la rama actual del checkout principal.
  useEffect(() => setBase(branches[0] ?? ""), [project, branches[0]]);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  // Peticiones escritas mientras Claude trabaja: se envían al terminar el turno, en orden.
  const [queues, setQueues] = useState<Record<string, string[]>>({});
  const fresh = useAgents((s) => (project ? !!s.fresh[project] : false));
  const pending = useAgents((s) => (project ? s.pending[project] : undefined));
  const session = useAgents((s) => (project ? s.sessions[project] : undefined));
  const error = useAgents((s) => (project ? s.errors[project] : undefined));
  const { start, decide, cancel, stop, review: loadReview, list: listAttempts, select: selectAttempt } = useAgents.getState();
  const [attempts, setAttempts] = useState<Attempt[]>([]);
  const [settings, setSettings] = useState(false);
  const [account, setAccount] = useState<Account | null>(null);
  const [accountError, setAccountError] = useState<string | null>(null);
  const checkAccount = useCallback(() => {
    invoke<Account>("agent_account", { agent: "claude" }).then(
      (a) => {
        setAccount(a);
        setAccountError(null);
      },
      (e) => setAccountError(String(e)),
    );
  }, []);
  // Al volver a la ventana (p. ej. tras `claude auth login` en una terminal) se comprueba de nuevo.
  useEffect(() => {
    checkAccount();
    window.addEventListener("focus", checkAccount);
    return () => window.removeEventListener("focus", checkAccount);
  }, [checkAccount]);
  const [review, setReview] = useState<Review | null>(null);
  const attempt = session?.attempt ?? null;
  const label = attempt ? agentLabel(attempt.agent) : "Agente";

  const [diffPath, setDiffPath] = useState<string | null>(null);
  // La lista de cambios y el diff son de un intento concreto: se descartan al cambiar de intento o proyecto.
  useEffect(() => {
    setReview(null);
    setDiffPath(null);
  }, [attempt?.id, project]);

  // Proyecto actual, para descartar respuestas de un proyecto que ya no se muestra.
  const projectRef = useRef(project);
  projectRef.current = project;
  const refreshAttempts = () => {
    if (!project) return;
    const p = project;
    void listAttempts(p).then((l) => {
      if (projectRef.current === p) setAttempts(l);
    });
  };
  // Se recarga al cambiar de proyecto, de intento o de estado del intento mostrado.
  useEffect(refreshAttempts, [project, attempt?.id, attempt?.state]);

  const toggleReview = async () => {
    if (!project) return;
    if (review) {
      setDiffPath(null);
      return setReview(null);
    }
    setReview(await loadReview(project));
  };
  // Chips de Tarea y Check en la cabecera. El check se despliega solo cuando hay algo que hacer
  // con él (sin sesión: revisar, ejecutar, aprobar, integrar); con la sesión trabajando, plegado.
  // Lo que elija el usuario manda hasta que cambie el intento o su estado.
  const [taskHost, setTaskHost] = useState<HTMLSpanElement | null>(null);
  const [checkHost, setCheckHost] = useState<HTMLSpanElement | null>(null);
  const [taskOpen, setTaskOpen] = useState(false);
  const [checkPref, setCheckPref] = useState<boolean | null>(null);
  useEffect(() => setTaskOpen(false), [project, attempt?.id]);
  useEffect(() => setCheckPref(null), [project, attempt?.id, attempt?.state]);
  const checkOpen = checkPref ?? (!!attempt && attempt.state !== "active");

  const listRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  // Lejos del final (leyendo algo anterior) y si entró contenido desde entonces.
  const [away, setAway] = useState(false);
  const [unseen, setUnseen] = useState(false);
  // Durante el desplazamiento suave de «Ir al final» los eventos de scroll intermedios no
  // cuentan como «el usuario subió».
  const jumping = useRef(false);

  const state = session?.state;
  const items = session?.items ?? [];
  const approvals = session?.approvals ?? [];
  const lastText = items[items.length - 1]?.text.length ?? 0;

  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (stick.current) el.scrollTop = el.scrollHeight;
    else setUnseen(true);
  }, [items.length, lastText, approvals.length]);
  // Otro proyecto: su conversación empieza abajo y sin aviso pendiente.
  useLayoutEffect(() => {
    stick.current = true;
    setAway(false);
    setUnseen(false);
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [project]);

  const toEnd = () => {
    const el = listRef.current;
    if (!el) return;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    jumping.current = !still;
    el.scrollTo({ top: el.scrollHeight, behavior: still ? "auto" : "smooth" });
    stick.current = true;
    setAway(false);
    setUnseen(false);
  };

  // Lectores de pantalla: la lista no anuncia cada fragmento del streaming; esta región dice
  // la respuesta completa al terminar el turno, cada aprobación que llega y los fallos.
  const [announce, setAnnounce] = useState("");
  const turnStart = useRef<number | null>(null);
  const seenApprovals = useRef(approvals.length);
  useEffect(() => {
    const busy = state?.state === "running";
    if (busy && turnStart.current === null) turnStart.current = items.length;
    if (!busy && turnStart.current !== null) {
      const said = items
        .slice(turnStart.current)
        .filter((i) => i.kind === "agent" && i.text.trim())
        .map((i) => i.text.trim())
        .join("\n\n");
      turnStart.current = null;
      if (state?.state === "failed") setAnnounce(`El turno falló: ${state.error}`);
      else if (said) setAnnounce(`${label}: ${said}`);
    }
  }, [state?.state]);
  useEffect(() => {
    const a = approvals[approvals.length - 1];
    if (approvals.length > seenApprovals.current && a) setAnnounce(approvalTitle(agentLabel(attempt?.agent), a));
    seenApprovals.current = approvals.length;
  }, [approvals.length]);
  useEffect(() => {
    turnStart.current = null;
    seenApprovals.current = approvals.length;
    setAnnounce("");
  }, [project]);

  const open = isOpen(state);
  const running = state?.state === "running";
  // Respuestas rápidas a la pregunta con la que acaba el último mensaje del agente, con la sesión
  // lista y nada pendiente. Se descartan por mensaje.
  const [dismissed, setDismissed] = useState<string | null>(null);
  // Tras enviar, hasta que algo se mueva (texto que crece, una acción en curso o una aprobación):
  // «Pensando…» con el tiempo desde la petición.
  const lastUser = [...items].reverse().find((i) => i.kind === "user");
  const thinking = running && !approvals.length && !items.some((i) => i.status === "inProgress");
  const lastItem = items[items.length - 1];
  const lastAgent = lastItem?.kind === "agent" ? lastItem : undefined;
  const replies =
    lastAgent && state?.state === "idle" && !approvals.length && pending === undefined && dismissed !== lastAgent.id && !draft.trim() ? quickReplies(lastAgent.text) : [];
  const canStart = !open && state?.state !== "starting" && state?.state !== "stopping";

  // Modo «intento nuevo»: pedido por el usuario o porque no hay un intento que seguir.
  const newMode = !open && (fresh || !continuable(attempt));
  // Un intento cerrado (o fallido) sigue a la vista con su check, su integración y su
  // conversación hasta que el usuario pida uno nuevo; enviar sí empieza otro.
  const showAttempt = !!attempt && (open || !fresh) && (!newMode || attempt.state === "closed" || attempt.state === "failed");
  const startNew = () => {
    if (!project || open) return;
    useAgents.getState().setFresh(project, true);
    inputRef.current?.focus();
  };

  const savedClaude = { ...CLAUDE_DEFAULTS, ...projects.find((p) => p.id === project)?.claude };
  const usesClaude = (newMode ? agentKind : (attempt?.agent ?? agentKind)) === "claude";
  const usesOpenCode = (newMode ? agentKind : (attempt?.agent ?? agentKind)) === "opencode";
  const savedOpenCode = projects.find((p) => p.id === project)?.opencode ?? {};
  const selection = useModelSelection(usesClaude ? project : null, session, savedClaude);
  const problem = usesClaude ? selection.problem : null;
  const queue = (project && queues[project]) || [];
  // Tarea del intento (o la elegida para el nuevo): si el borrador no dice qué tipo de trabajo es
  // («sigue», vacío), la recomendación de modelo sale de su título y su criterio.
  const taskKey = newMode ? task : (attempt?.task ?? task);
  const [taskText, setTaskText] = useState("");
  useEffect(() => {
    setTaskText("");
    if (!project || !taskKey) return;
    let alive = true;
    invoke<{ tasks: { key: string; title: string; acceptance: string }[] }>("tasks_list", { project }).then(
      (b) => {
        const t = b.tasks.find((x) => x.key === taskKey);
        if (alive && t) setTaskText(`${t.title}\n${t.acceptance}`);
      },
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [project, taskKey]);
  const modelPicker = project ? (
    <ModelPicker
      project={project}
      view={session}
      agent={newMode ? agentKind : ((attempt?.agent as AgentKind | undefined) ?? agentKind)}
      setAgent={setAgentKind}
      fixed={!newMode && !!attempt}
      savedClaude={savedClaude}
      savedOpenCode={savedOpenCode}
      draft={draft}
      taskText={taskText}
      newAttempt={open ? null : startNew}
    />
  ) : null;

  const attachFiles = async () => {
    const root = (!newMode && attempt?.worktree) || projects.find((p) => p.id === project)?.root;
    const { open: pickFiles } = await import("@tauri-apps/plugin-dialog");
    const picked = await pickFiles({ multiple: true, directory: false, defaultPath: root ?? undefined, title: "Adjuntar archivos como contexto" });
    const paths = (Array.isArray(picked) ? picked : picked ? [picked] : []).map((f) => {
      // Dentro del worktree o del proyecto, ruta relativa: es la que Claude ve.
      const norm = f.replace(/\\/g, "/");
      const base = root?.replace(/\\/g, "/").replace(/\/$/, "");
      return base && norm.toLowerCase().startsWith(base.toLowerCase() + "/") ? norm.slice(base.length + 1) : f;
    });
    const have = new Set(attachments.map((a) => (a.kind === "file" ? a.path : "")));
    setAttachments([...attachments, ...paths.filter((p) => !have.has(p)).map((path) => ({ kind: "file" as const, path }))]);
    inputRef.current?.focus();
  };

  // Design → «Enviar a Claude»: el texto se añade al borrador y las capturas se adjuntan.
  const composeAsk = useAgents((s) => (project ? s.composeAsk[project] : undefined));
  useEffect(() => {
    if (!project || !composeAsk) return;
    const ask = useAgents.getState().takeCompose(project);
    if (!ask) return;
    setDraft((d) => (d.trim() ? `${d.trim()}\n\n${ask.text}` : ask.text));
    setAttachments((have) => [
      ...have,
      ...ask.files.filter((f) => !have.some((a) => a.kind === "file" && a.path === f)).map((path) => ({ kind: "file" as const, path })),
    ]);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [project, composeAsk?.at]);

  // Tareas → Empezar: la petición se propone aquí. Con una sesión abierta (o un intento que
  // sigue), en ese intento; si no, en un intento nuevo de la tarea.
  const taskAsk = useAgents((s) => (project ? s.taskAsk[project] : undefined));
  useEffect(() => {
    if (!project || !taskAsk) return;
    const ask = useAgents.getState().takeTaskAsk(project);
    if (!ask) return;
    const here = !ask.fresh && (open || (!fresh && continuable(attempt)));
    if (!here) useAgents.getState().setFresh(project, true);
    // Una tarea nueva en una conversación ya cargada: por defecto, contexto limpio.
    const ctx = session?.lastTurn?.contextTokens ?? 0;
    setCleanContext(here && open && ctx >= CLEAN_FROM ? { on: true, tokens: ctx } : null);
    setTask(here && attempt?.task ? null : ask.task.key);
    setDraft((d) => (d.trim() ? `${d.trim()}\n\n${taskRequest(ask.task)}` : taskRequest(ask.task)));
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [project, taskAsk?.at]);

  // Contexto limpio para una tarea pedida en una sesión que ya relee mucho contexto.
  const [taskClean, setCleanContext] = useState<CleanContext | null>(null);
  // Conversación fría (caché caducada) con mucho contexto: por defecto, contexto limpio.
  const [coldChoice, setColdChoice] = useState<{ at: number; on: boolean } | null>(null);
  const lastActivity = session?.lastActivityMs ?? null;
  const coldCtx = session?.lastTurn?.contextTokens ?? 0;
  const idleMs = lastActivity ? Date.now() - lastActivity : 0;
  const cold =
    !newMode && !running && attempt?.agent === "claude" && (state?.state === "idle" || !!session?.canResume) && coldCtx >= COLD_FROM && idleMs > COLD_AFTER_MS;
  const cleanContext: CleanContext | null =
    taskClean ??
    (cold ? { on: coldChoice?.at === lastActivity ? coldChoice.on : true, tokens: coldCtx, idleMin: Math.round(idleMs / 60_000) } : null);
  const toggleCleanContext = () =>
    taskClean ? setCleanContext((c) => c && { ...c, on: !c.on }) : cleanContext && setColdChoice({ at: lastActivity ?? 0, on: !cleanContext.on });

  const submit = async () => {
    if (!project || (!draft.trim() && !hasPasted(attachments)) || problem) return;
    // Una tarea elegida para el intento en curso: el intento pasa a ser suyo antes de enviar.
    if (!newMode && task && attempt && !attempt.task) {
      try {
        await invoke("attempt_set_task", { project, attempt: attempt.id, task });
      } catch (e) {
        useAgents.setState((s) => ({ errors: { ...s.errors, [project]: String(e) } }));
        return;
      }
    }
    if (!newMode && task) setTask(null);
    const text = withAttachments(draft, attachments, newMode ? null : (attempt?.baseRef ?? null));
    remember(draft);
    // Con un turno en curso, la petición espera en cola.
    if (running) {
      const p = project;
      setQueues((q) => ({ ...q, [p]: [...(q[p] ?? []), text] }));
      setDraft("");
      setAttachments([]);
      return;
    }
    setAttachments([]);
    const opts = { base, task: task ?? undefined, agent: agentKind, newThread: !newMode && !!cleanContext?.on };
    setCleanContext(null);
    if (newMode) {
      try {
        localStorage.setItem(AGENT_KEY, agentKind);
      } catch {
        /* ignorar */
      }
      // `ask` decide por el modo del store: lo alineamos con lo que muestra el compositor.
      useAgents.getState().setFresh(project, true);
    }
    setDraft("");
    const ok = await useAgents.getState().ask(project, text, opts);
    if (ok) {
      if (newMode) setTask(null);
    } else {
      setDraft(useAgents.getState().takePending(project) ?? text);
    }
  };

  // Al terminar el turno sale la siguiente petición de la cola. Si la sesión cae, la cola
  // vuelve al compositor para no perderla.
  useEffect(() => {
    if (!project || !queue.length) return;
    const p = project;
    if (state?.state === "idle") {
      const [next, ...rest] = queue;
      setQueues((q) => ({ ...q, [p]: rest }));
      void useAgents.getState().ask(p, next, { base, agent: agentKind });
    } else if (state?.state === "failed" || state?.state === "stopped" || state?.state === "closed") {
      setQueues((q) => ({ ...q, [p]: [] }));
      setDraft((d) => [d, ...queue].filter((s) => s.trim()).join("\n\n"));
    }
  }, [project, state?.state, queue.length]);

  // Si la sesión no llega a abrirse, la petición vuelve al compositor.
  useEffect(() => {
    if (!project || pending === undefined) return;
    if (state?.state === "failed" || state?.state === "blocked") {
      const back = useAgents.getState().takePending(project);
      if (back !== undefined) setDraft((d) => d || back);
    }
  }, [project, pending, state?.state]);

  const onCancel = () => {
    if (!project) return;
    if (confirm(`Cancelar detiene el turno de ${label} y todos sus comandos; la conversación sigue. ¿Continuar?`))
      void cancel(project);
  };

  return (
    <div className="agent">
      <div className={`ag-head ${canStart && attempt && showAttempt ? "stacked" : ""}`}>
        <div className="ag-head-main">
        <span className="ag-provider" title={attempt?.agent === "claude" && account?.plan ? `Claude Code · plan ${account.plan}` : undefined}>
          {newMode ? agentLabel(agentKind) : label}
        </span>
        <span className={dotClass(state)} />
        <span className="ag-state" title={state?.state === "failed" ? state.error : state?.state === "blocked" ? state.reason : undefined}>
          {stateLabel(state)}
        </span>
        {attempt && showAttempt && (
          <>
            <AttemptPick
              attempt={attempt}
              attempts={attempts}
              locked={!canStart || attempt.state === "checking"}
              onSelect={(id) => project && void selectAttempt(project, id)}
              onRefresh={refreshAttempts}
            />
            {/* Tarea y Check se pintan aquí por portal; su detalle se despliega debajo. */}
            <span className="ag-head-slot" ref={setTaskHost} />
            <span className="ag-head-slot" ref={setCheckHost} />
          </>
        )}
        <span className="spacer" />
        {(session?.limits || session?.lastTurn) && (
          <span className="ag-head-usage">
            {session?.limits && <LimitsMeter limits={session.limits} />}
            {session?.lastTurn && <TurnMeter stats={session.lastTurn} sessionCost={session.sessionCostUsd} />}
          </span>
        )}
        </div>
        <div className="ag-head-actions">
        {attempt && showAttempt && (
          <button
            className={`tb-btn ${review ? "on" : ""}`}
            onClick={() => void toggleReview()}
            aria-expanded={!!review}
            title="Archivos cambiados frente a la base, con la huella del estado revisable"
          >
            <FileDiff size={12} /> Cambios
          </button>
        )}
        {running && (
          <button className="tb-btn" onClick={onCancel} title="Detiene el turno y todos sus procesos">
            <Square size={12} /> Cancelar
          </button>
        )}
        <ReadingMenu />
        <MoreMenu
          items={[
            attempt && showAttempt && attempt.state !== "failed" && attempt.state !== "creating"
              ? { label: "Abrir el intento en VS Code", hint: attempt.worktree, icon: <Code size={13} />, run: () => project && void useAgents.getState().openEditor(project, attempt.id) }
              : null,
            canStart && attempt && attempt.state !== "closed" && !newMode && session?.canResume && state?.state !== "blocked"
              ? { label: "Nueva conversación", hint: "Mismo worktree, sin el contexto anterior", icon: <Plus size={13} />, run: () => project && void start(project, "newThread") }
              : null,
            project ? { label: "Opciones de Claude Code", hint: "Permisos, modelo y herramientas en este proyecto", icon: <SlidersHorizontal size={13} />, run: () => setSettings((v) => !v) } : null,
          ]}
        />
        {canStart ? (
          <>
            <button
              className={`tb-btn ${newMode ? "on" : ""}`}
              disabled={!project}
              title="Empezar en una rama nueva: escribe la petición abajo y envía"
              onClick={startNew}
            >
              <GitBranch size={12} /> Nuevo intento
            </button>
            {attempt && attempt.state !== "closed" && !newMode && (
              <button className="tb-btn" disabled={!project || attempt.state === "checking"} onClick={() => project && void start(project, session?.canResume ? "resume" : "newThread")}>
                <Play size={12} /> {state?.state === "blocked" ? "Reintentar" : session?.canResume ? "Reanudar" : "Abrir sesión"}
              </button>
            )}
          </>
        ) : (
          <button className="tb-btn icon" title="Cerrar la sesión" aria-label="Cerrar la sesión" disabled={!open} onClick={() => project && void stop(project)}>
            <Power size={13} />
          </button>
        )}
        </div>
      </div>

      {(!attempt || attempt.agent === "claude") && <AccountBar account={account} error={accountError} onRecheck={checkAccount} />}
      {settings && project && (
        <ClaudeSettingsForm
          key={project}
          initial={{ ...CLAUDE_DEFAULTS, ...projects.find((p) => p.id === project)?.claude }}
          sessionOpen={open}
          onClose={() => setSettings(false)}
          onSave={async (o) => {
            await setClaudeOptions(project, o);
          }}
        />
      )}
      {attempt && showAttempt && review && (
        <ReviewList review={review} openFile={diffPath} onOpenFile={(p) => setDiffPath((cur) => (cur === p ? null : p))} />
      )}
      {attempt?.task && project && showAttempt && (
        <TaskStrip project={project} taskKey={attempt.task} chipHost={taskHost} open={taskOpen} onToggle={() => setTaskOpen((v) => !v)} />
      )}
      {attempt && project && showAttempt && (
        <CheckBar project={project} attempt={attempt} chipHost={checkHost} open={checkOpen} onToggle={() => setCheckPref(!checkOpen)} />
      )}

      {diffPath && project && (
        <Suspense fallback={<div className="ag-diff" />}>
          <DiffViewer key={`${project}:${diffPath}`} project={project} path={diffPath} onClose={() => setDiffPath(null)} />
        </Suspense>
      )}
      <div className="ag-list-wrap" hidden={!!diffPath}>
      <div
        className="ag-list"
        role="log"
        aria-live="off"
        aria-label="Conversación"
        style={readingStyle(readWidth, readSize)}
        ref={listRef}
        onWheel={() => (jumping.current = false)}
        onPointerDown={() => (jumping.current = false)}
        onScroll={(e) => {
          const el = e.currentTarget;
          const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
          if (jumping.current) {
            // Si entró contenido durante el viaje, sigue hasta el final nuevo.
            if (atEnd) jumping.current = false;
            return;
          }
          stick.current = atEnd;
          setAway(!stick.current);
          if (stick.current) setUnseen(false);
        }}
      >
        {(items.length === 0 || !showAttempt) && pending === undefined && (
          <StartView
            project={project}
            projectName={projects.find((p) => p.id === project)?.name ?? "este proyecto"}
            newMode={newMode}
            base={base}
            agent={agentKind}
            attempt={attempt}
            blocked={state?.state === "blocked" && !newMode ? state.reason : null}
            onPickTask={(t) => {
              setTask(t.key);
              setDraft(taskRequest(t));
              inputRef.current?.focus();
            }}
          />
        )}
        {showAttempt &&
          rowsOf(items, !running).map((r) =>
            r.kind === "item" ? (
              <ItemRow key={r.item.id} item={r.item} root={attempt?.worktree} />
            ) : r.kind === "tools" ? (
              <ToolLine key={`g:${r.items[0].id}`} items={r.items}>
                {r.items.map((i) => (
                  <ItemRow key={i.id} item={i} root={attempt?.worktree} />
                ))}
              </ToolLine>
            ) : r.kind === "todos" ? (
              <TodoCard key={r.item.id} todos={r.item.todos ?? []} />
            ) : (
              <ChangesCard
                key={r.key}
                files={r.files}
                onReview={attempt && !review ? () => void toggleReview() : null}
                onOpenFile={attempt ? (p) => setDiffPath(relative(p, attempt.worktree)) : null}
              />
            ),
          )}
        {showAttempt && thinking && <Thinking since={lastUser} />}
        {showAttempt && replies.length > 0 && (
          <QuickReplies
            options={replies}
            onPick={(t) => {
              setDraft(t);
              requestAnimationFrame(() => inputRef.current?.focus());
            }}
            onDismiss={() => setDismissed(lastAgent?.id ?? null)}
          />
        )}
        {pending !== undefined && (
          <>
            <div className="ag-msg from-user pending">{pending.trim()}</div>
            <div className="ag-notice">{state?.state === "starting" ? "Abriendo la sesión…" : "Preparando el intento…"}</div>
          </>
        )}
        {showAttempt && approvals.map((a) => (
          <ApprovalCard key={a.requestId} approval={a} agent={attempt?.agent} onDecide={(d) => project && void decide(project, a.requestId, d)} />
        ))}
        {state?.state === "failed" && <div className="ag-notice bad">{state.error}</div>}
      </div>
        {away && (
          <button type="button" className={`ag-jump ${unseen ? "unseen" : ""}`} onClick={toEnd} title="Ir al final de la conversación" aria-label={unseen ? "Contenido nuevo: ir al final" : "Ir al final"}>
            <ArrowDown size={13} />
            {unseen ? "Contenido nuevo" : "Ir al final"}
          </button>
        )}
      </div>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announce}
      </div>

      {error && <div className="ag-error">{error}</div>}
      <Composer
        view={session}
        label={label}
        newMode={newMode}
        canNew={!open}
        draft={draft}
        setDraft={setDraft}
        task={task}
        clearTask={() => setTask(null)}
        cleanContext={cleanContext}
        toggleCleanContext={toggleCleanContext}
        base={base}
        setBase={setBase}
        branches={branches}
        agent={agentKind}
        setAgent={setAgentKind}
        onNew={startNew}
        onFollow={fresh && continuable(attempt) && project ? () => useAgents.getState().setFresh(project, false) : null}
        onSend={() => void submit()}
        inputRef={inputRef}
        attachments={attachments}
        setAttachments={setAttachments}
        onAttachFiles={() => void attachFiles()}
        queue={queue}
        clearQueue={() => project && setQueues((q) => ({ ...q, [project]: [] }))}
        problem={problem}
        history={history}
        controls={
          project && usesClaude ? (
            <SessionPickers project={project} view={session} saved={savedClaude} modelPicker={modelPicker} />
          ) : project && usesOpenCode ? (
            <OpenCodePickers project={project} view={session} saved={savedOpenCode} modelPicker={modelPicker} />
          ) : null
        }
      />
    </div>
  );
}
