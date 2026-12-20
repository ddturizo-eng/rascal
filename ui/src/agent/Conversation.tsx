import { invoke } from "@tauri-apps/api/core";
import { Check, ChevronRight, Circle, CircleDot, FileDiff, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { useDismiss } from "../useDismiss";
import { type FileChangeSummary, baseName, describeRunning, describeTools, itemFailed, lineStats } from "./turns";
import type { AgentTodo, Item } from "./store";

// ---------------------------------------------------------------------------------------------
// Imágenes de los resultados: la app las guarda en disco; aquí se piden una vez y se cachean.

const useImages = create<{ urls: Record<string, string | undefined> }>(() => ({ urls: {} }));
const loading = new Set<string>();

function useImageUrl(path: string): string | undefined {
  const url = useImages((s) => s.urls[path]);
  useEffect(() => {
    if (url || loading.has(path)) return;
    loading.add(path);
    invoke<ArrayBuffer>("agent_image", { path })
      .then((bytes) => {
        const type = path.endsWith(".jpg") ? "image/jpeg" : path.endsWith(".webp") ? "image/webp" : path.endsWith(".gif") ? "image/gif" : "image/png";
        const u = URL.createObjectURL(new Blob([bytes], { type }));
        useImages.setState((s) => ({ urls: { ...s.urls, [path]: u } }));
      })
      .catch(() => loading.delete(path));
  }, [path, url]);
  return url;
}

/** Imagen a tamaño de lectura (o miniatura); al pulsarla se ve entera encima de todo. */
export function ToolImage({ path, alt, thumb }: { path: string; alt: string; thumb?: boolean }) {
  const url = useImageUrl(path);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useDismiss(open, () => setOpen(false), box);
  return (
    <>
      <button type="button" className={thumb ? "ag-img-thumb" : "ag-img"} onClick={() => setOpen(true)} aria-label={`Ver ${alt} a tamaño completo`} aria-expanded={open}>
        {url ? <img src={url} alt={alt} /> : <span className="ag-img-ph" />}
      </button>
      {open && url && (
        <div className="ag-lightbox" role="dialog" aria-label={alt}>
          <div ref={box} className="ag-lightbox-box">
            <img src={url} alt={alt} />
            <button type="button" className="tb-btn icon" aria-label="Cerrar" onClick={() => setOpen(false)}>
              <X size={14} />
            </button>
          </div>
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Tiempo de la acción en curso: desde que la UI la vio empezar.

const firstSeen = new Map<string, number>();

function useElapsed(item: Item | undefined): number {
  const [, tick] = useState(0);
  const id = item?.id;
  if (id && !firstSeen.has(id)) firstSeen.set(id, Date.now());
  useEffect(() => {
    if (!id) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [id]);
  return id ? Math.floor((Date.now() - (firstSeen.get(id) ?? Date.now())) / 1000) : 0;
}

const elapsedText = (s: number) => (s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`);

export function Stats({ added, removed }: { added: number; removed: number }) {
  if (!added && !removed) return null;
  return (
    <span className="ag-stats">
      <span className="add">+{added.toLocaleString("es")}</span> <span className="del">−{removed.toLocaleString("es")}</span>
    </span>
  );
}

/**
 * Racha de acciones como una línea gris, a la manera de Claude: «Leyó 2 archivos, editó flow.mjs,
 * ejecutó un comando ›» con las líneas cambiadas y, si hubo varias imágenes, sus miniaturas. Con
 * una acción en curso, la línea dice qué hace y cuánto lleva. Una sola imagen se ve debajo a
 * tamaño de lectura. Al desplegar, cada acción con su detalle (`children`).
 */
export function ToolLine({ items, children }: { items: Item[]; children: ReactNode }) {
  const running = items.find((i) => i.status === "inProgress");
  const elapsed = useElapsed(running);
  const failed = items.some(itemFailed);
  const stats = lineStats(items);
  const images = items.flatMap((i) => (i.images ?? []).map((img) => ({ path: img.path, alt: baseName(i.path ?? "captura") })));
  return (
    <div className="ag-line-wrap">
      <details className={`ag-line ${failed ? "bad" : ""} ${running ? "live" : ""}`}>
        <summary>
          {running && <span className="ag-line-dots" aria-hidden="true" />}
          <span className="ag-line-text">{running ? describeRunning(running) : describeTools(items)}</span>
          {running && <span className="ag-line-time">{elapsedText(elapsed)}</span>}
          <Stats {...stats} />
          {images.length > 1 && (
            <span className="ag-line-thumbs">
              {images.slice(-3).map((img) => (
                <ToolImage key={img.path} path={img.path} alt={img.alt} thumb />
              ))}
            </span>
          )}
          <ChevronRight size={13} className="ag-line-chev" />
        </summary>
        <div className="ag-line-items">{children}</div>
      </details>
      {images.length === 1 && <ToolImage path={images[0].path} alt={images[0].alt} />}
    </div>
  );
}

/** La lista de tareas del agente (`TodoWrite`), con lo hecho tachado y lo de ahora marcado. */
export function TodoCard({ todos }: { todos: AgentTodo[] }) {
  const done = todos.filter((t) => t.status === "completed").length;
  const now = todos.find((t) => t.status === "in_progress");
  return (
    <section className="ag-todos" aria-label="Tareas del agente">
      <header>
        <b>{now?.activeForm || now?.content || (done === todos.length ? "Tareas terminadas" : "Tareas")}</b>
        <span>
          {done} de {todos.length}
        </span>
      </header>
      <ul>
        {todos.map((t, i) => (
          <li key={i} className={t.status}>
            {t.status === "completed" ? <Check size={13} /> : t.status === "in_progress" ? <CircleDot size={13} /> : <Circle size={13} />}
            <span>{t.content}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

const SHOWN = 3;

/** Fin de un turno que cambió archivos: cuántos, cuántas líneas y cuáles, con su diff a un clic. */
export function ChangesCard({ files, onReview, onOpenFile }: { files: FileChangeSummary[]; onReview: (() => void) | null; onOpenFile: ((path: string) => void) | null }) {
  const [all, setAll] = useState(false);
  const total = files.reduce((s, f) => ({ added: s.added + f.added, removed: s.removed + f.removed }), { added: 0, removed: 0 });
  const max = Math.max(1, ...files.map((f) => f.added + f.removed));
  const shown = all ? files : files.slice(0, SHOWN);
  return (
    <section className="ag-changes" aria-label="Cambios del turno">
      <header>
        <span>
          {files.length === 1 ? "Se modificó 1 archivo" : `Se modificaron ${files.length} archivos`} <Stats {...total} />
        </span>
        <span className="spacer" />
        {onReview && (
          <button type="button" className="tb-btn" onClick={onReview}>
            <FileDiff size={12} /> Ver cambios
          </button>
        )}
      </header>
      <ul>
        {shown.map((f) => (
          <li key={f.path}>
            <button type="button" disabled={!onOpenFile} onClick={() => onOpenFile?.(f.path)} title={f.path}>
              <span className="name">{baseName(f.path)}</span>
              <span className="bar" aria-hidden="true">
                <span className="add" style={{ width: `${(f.added / max) * 100}%` }} />
                <span className="del" style={{ width: `${(f.removed / max) * 100}%` }} />
              </span>
              <Stats added={f.added} removed={f.removed} />
            </button>
          </li>
        ))}
      </ul>
      {files.length > SHOWN && (
        <button type="button" className="ag-changes-more" onClick={() => setAll((v) => !v)}>
          {all ? "Mostrar menos" : `Mostrar ${files.length - SHOWN} más`}
        </button>
      )}
    </section>
  );
}

/** Botones para responder a la pregunta final; rellenan el compositor, no envían. */
export function QuickReplies({ options, onPick, onDismiss }: { options: string[]; onPick: (text: string) => void; onDismiss: () => void }) {
  return (
    <div className="ag-replies" role="group" aria-label="Respuestas rápidas">
      {options.map((o, i) => (
        <button key={o} type="button" className={`tb-btn ${i === 0 ? "primary" : ""}`} onClick={() => onPick(o)}>
          {o}
        </button>
      ))}
      <span className="spacer" />
      <button type="button" className="tb-btn icon" aria-label="Descartar las respuestas rápidas" title="Descartar" onClick={onDismiss}>
        <X size={13} />
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Respuesta en curso: el texto llega a trozos y se revela a ritmo constante, como en los chats
// de LLM, en lugar de saltar a golpes. Lo que ya estaba terminado al verse se pinta entero.

const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

function useSmoothText(text: string, live: boolean): string {
  const animating = useRef(live && !reducedMotion());
  const [shown, setShown] = useState(animating.current ? 0 : text.length);
  useEffect(() => {
    if (!animating.current) return;
    if (shown >= text.length) {
      if (!live) animating.current = false;
      return;
    }
    // Paso proporcional a lo pendiente: alcanza al texto sin quedarse atrás, y al terminar el
    // bloque acaba rápido.
    const t = setTimeout(() => {
      setShown((n) => Math.min(text.length, n + Math.max(3, Math.ceil((text.length - n) / (live ? 10 : 4)))));
    }, 30);
    return () => clearTimeout(t);
  }, [shown, text, live]);
  return animating.current ? text.slice(0, shown) : text;
}

export function AgentText({ item, render }: { item: Item; render: (text: string) => ReactNode }) {
  const live = item.status === "inProgress";
  const text = useSmoothText(item.text.trim(), live);
  return (
    <div className={`ag-msg from-agent md ${live ? "live" : ""}`} aria-busy={live || undefined}>
      {text ? render(text) : "…"}
    </div>
  );
}

/** Mientras el agente trabaja y no hay nada a la vista: puntos, «Pensando» y el tiempo. */
export function Thinking({ since }: { since: Item | undefined }) {
  const secs = useElapsed(since);
  return (
    <div className="ag-thinking" role="status">
      <span className="ag-line-dots" aria-hidden />
      <span>Pensando…</span>
      {secs >= 1 && <span className="ag-line-time">{elapsedText(secs)}</span>}
    </div>
  );
}
