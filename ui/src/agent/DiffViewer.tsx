import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Columns2, MessageSquarePlus, RefreshCw, Rows2, X } from "lucide-react";
import { Compartment, EditorState, RangeSetBuilder, type Extension } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, lineNumbers } from "@codemirror/view";
import { HighlightStyle, LanguageDescription, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { MergeView, unifiedMergeView } from "@codemirror/merge";
import { tags as t } from "@lezer/highlight";

/** Espejo de `rascal_core::git::FilePair`. */
export interface FilePair {
  path: string;
  original: string | null;
  modified: string | null;
  binary: boolean;
  eolOnly: boolean;
}

type Layout = "unified" | "split";
const LAYOUT_KEY = "rascal.diff.layout";

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.operatorKeyword, t.controlKeyword], color: "#c79bff" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "#9fd88a" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "#f7bd55" },
  { tag: [t.comment, t.lineComment, t.blockComment], color: "#7d8590", fontStyle: "italic" },
  { tag: [t.typeName, t.className, t.namespace], color: "#6fc3df" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "#82aaff" },
  { tag: [t.propertyName, t.attributeName], color: "#e6b38a" },
  { tag: [t.tagName, t.heading], color: "#ff8f87" },
  { tag: [t.meta, t.processingInstruction], color: "#9aa4b2" },
]);

/** Tema de lectura: fondo transparente sobre el panel, tipografía de código de Rascal. */
const theme = EditorView.theme(
  {
    "&": { height: "100%", backgroundColor: "transparent", color: "var(--s-text-primary)", font: "var(--s-type-code)" },
    ".cm-scroller": { fontFamily: "inherit", lineHeight: "1.55" },
    ".cm-content": { caretColor: "transparent" },
    ".cm-gutters": { backgroundColor: "transparent", border: "none", color: "var(--s-text-tertiary)" },
    ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "transparent" },
    "&.cm-focused": { outline: "none" },
    ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": { backgroundColor: "rgba(130, 170, 255, 0.25) !important" },
    ".cm-changedLine": { backgroundColor: "rgba(126, 214, 154, 0.08) !important" },
    ".cm-changedText": { background: "rgba(126, 214, 154, 0.28) !important" },
    ".cm-deletedChunk": { backgroundColor: "rgba(255, 143, 135, 0.09) !important" },
    ".cm-deletedChunk .cm-deletedText, .cm-deletedChunk del": { background: "rgba(255, 143, 135, 0.3) !important", textDecoration: "none" },
    "&.cm-merge-a .cm-changedLine": { backgroundColor: "rgba(255, 143, 135, 0.09) !important" },
    "&.cm-merge-a .cm-changedText": { background: "rgba(255, 143, 135, 0.3) !important" },
    ".cm-changeGutter": { width: "3px", paddingLeft: "0" },
    ".cm-changedLineGutter": { backgroundColor: "#7ed69a" },
    ".cm-deletedLineGutter": { backgroundColor: "#ff8f87" },
    ".cm-lineNumbers .cm-gutterElement": { cursor: "var(--rv-line-cursor, default)" },
    ".cm-lineNumbers .cm-gutterElement:hover": { color: "var(--rv-line-hover, inherit)" },
    ".cm-collapsedLines": {
      background: "var(--s-fill-hover)",
      color: "var(--s-text-tertiary)",
      font: "var(--s-type-meta)",
      padding: "3px 10px",
      cursor: "pointer",
    },
  },
  { dark: true },
);

/** Comentario de revisión que el visor pinta bajo su línea. */
export interface DiffNote {
  id: string;
  line: number;
  text: string;
}

/** Cómo comenta el visor: al pulsar un número de línea del archivo nuevo y al borrar un comentario. */
export interface DiffComments {
  notes: DiffNote[];
  onLine: (line: number, code: string) => void;
  onDelete: (id: string) => void;
}

