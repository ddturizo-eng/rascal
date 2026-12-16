import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { FileDiff, FilePen, GitBranch, Play, Plus, Power, SendHorizontal, ShieldAlert, Sparkles, Square, TerminalSquare } from "lucide-react";
import { listProjects, type Project } from "../projects";
import { isOpen, stateLabel, useAgents, type AgentState, type Approval, type Attempt, type Item, type Review } from "./store";

const PROJECT_KEY = "rascal.agent.project";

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

function ItemRow({ item }: { item: Item }) {
  if (item.kind === "user") return <div className="ag-msg from-user">{item.text.trim()}</div>;
  if (item.kind === "agent") return <div className="ag-msg from-agent">{item.text.trim() || "…"}</div>;
  if (item.kind === "notice") return <div className="ag-notice">{item.text}</div>;
  const running = item.status === "inProgress";
  const failed =
    ["failed", "declined", "unconfirmed"].includes(item.status) || (item.exitCode != null && item.exitCode !== 0);
  const Icon = item.kind === "command" ? TerminalSquare : FilePen;
  return (
    <details className={`ag-tool ${failed ? "bad" : ""}`} open={running}>
      <summary>
        <Icon size={13} />
        <code>{item.kind === "command" ? item.command : "Cambios de archivos"}</code>
        <span className="ag-tool-state">
          {running ? "en curso" : item.exitCode != null ? `código ${item.exitCode}` : (TOOL_STATUS[item.status] ?? item.status)}
        </span>
      </summary>
      {item.text && <pre>{item.text}</pre>}
    </details>
  );
}

