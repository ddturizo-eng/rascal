import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AgentMarkdown } from "./Markdown";
import { invoke } from "@tauri-apps/api/core";
import { Code, FileDiff, FilePen, GitBranch, Play, Plus, Power, SendHorizontal, ShieldAlert, SlidersHorizontal, Sparkles, Square, TerminalSquare, Wrench } from "lucide-react";
import { CLAUDE_DEFAULTS, setClaudeOptions, useCurrentProject, useProjectList, type ClaudeOptions } from "../projects";
import { CheckBar } from "./CheckBar";
import {
  AGENT_LABEL,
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

const AGENT_KEY = "rascal.agent.kind";
// CodeMirror solo se carga al abrir el primer diff.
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

function ItemRow({ item, root }: { item: Item; root?: string }) {
  if (item.kind === "user") return <div className="ag-msg from-user">{item.text.trim()}</div>;
  if (item.kind === "agent")
    return <div className="ag-msg from-agent md">{item.text.trim() ? <AgentMarkdown text={item.text.trim()} /> : "…"}</div>;
  if (item.kind === "notice") return <div className="ag-notice">{item.text}</div>;
  const running = item.status === "inProgress";
  const failed =
    ["failed", "declined", "unconfirmed"].includes(item.status) || (item.exitCode != null && item.exitCode !== 0);
  const Icon = item.kind === "command" ? TerminalSquare : item.kind === "tool" ? Wrench : FilePen;
  return (
    <details className={`ag-tool ${failed ? "bad" : ""}`} open={running}>
      <summary>
        <Icon size={13} />
        <code title={item.kind === "fileChange" ? item.text : undefined}>
          {item.kind === "fileChange" ? relative(item.text.split("\n")[0], root) || "Cambios de archivos" : item.command}
        </code>
        <span className="ag-tool-state">
          {running ? "en curso" : item.exitCode != null ? `código ${item.exitCode}` : (TOOL_STATUS[item.status] ?? item.status)}
        </span>
      </summary>
      {item.text && item.kind !== "fileChange" && <pre>{item.text}</pre>}
    </details>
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
        (agent === "claude" ? (
          <div className="ag-approval-warn">
            Claude Code no tiene sandbox en Windows: el comando correrá con tus permisos, con acceso a tu equipo y a la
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

/** Barra del intento: selector, rama, base y estado del worktree, con la lista de cambios a pedido. */
function AttemptBar({
  attempt,
  attempts,
  locked,
  review,
  openFile,
  onReview,
  onSelect,
  onRefresh,
  onOpenFile,
  onOpenEditor,
}: {
  attempt: Attempt;
  attempts: Attempt[];
  /** Hay sesión abierta: no se cambia de intento hasta cerrarla. */
  locked: boolean;
  review: Review | null;
  /** Archivo abierto en el visor de diff. */
  openFile: string | null;
  onReview: () => void;
  onSelect: (id: number) => void;
  onRefresh: () => void;
  onOpenFile: (path: string) => void;
  onOpenEditor: () => void;
}) {
  // La lista puede ir por detrás de la vista (intento recién creado): el actual siempre está.
  const options = attempts.some((a) => a.id === attempt.id) ? attempts : [attempt, ...attempts];
  return (
    <div className="ag-attempt">
      <div className="ag-attempt-row" title={attempt.worktree}>
        <GitBranch size={12} />
        <select
          className="ag-attempt-pick"
          value={attempt.id}
          disabled={locked}
          aria-label="Intento"
          title={locked ? "Cierra la sesión o espera al check para cambiar de intento" : "Cambiar de intento"}
          onFocus={onRefresh}
          onChange={(e) => onSelect(Number(e.target.value))}
        >
          {options.map((a) => (
            <option key={a.id} value={a.id} disabled={!selectable(a)}>
              {a.name}
              {a.task ? ` · ${a.task}` : ""} · {ATTEMPT_STATE[a.state]}
            </option>
          ))}
        </select>
        <code>{attempt.branch}</code>
        <span className="ag-attempt-base">
          desde {attempt.baseRef} · {attempt.baseCommit.slice(0, 7)}
        </span>
        <span className={`ag-attempt-state s-${attempt.state}`}>{ATTEMPT_STATE[attempt.state]}</span>
        <span className="spacer" />
        {attempt.state !== "failed" && attempt.state !== "creating" && (
          <button
            className="tb-btn icon"
            onClick={onOpenEditor}
            aria-label="Abrir el intento en VS Code"
            title={`Abrir el worktree del intento en VS Code: ${attempt.worktree}`}
          >
            <Code size={14} />
          </button>
        )}
        <button className="tb-btn" onClick={onReview} title="Archivos cambiados frente a la base, con la huella del estado revisable">
          <FileDiff size={12} /> Cambios
        </button>
      </div>
      {review && (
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
      )}
    </div>
  );
}

/** Formulario breve para un intento nuevo: agente, tarea y base opcionales. */
function NewAttemptForm({ onCreate, onClose }: { onCreate: (task: string, base: string, agent: AgentKind) => void; onClose: () => void }) {
  const [task, setTask] = useState("");
  const [base, setBase] = useState("");
  const [agent, setAgent] = useState<AgentKind>(() => {
    try {
      return localStorage.getItem(AGENT_KEY) === "codex" ? "codex" : "claude";
    } catch {
      return "claude";
    }
  });
  return (
    <form
      className="ag-new"
      onSubmit={(e) => {
        e.preventDefault();
        try {
          localStorage.setItem(AGENT_KEY, agent);
        } catch {
          /* ignorar */
        }
        onCreate(task.trim(), base.trim(), agent);
      }}
    >
      <select value={agent} onChange={(e) => setAgent(e.target.value as AgentKind)} aria-label="Agente" title="El agente queda fijo para este intento">
        {(Object.keys(AGENT_LABEL) as AgentKind[]).map((k) => (
          <option key={k} value={k}>
            {AGENT_LABEL[k]}
          </option>
        ))}
      </select>
      <input autoFocus placeholder="Tarea (opcional, p. ej. AVE-124)" value={task} onChange={(e) => setTask(e.target.value)} />
      <input placeholder="Base (HEAD)" value={base} onChange={(e) => setBase(e.target.value)} />
      <button className="tb-btn primary" type="submit">
        <Sparkles size={12} /> Crear y abrir
      </button>
      <button className="tb-btn" type="button" onClick={onClose}>
        Cerrar
      </button>
    </form>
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
        value={opts.permissionMode}
        onChange={(e) => setOpts({ ...opts, permissionMode: e.target.value as ClaudeOptions["permissionMode"] })}
        aria-label="Permisos de Claude Code"
        title="Los comandos siempre piden permiso: en Windows no hay sandbox"
      >
        <option value="default">Pedir permiso para todo</option>
        <option value="acceptEdits">Editar sin preguntar, comandos sí</option>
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
    ctx != null && `Contexto: ${NUM.format(ctx)} tokens${win ? ` de ${NUM.format(win)}` : ""}`,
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
      ctx {pct != null ? `${pct < 1 ? DEC.format(pct) : Math.round(pct)} %` : `${NUM.format(Math.round(ctx / 1000))} k`}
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
  const session = useAgents((s) => (project ? s.sessions[project] : undefined));
  const error = useAgents((s) => (project ? s.errors[project] : undefined));
  const { start, send, decide, cancel, stop, review: loadReview, list: listAttempts, select: selectAttempt } = useAgents.getState();
  const [attempts, setAttempts] = useState<Attempt[]>([]);
  const [creating, setCreating] = useState(false);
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
  const listRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);


  const state = session?.state;
  const items = session?.items ?? [];
  const approvals = session?.approvals ?? [];
  const lastText = items[items.length - 1]?.text.length ?? 0;

  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items.length, lastText, approvals.length, project]);

  const open = isOpen(state);
  const running = state?.state === "running";
  const canStart = !open && state?.state !== "starting" && state?.state !== "stopping";

  const submit = async () => {
    if (!project || !draft.trim() || state?.state !== "idle") return;
    if (await send(project, draft)) setDraft("");
  };

  const onCancel = () => {
    if (!project) return;
    if (confirm(`Cancelar detiene el turno de ${label} y todos sus comandos; la conversación sigue. ¿Continuar?`))
      void cancel(project);
  };

  return (
    <div className="agent">
      <div className="ag-head">
        <span className="ag-provider" title={attempt?.agent === "claude" && account?.plan ? `Claude Code · plan ${account.plan}` : undefined}>
          {label}
        </span>
        <span className={dotClass(state)} />
        <span className="ag-state" title={state?.state === "failed" ? state.error : state?.state === "blocked" ? state.reason : undefined}>
          {stateLabel(state)}
        </span>
        {session?.limits && <LimitsMeter limits={session.limits} />}
        {session?.lastTurn && <TurnMeter stats={session.lastTurn} sessionCost={session.sessionCostUsd} />}
        <span className="spacer" />
        {running && (
          <button className="tb-btn" onClick={onCancel} title="Detiene el turno y todos sus procesos">
            <Square size={12} /> Cancelar
          </button>
        )}
        <button
          className={`tb-btn icon ${settings ? "on" : ""}`}
          disabled={!project}
          title="Opciones de Claude Code en este proyecto"
          aria-label="Opciones de Claude Code"
          onClick={() => {
            setSettings((v) => !v);
            setCreating(false);
          }}
        >
          <SlidersHorizontal size={13} />
        </button>
        {canStart ? (
          <>
            <button
              className="tb-btn"
              disabled={!project}
              title="Worktree y rama nuevos desde una base"
              onClick={() => {
                setCreating((c) => !c);
                setSettings(false);
              }}
            >
              <GitBranch size={12} /> Nuevo intento
            </button>
            {attempt && attempt.state !== "closed" && session?.canResume && state?.state !== "blocked" && (
              <button className="tb-btn" title="Mismo worktree, conversación sin el contexto anterior" onClick={() => project && void start(project, "newThread")}>
                <Plus size={12} /> Nueva conversación
              </button>
            )}
            {attempt && attempt.state !== "closed" && (
              <button className="tb-btn" disabled={!project || attempt.state === "checking"} onClick={() => project && void start(project, session?.canResume ? "resume" : "newThread")}>
                <Play size={12} /> {state?.state === "blocked" ? "Reintentar" : session?.canResume ? "Reanudar" : "Abrir sesión"}
              </button>
            )}
          </>
        ) : (
          <button className="tb-btn icon" title="Cerrar la sesión" disabled={!open} onClick={() => project && void stop(project)}>
            <Power size={13} />
          </button>
        )}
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
      {creating && canStart && project && (
        <NewAttemptForm
          onClose={() => setCreating(false)}
          onCreate={(task, base, agent) => {
            setCreating(false);
            void start(project, "newAttempt", task || undefined, base || undefined, agent);
          }}
        />
      )}
      {attempt && (
        <AttemptBar
          attempt={attempt}
          attempts={attempts}
          locked={!canStart || attempt.state === "checking"}
          review={review}
          openFile={diffPath}
          onOpenFile={(p) => setDiffPath((cur) => (cur === p ? null : p))}
          onReview={() => void toggleReview()}
          onSelect={(id) => project && void selectAttempt(project, id)}
          onRefresh={refreshAttempts}
          onOpenEditor={() => project && void useAgents.getState().openEditor(project, attempt.id)}
        />
      )}
      {attempt && project && <CheckBar project={project} attempt={attempt} />}

      {diffPath && project && (
        <Suspense fallback={<div className="ag-diff" />}>
          <DiffViewer key={`${project}:${diffPath}`} project={project} path={diffPath} onClose={() => setDiffPath(null)} />
        </Suspense>
      )}
      <div
        hidden={!!diffPath}
        className="ag-list"
        ref={listRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
        }}
      >
        {items.length === 0 && (
          <div className="svc-empty">
            {state?.state === "blocked"
              ? state.reason
              : attempt
                ? `Abre una sesión para seguir trabajando con ${label} en este intento. Usa tu suscripción (${attempt.agent === "claude" ? "claude.ai" : "ChatGPT"}).`
                : "Crea un intento: el agente trabajará en un worktree y una rama propios, sin tocar tu carpeta del proyecto."}
          </div>
        )}
        {items.map((i) => (
          <ItemRow key={i.id} item={i} root={attempt?.worktree} />
        ))}
        {approvals.map((a) => (
          <ApprovalCard key={a.requestId} approval={a} agent={attempt?.agent} onDecide={(d) => project && void decide(project, a.requestId, d)} />
        ))}
        {state?.state === "failed" && <div className="ag-notice bad">{state.error}</div>}
      </div>

      {error && <div className="ag-error">{error}</div>}
      <div className="ag-compose">
        <textarea
          value={draft}
          placeholder={open ? (running ? `${label} está trabajando…` : `Pide algo a ${label} (Enter envía, Mayús+Enter salta de línea)`) : "Abre una sesión primero"}
          disabled={!open}
          rows={2}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void submit();
            }
          }}
        />
        <button className="tb-btn icon" title="Enviar" disabled={state?.state !== "idle" || !draft.trim()} onClick={() => void submit()}>
          <SendHorizontal size={14} />
        </button>
      </div>
    </div>
  );
}