class NoteWidget extends WidgetType {
  constructor(
    readonly note: DiffNote,
    readonly onDelete: (id: string) => void,
  ) {
    super();
  }
  eq(other: NoteWidget) {
    return other.note.id === this.note.id && other.note.text === this.note.text;
  }
  toDOM() {
    // CodeMirror mide el alto del bloque sin sus márgenes: el aire va en el padding del envoltorio.
    const wrap = document.createElement("div");
    wrap.className = "rv-note-wrap";
    const box = document.createElement("div");
    box.className = "rv-note";
    box.dataset.line = String(this.note.line);
    wrap.append(box);
    const text = document.createElement("span");
    text.textContent = this.note.text;
    const del = document.createElement("button");
    del.type = "button";
    del.className = "rv-note-del";
    del.textContent = "✕";
    del.title = "Borrar el comentario";
    del.setAttribute("aria-label", `Borrar el comentario de la línea ${this.note.line}`);
    del.addEventListener("click", () => this.onDelete(this.note.id));
    box.append(text, del);
    return wrap;
  }
  ignoreEvent() {
    return true;
  }
}

/** Decoraciones de los comentarios: un bloque bajo cada línea comentada. */
function notesExt(state: EditorState, c: DiffComments | undefined): Extension {
  if (!c?.notes.length) return [];
  const b = new RangeSetBuilder<Decoration>();
  const doc = state.doc;
  for (const n of [...c.notes].sort((x, y) => x.line - y.line)) {
    const line = doc.line(Math.min(Math.max(1, n.line), doc.lines));
    b.add(line.to, line.to, Decoration.widget({ widget: new NoteWidget(n, c.onDelete), block: true, side: 1 }));
  }
  return EditorView.decorations.of(b.finish());
}

function base(lang: Compartment, comments?: { ref: { current: DiffComments | undefined } }): Extension[] {
  return [
    comments
      ? lineNumbers({
          domEventHandlers: {
            mousedown(view, block) {
              const line = view.state.doc.lineAt(block.from);
              comments.ref.current?.onLine(line.number, line.text);
              return true;
            },
          },
        })
      : lineNumbers(),
    EditorState.readOnly.of(true),
    EditorView.editable.of(false),
    EditorView.lineWrapping,
    syntaxHighlighting(highlight),
    theme,
    lang.of([]),
  ];
}

const collapse = { margin: 3, minSize: 6 };

interface Mounted {
  destroy: () => void;
  /** Vuelve a pintar los comentarios en el lado nuevo, sin desmontar. */
  setNotes: () => void;
}

/** Monta el diff en `parent`. El lenguaje llega después, a pedido. Con `comments`, el lado nuevo
 *  admite comentarios: el número de línea los abre y se pintan bajo su línea. */
function mount(parent: HTMLElement, pair: FilePair, layout: Layout, comments?: { current: DiffComments | undefined }): Mounted {
  const a = pair.original ?? "";
  const b = pair.modified ?? "";
  const langA = new Compartment();
  const langB = new Compartment();
  const notes = new Compartment();
  // Un archivo borrado no tiene lado nuevo que comentar.
  const commentable = comments && pair.modified != null ? { ref: comments } : undefined;
  const notesB = (state: EditorState) => notes.of(commentable ? notesExt(state, comments?.current) : []);
  let views: EditorView[];
  let destroy: () => void;
  if (layout === "split") {
    const bState = EditorState.create({ doc: b });
    const mv = new MergeView({
      parent,
      a: { doc: a, extensions: base(langA) },
      b: { doc: b, extensions: [...base(langB, commentable), notesB(bState)] },
      gutter: true,
      highlightChanges: true,
      collapseUnchanged: collapse,
    });
    views = [mv.a, mv.b];
    destroy = () => mv.destroy();
  } else {
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: b,
        extensions: [
          ...base(langB, commentable),
          notesB(EditorState.create({ doc: b })),
          unifiedMergeView({ original: a, gutter: true, highlightChanges: true, mergeControls: false, syntaxHighlightDeletions: true, collapseUnchanged: collapse }),
        ],
      }),
    });
    views = [view];
    destroy = () => view.destroy();
  }
  let alive = true;
  const desc = LanguageDescription.matchFilename(languages, pair.path);
  void desc?.load().then((support) => {
    if (!alive) return;
    views.forEach((v, i) => v.dispatch({ effects: (views.length === 2 && i === 0 ? langA : langB).reconfigure(support) }));
  });
  const viewB = views[views.length - 1];
  return {
    destroy: () => {
      alive = false;
      destroy();
    },
    setNotes: () => {
      if (commentable) viewB.dispatch({ effects: notes.reconfigure(notesExt(viewB.state, comments?.current)) });
    },
  };
}