function ApprovalCard({ approval, onDecide }: { approval: Approval; onDecide: (d: string) => void }) {
  return (
    <div className={`ag-approval ${approval.outsideSandbox ? "warn" : ""}`}>
      <div className="ag-approval-title">
        <ShieldAlert size={14} />
        {approval.kind === "command" ? "Codex pide ejecutar un comando" : "Codex pide cambiar archivos"}
      </div>
      {approval.reason && <div className="ag-approval-reason">{approval.reason}</div>}
      {approval.command && <pre>{approval.command}</pre>}
      {approval.cwd && <div className="ag-approval-cwd">en {approval.cwd}</div>}
      {approval.outsideSandbox && (
        <div className="ag-approval-warn">
          Correrá fuera del sandbox, con acceso a tu equipo y a la red. Windows no lo deja dentro del grupo de
          procesos: Rascal lo rastrea aparte para poder detenerlo al cancelar.
        </div>
      )}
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

const ATTEMPT_STATE: Record<Attempt["state"], string> = {
  creating: "creando",
  ready: "listo",
  active: "en uso",
  stopped: "libre",
  blocked: "bloqueado",
  failed: "error",
};

const CHANGE_MARK: Record<Review["files"][number]["kind"], string> = {
  added: "A",
  modified: "M",
  deleted: "D",
  other: "T",
  untracked: "N",
};

/** Barra del intento: rama, base y estado del worktree, con la lista de cambios a pedido. */
function AttemptBar({ attempt, review, onReview }: { attempt: Attempt; review: Review | null; onReview: () => void }) {
  return (
    <div className="ag-attempt">
      <div className="ag-attempt-row" title={attempt.worktree}>
        <GitBranch size={12} />
        <b>{attempt.name}</b>
        <code>{attempt.branch}</code>
        <span className="ag-attempt-base">
          desde {attempt.baseRef} · {attempt.baseCommit.slice(0, 7)}
        </span>
        <span className={`ag-attempt-state s-${attempt.state}`}>{ATTEMPT_STATE[attempt.state]}</span>
        <span className="spacer" />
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
              <div key={f.path} className={`ag-review-file k-${f.kind}`}>
                <span className="mark">{CHANGE_MARK[f.kind]}</span>
                <code>{f.path}</code>
                {f.binary && <span className="ag-attempt-base">binario</span>}
              </div>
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

/** Formulario breve para un intento nuevo: tarea y base opcionales. */
function NewAttemptForm({ onCreate, onClose }: { onCreate: (task: string, base: string) => void; onClose: () => void }) {
  const [task, setTask] = useState("");
  const [base, setBase] = useState("");
  return (
    <form
      className="ag-new"
      onSubmit={(e) => {
        e.preventDefault();
        onCreate(task.trim(), base.trim());
      }}
    >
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

export function AgentPanel() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [project, setProject] = useState<string | null>(() => {
    try {
      return localStorage.getItem(PROJECT_KEY);
    } catch {
      return null;
    }
  });
  const [draft, setDraft] = useState("");
  const session = useAgents((s) => (project ? s.sessions[project] : undefined));
  const error = useAgents((s) => (project ? s.errors[project] : undefined));
  const { start, send, decide, cancel, stop, review: loadReview } = useAgents.getState();
  const [creating, setCreating] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  const attempt = session?.attempt ?? null;

  // La lista de cambios es de un intento concreto: se descarta al cambiar de intento o proyecto.
  useEffect(() => setReview(null), [attempt?.id, project]);

  const toggleReview = async () => {
    if (!project) return;
    if (review) return setReview(null);
    setReview(await loadReview(project));
  };
  const listRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    void listProjects().then((ps) => {
      setProjects(ps);
      setProject((cur) => (cur && ps.some((p) => p.id === cur) ? cur : (ps[0]?.id ?? null)));
    });
  }, []);

  const pick = (id: string) => {
    setProject(id);
    try {
      localStorage.setItem(PROJECT_KEY, id);
    } catch {
      /* ignorar */
    }
  };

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
    if (confirm("Cancelar detiene a Codex y todos sus comandos, y después reanuda la conversación. ¿Continuar?"))
      void cancel(project);
  };

  return (
    <div className="agent">
      <div className="ag-head">
        <select value={project ?? ""} onChange={(e) => pick(e.target.value)} aria-label="Proyecto">
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <span className="ag-provider">Codex</span>
        <span className={dotClass(state)} />
        <span className="ag-state" title={state?.state === "failed" ? state.error : state?.state === "blocked" ? state.reason : undefined}>
          {stateLabel(state)}
        </span>
        {session?.usagePercent != null && (
          <span className="ag-usage" title="Uso de la ventana de 5 h de la suscripción">
            {Math.round(session.usagePercent)} % · 5 h
          </span>
        )}
        <span className="spacer" />
        {running && (
          <button className="tb-btn" onClick={onCancel} title="Detiene el turno y todos sus procesos">
            <Square size={12} /> Cancelar
          </button>
        )}
        {canStart ? (
          <>
            <button className="tb-btn" disabled={!project} title="Worktree y rama nuevos desde una base" onClick={() => setCreating((c) => !c)}>
              <GitBranch size={12} /> Nuevo intento
            </button>
            {attempt && session?.canResume && state?.state !== "blocked" && (
              <button className="tb-btn" title="Mismo worktree, conversación sin el contexto anterior" onClick={() => project && void start(project, "newThread")}>
                <Plus size={12} /> Nueva conversación
              </button>
            )}
            {attempt && (
              <button className="tb-btn" disabled={!project} onClick={() => project && void start(project, session?.canResume ? "resume" : "newThread")}>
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

      {creating && canStart && project && (
        <NewAttemptForm
          onClose={() => setCreating(false)}
          onCreate={(task, base) => {
            setCreating(false);
            void start(project, "newAttempt", task || undefined, base || undefined);
          }}
        />
      )}
      {attempt && <AttemptBar attempt={attempt} review={review} onReview={() => void toggleReview()} />}

      <div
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
                ? "Abre una sesión para seguir trabajando con Codex en este intento. Usa tu cuenta de ChatGPT."
                : "Crea un intento: Codex trabajará en un worktree y una rama propios, sin tocar tu carpeta del proyecto."}
          </div>
        )}
        {items.map((i) => (
          <ItemRow key={i.id} item={i} />
        ))}
        {approvals.map((a) => (
          <ApprovalCard key={a.requestId} approval={a} onDecide={(d) => project && void decide(project, a.requestId, d)} />
        ))}
        {state?.state === "failed" && <div className="ag-notice bad">{state.error}</div>}
      </div>

      {error && <div className="ag-error">{error}</div>}
      <div className="ag-compose">
        <textarea
          value={draft}
          placeholder={open ? (running ? "Codex está trabajando…" : "Pide algo a Codex (Enter envía, Mayús+Enter salta de línea)") : "Abre una sesión primero"}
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
