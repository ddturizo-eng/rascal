import { invoke } from "@tauri-apps/api/core";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, FileDiff, GitBranch, MessageSquareText, RefreshCw, Send, X } from "lucide-react";
import { useCurrentProject } from "../projects";
import { openPanel } from "../panels";
import { CheckBar } from "./CheckBar";
import { ATTEMPT_STATE } from "./AgentPanel";
import { useAgents, type AgentKind, type Review } from "./store";
import {
  changeRequest,
  contentId,
  diffStats,
  loadComments,
  loadSeen,
  saveComments,
  saveSeen,
  sortComments,
  where,
  type ReviewComment,
} from "./review";

const DiffViewer = lazy(() => import("./DiffViewer").then((m) => ({ default: m.DiffViewer })));

const MARK: Record<Review["files"][number]["kind"], string> = { added: "A", modified: "M", deleted: "D", other: "?", untracked: "U" };
const KIND: Record<Review["files"][number]["kind"], string> = {
  added: "nuevo",
  modified: "modificado",
  deleted: "borrado",
  other: "otro cambio",
  untracked: "sin seguimiento",
};

/** Comentario que se está escribiendo: en una línea o en el archivo entero. */
interface Draft {
  path: string;
  line: number | null;
  code: string;
  text: string;
}

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

function splitPath(p: string) {
  const i = p.lastIndexOf("/");
  return i < 0 ? { dir: "", name: p } : { dir: p.slice(0, i + 1), name: p.slice(i + 1) };
}

/**
 * Panel Revisión: lo que cambió el intento, archivo por archivo, con su check y el veredicto.
 * Las líneas se comentan en el diff y «Pedir cambios» se los manda al agente en un turno.
 */