/** Visor del diff de un archivo del intento: base frente a worktree, unificado o lado a lado. */
export function DiffViewer({
  project,
  path,
  onClose,
  comments,
  onFileComment,
}: {
  project: string;
  path: string;
  onClose?: () => void;
  /** Revisión: comentar líneas del archivo nuevo. */
  comments?: DiffComments;
  /** Revisión: comentar el archivo entero (también el camino con teclado). */
  onFileComment?: () => void;
}) {
  const [pair, setPair] = useState<FilePair | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [layout, setLayout] = useState<Layout>(() => {
    try {
      return localStorage.getItem(LAYOUT_KEY) === "split" ? "split" : "unified";
    } catch {
      return "unified";
    }
  });
  const [nonce, setNonce] = useState(0);
  const host = useRef<HTMLDivElement>(null);
  const commentsRef = useRef(comments);
  commentsRef.current = comments;
  const mounted = useRef<Mounted | null>(null);
  const reviewing = !!comments;

  useEffect(() => {
    let live = true;
    setError(null);
    invoke<FilePair>("attempt_file", { project, path })
      .then((p) => live && setPair(p))
      .catch((e) => live && (setPair(null), setError(String(e))));
    return () => {
      live = false;
    };
  }, [project, path, nonce]);

  const showText = pair && !pair.binary && !pair.eolOnly;
  useEffect(() => {
    if (!host.current || !pair || !showText) return;
    const m = mount(host.current, pair, layout, reviewing ? commentsRef : undefined);
    mounted.current = m;
    return () => {
      mounted.current = null;
      m.destroy();
    };
  }, [pair, layout, showText, reviewing]);
  // Los comentarios cambian sin desmontar el diff (se conserva el desplazamiento).
  const notesSig = comments?.notes.map((n) => `${n.id}:${n.line}:${n.text}`).join("|") ?? "";
  useEffect(() => mounted.current?.setNotes(), [notesSig]);

  const pickLayout = (l: Layout) => {
    setLayout(l);
    try {
      localStorage.setItem(LAYOUT_KEY, l);
    } catch {
      /* ignorar */
    }
  };

  const status = !pair ? null : pair.original == null ? "nuevo" : pair.modified == null ? "borrado" : null;

  return (
    <div className="ag-diff">
      <div className="ag-diff-head">
        <code title={path}>{path}</code>
        {status && <span className="ag-attempt-state">{status}</span>}
        {reviewing && pair?.modified != null && <span className="ag-attempt-base rv-hint">Pulsa un número de línea para comentarla</span>}
        <span className="spacer" />
        {onFileComment && (
          <button className="tb-btn icon" title="Comentar el archivo entero" aria-label="Comentar el archivo" onClick={onFileComment}>
            <MessageSquarePlus size={13} />
          </button>
        )}
        <div className="ag-diff-seg" role="group" aria-label="Vista">
          <button className={`tb-btn icon ${layout === "unified" ? "on" : ""}`} title="Unificado" onClick={() => pickLayout("unified")}>
            <Rows2 size={13} />
          </button>
          <button className={`tb-btn icon ${layout === "split" ? "on" : ""}`} title="Lado a lado" onClick={() => pickLayout("split")}>
            <Columns2 size={13} />
          </button>
        </div>
        <button className="tb-btn icon" title="Volver a leer el archivo" onClick={() => setNonce((n) => n + 1)}>
          <RefreshCw size={13} />
        </button>
        {onClose && (
          <button className="tb-btn icon" title="Cerrar el diff" onClick={onClose}>
            <X size={13} />
          </button>
        )}
      </div>
      {error && <div className="ag-notice bad">{error}</div>}
      {pair?.binary && <div className="ag-notice">Archivo binario: no se muestra como texto. La huella de la revisión cubre su contenido.</div>}
      {pair?.eolOnly && <div className="ag-notice">Solo cambian los finales de línea (LF / CRLF). El texto es idéntico.</div>}
      {showText && <div className={`ag-diff-body ${layout} ${reviewing && pair?.modified != null ? "commentable" : ""}`} ref={host} />}
    </div>
  );
}