export function ReviewPanel() {
  const project = useCurrentProject((s) => s.id);
  const session = useAgents((s) => (project ? s.sessions[project] : undefined));
  const attempt = session?.attempt ?? null;
  const agentState = session?.state.state;
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [file, setFile] = useState<string | null>(null);
  const [comments, setComments] = useState<ReviewComment[]>([]);
  const [seen, setSeen] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState<Draft | null>(null);
  const [asking, setAsking] = useState(false);
  const [general, setGeneral] = useState("");
  const [sending, setSending] = useState(false);
  const draftRef = useRef<HTMLTextAreaElement>(null);

  const key = project && attempt ? `${project}:${attempt.id}` : null;
  const keyRef = useRef(key);
  keyRef.current = key;

  const load = useCallback(async () => {
    if (!project || !attempt) return;
    const k = `${project}:${attempt.id}`;
    setLoading(true);
    try {
      const r = await invoke<Review>("attempt_review", { project });
      if (keyRef.current === k) {
        setReview(r);
        setError(null);
      }
    } catch (e) {
      if (keyRef.current === k) setError(String(e));
    } finally {
      if (keyRef.current === k) setLoading(false);
    }
  }, [project, attempt?.id]);

  // Otro intento: se empieza de cero con sus comentarios y lo visto guardados.
  useEffect(() => {
    setReview(null);
    setError(null);
    setFile(null);
    setDraft(null);
    setAsking(false);
    setGeneral("");
    setComments(project && attempt ? loadComments(project, attempt.id) : []);
    setSeen(project && attempt ? loadSeen(project, attempt.id) : {});
  }, [key]);
  // Se recarga al cambiar el intento o su estado y cuando el agente termina un turno.
  useEffect(() => void load(), [load, attempt?.state, attempt?.updatedAt, agentState === "running"]);

  const files = review?.files ?? [];
  const stats = useMemo(
    () => diffStats(review?.diff ?? "", files.filter((f) => f.kind === "untracked").map((f) => f.path)),
    [review?.diff],
  );
  const totals = useMemo(
    () => Object.values(stats).reduce((t, s) => ({ add: t.add + s.add, del: t.del + s.del }), { add: 0, del: 0 }),
    [stats],
  );
  // El primer archivo se abre solo; si el elegido desaparece, el primero que quede.
  useEffect(() => {
    if (!files.length) return setFile(null);
    if (!file || !files.some((f) => f.path === file)) setFile(files[0].path);
  }, [review]);

  const setAndSaveComments = (list: ReviewComment[]) => {
    setComments(list);
    if (project && attempt) saveComments(project, attempt.id, list);
  };
  const isSeen = (f: Review["files"][number]) => seen[f.path] === contentId(f);
  const toggleSeen = (f: Review["files"][number]) => {
    const next = { ...seen };
    if (isSeen(f)) delete next[f.path];
    else next[f.path] = contentId(f);
    setSeen(next);
    if (project && attempt) saveSeen(project, attempt.id, next);
  };
  const seenCount = files.filter(isSeen).length;

  const startDraft = (d: Omit<Draft, "text">) => {
    const prev = comments.find((c) => c.path === d.path && c.line === d.line);
    setDraft({ ...d, text: prev?.text ?? "" });
    requestAnimationFrame(() => draftRef.current?.focus());
  };
  const saveDraft = () => {
    if (!draft) return;
    const rest = comments.filter((c) => !(c.path === draft.path && c.line === draft.line));
    const text = draft.text.trim();
    setAndSaveComments(text ? [...rest, { id: newId(), path: draft.path, line: draft.line, code: draft.code, text }] : rest);
    setDraft(null);
  };

  const fileComments = comments.filter((c) => c.path === file);
  const notes = fileComments.filter((c) => c.line != null).map((c) => ({ id: c.id, line: c.line as number, text: c.text }));

  // Pedir cambios: el agente recibe los comentarios en un turno del mismo intento.
  const running = agentState === "running" || agentState === "starting" || agentState === "stopping";
  const reqBlocker = !attempt
    ? "No hay intento"
    : attempt.state === "closed" || attempt.state === "failed" || attempt.state === "creating"
      ? "El intento ya no admite cambios: empieza uno nuevo desde Sesión"
      : attempt.state === "checking"
        ? "Espera a que termine el check"
        : running
          ? "El agente está trabajando: espera a que termine el turno"
          : null;
  const canSend = !reqBlocker && !sending && (comments.some((c) => c.text.trim()) || !!general.trim());
  const sendRequest = async () => {
    if (!project || !attempt || !canSend) return;
    setSending(true);
    const text = changeRequest(comments, general);
    useAgents.getState().setFresh(project, false);
    const ok = await useAgents.getState().ask(project, text, { base: "", agent: attempt.agent as AgentKind });
    setSending(false);
    if (!ok) return setError(useAgents.getState().errors[project] ?? "No se pudo enviar la petición al agente.");
    setAndSaveComments([]);
    setGeneral("");
    setAsking(false);
    openPanel("session");
  };

  if (!project) return <div className="rv-empty">Elige un proyecto para revisar sus intentos.</div>;
  if (!attempt)
    return (
      <div className="rv-empty">
        <FileDiff size={18} />
        <b>Nada que revisar todavía</b>
        <span>Cuando el agente trabaje en un intento, aquí verás sus cambios, el check y el botón para aprobarlos.</span>
        <button className="tb-btn" onClick={() => openPanel("session")}>
          Ir a Sesión
        </button>
      </div>
    );

  const current = files.find((f) => f.path === file) ?? null;
  const count = comments.filter((c) => c.text.trim()).length;

  return (
    <div className="rv">
      <div className="rv-head">
        <span className="rv-attempt" title={`Rama ${attempt.branch}, desde ${attempt.baseRef} · ${attempt.baseCommit.slice(0, 7)}\nWorktree: ${attempt.worktree}`}>
          <GitBranch size={12} />
          <b>{attempt.name}</b>
          {attempt.task && <span className="ag-attempt-base">{attempt.task}</span>}
        </span>
        <span className={`ag-attempt-state s-${attempt.state}`}>{ATTEMPT_STATE[attempt.state]}</span>
        {review && (
          <span className="rv-totals" aria-label={`${files.length} archivos, ${totals.add} líneas añadidas y ${totals.del} quitadas`}>
            {files.length} {files.length === 1 ? "archivo" : "archivos"} <span className="rv-add">+{totals.add}</span> <span className="rv-del">−{totals.del}</span>
          </span>
        )}
        {review && (
          <code className="ag-attempt-base" title={`Huella de lo que se revisa: ${review.fingerprint}`}>
            huella {review.fingerprint.slice(0, 12)}
          </code>
        )}
        <span className="spacer" />
        <button className="tb-btn icon" title="Volver a leer los cambios" aria-label="Volver a leer los cambios" disabled={loading} onClick={() => void load()}>
          <RefreshCw size={13} />
        </button>
        <button
          className={`tb-btn ${asking ? "on" : ""}`}
          aria-expanded={asking}
          title={reqBlocker ?? "Mandar los comentarios al agente para que los resuelva en este intento"}
          disabled={attempt.state === "closed"}
          onClick={() => setAsking((v) => !v)}
        >
          <MessageSquareText size={12} /> Pedir cambios{count ? ` (${count})` : ""}
        </button>
      </div>

      <CheckBar project={project} attempt={attempt} chipHost={null} open onToggle={() => {}} />

      {asking && (
        <div className="rv-request" role="region" aria-label="Pedir cambios">
          {count === 0 ? (
            <div className="rv-request-empty">Sin comentarios en el diff. Pulsa un número de línea para comentarla, o escribe abajo qué quieres cambiar.</div>
          ) : (
            <ol className="rv-request-list">
              {sortComments(comments)
                .filter((c) => c.text.trim())
                .map((c) => (
                  <li key={c.id}>
                    <button className="rv-request-where" title="Ir a este comentario" onClick={() => setFile(c.path)}>
                      {where(c)}
                    </button>
                    <span>{c.text}</span>
                    <button
                      className="tb-btn icon"
                      aria-label={`Borrar el comentario de ${where(c)}`}
                      title="Borrar"
                      onClick={() => setAndSaveComments(comments.filter((x) => x.id !== c.id))}
                    >
                      <X size={12} />
                    </button>
                  </li>
                ))}
            </ol>
          )}
          <textarea
            aria-label="Comentario general"
            placeholder="Comentario general (opcional): lo que no va en una línea concreta"
            rows={2}
            value={general}
            onChange={(e) => setGeneral(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void sendRequest();
            }}
          />
          <div className="rv-request-actions">
            {reqBlocker && <span className="ag-check-note">{reqBlocker}</span>}
            <span className="spacer" />
            <button className="tb-btn" onClick={() => setAsking(false)}>
              Cancelar
            </button>
            <button className="tb-btn primary" disabled={!canSend} title={reqBlocker ?? "Ctrl+Enter"} onClick={() => void sendRequest()}>
              <Send size={12} /> Enviar a {attempt.agent === "codex" ? "Codex" : "Claude"}
            </button>
          </div>
        </div>
      )}

      {error && <div className="ag-error">{error}</div>}

      <div className="rv-body">
        <nav className="rv-files" aria-label="Archivos cambiados">
          {!review && !error && <div className="ag-notice">Leyendo los cambios…</div>}
          {review && files.length === 0 && <div className="ag-notice">Sin cambios frente a la base.</div>}
          {files.map((f) => {
            const { dir, name } = splitPath(f.path);
            const s = stats[f.path];
            const n = comments.filter((c) => c.path === f.path && c.text.trim()).length;
            return (
              <div key={f.path} className={`rv-file k-${f.kind} ${file === f.path ? "on" : ""} ${isSeen(f) ? "seen" : ""}`}>
                <button className="rv-file-open" aria-current={file === f.path ? "true" : undefined} title={`${f.path} · ${KIND[f.kind]}`} onClick={() => setFile(f.path)}>
                  <span className="mark" aria-label={KIND[f.kind]}>
                    {MARK[f.kind]}
                  </span>
                  <span className="rv-file-name">
                    <span className="rv-file-dir">{dir}</span>
                    {name}
                  </span>
                  {n > 0 && (
                    <span className="rv-file-notes" aria-label={`${n} comentarios`}>
                      <MessageSquareText size={11} /> {n}
                    </span>
                  )}
                  {f.binary ? (
                    <span className="ag-attempt-base">binario</span>
                  ) : (
                    s && (
                      <span className="rv-file-stats">
                        <span className="rv-add">+{s.add}</span> <span className="rv-del">−{s.del}</span>
                      </span>
                    )
                  )}
                </button>
                <button
                  className={`rv-seen ${isSeen(f) ? "on" : ""}`}
                  role="checkbox"
                  aria-checked={isSeen(f)}
                  aria-label={`Visto: ${f.path}`}
                  title={isSeen(f) ? "Visto (se desmarca solo si el archivo cambia)" : "Marcar como visto"}
                  onClick={() => toggleSeen(f)}
                >
                  <Check size={11} />
                </button>
              </div>
            );
          })}
          {files.length > 0 && (
            <div className="rv-progress" aria-live="polite">
              {seenCount} de {files.length} vistos
            </div>
          )}
        </nav>

        <div className="rv-diff">
          {review && files.length === 0 && (
            <div className="rv-empty rv-diff-empty">
              <b>Sin cambios frente a {review.base.slice(0, 7)}</b>
              <span>El intento todavía no ha tocado ningún archivo. Pídele el trabajo a {attempt.agent === "codex" ? "Codex" : "Claude"} en Sesión.</span>
            </div>
          )}
          {current && project && (
            <Suspense fallback={<div className="ag-diff" />}>
              <DiffViewer
                key={`${project}:${attempt.id}:${current.path}:${current.sha256 ?? ""}`}
                project={project}
                path={current.path}
                comments={{
                  notes,
                  onLine: (line, code) => startDraft({ path: current.path, line, code }),
                  onDelete: (id) => setAndSaveComments(comments.filter((c) => c.id !== id)),
                }}
                onFileComment={() => startDraft({ path: current.path, line: null, code: "" })}
              />
            </Suspense>
          )}
          {draft && (
            <form
              className="rv-draft"
              aria-label={`Comentario en ${where(draft)}`}
              onSubmit={(e) => {
                e.preventDefault();
                saveDraft();
              }}
            >
              <div className="rv-draft-head">
                <MessageSquareText size={12} /> Comentario en <code>{where(draft)}</code>
              </div>
              {draft.code.trim() && <pre className="rv-draft-code">{draft.code}</pre>}
              <textarea
                ref={draftRef}
                rows={3}
                value={draft.text}
                placeholder="Qué hay que cambiar aquí"
                onChange={(e) => setDraft({ ...draft, text: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setDraft(null);
                  } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    saveDraft();
                  }
                }}
              />
              <div className="rv-request-actions">
                <span className="ag-attempt-base">Ctrl+Enter guarda · Esc cancela</span>
                <span className="spacer" />
                <button type="button" className="tb-btn" onClick={() => setDraft(null)}>
                  Cancelar
                </button>
                <button type="submit" className="tb-btn primary">
                  Guardar comentario
                </button>
              </div>
            </form>
          )}
          {current && fileComments.some((c) => c.line == null) && (
            <div className="rv-file-comment">
              {fileComments
                .filter((c) => c.line == null)
                .map((c) => (
                  <div key={c.id} className="rv-note">
                    <span>
                      <b>Archivo:</b> {c.text}
                    </span>
                    <button className="rv-note-del" aria-label="Borrar el comentario del archivo" title="Borrar" onClick={() => setAndSaveComments(comments.filter((x) => x.id !== c.id))}>
                      ✕
                    </button>
                  </div>
                ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
