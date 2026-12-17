import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Columns2, RefreshCw, Rows2, X } from "lucide-react";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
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

function base(lang: Compartment): Extension[] {
  return [
    lineNumbers(),
    EditorState.readOnly.of(true),
    EditorView.editable.of(false),
    EditorView.lineWrapping,
    syntaxHighlighting(highlight),
    theme,
    lang.of([]),
  ];
}

const collapse = { margin: 3, minSize: 6 };

/** Monta el diff en `parent` y devuelve cómo desmontarlo. El lenguaje llega después, a pedido. */
function mount(parent: HTMLElement, pair: FilePair, layout: Layout): () => void {
  const a = pair.original ?? "";
  const b = pair.modified ?? "";
  const langA = new Compartment();
  const langB = new Compartment();
  let views: EditorView[];
  let destroy: () => void;
  if (layout === "split") {
    const mv = new MergeView({
      parent,
      a: { doc: a, extensions: base(langA) },
      b: { doc: b, extensions: base(langB) },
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
          ...base(langB),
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
  return () => {
    alive = false;
    destroy();
  };
}

/** Visor del diff de un archivo del intento: base frente a worktree, unificado o lado a lado. */
export function DiffViewer({ project, path, onClose }: { project: string; path: string; onClose: () => void }) {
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
    return mount(host.current, pair, layout);
  }, [pair, layout, showText]);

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
        <span className="spacer" />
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
        <button className="tb-btn icon" title="Cerrar el diff" onClick={onClose}>
          <X size={13} />
        </button>
      </div>
      {error && <div className="ag-notice bad">{error}</div>}
      {pair?.binary && <div className="ag-notice">Archivo binario: no se muestra como texto. La huella de la revisión cubre su contenido.</div>}
      {pair?.eolOnly && <div className="ag-notice">Solo cambian los finales de línea (LF / CRLF). El texto es idéntico.</div>}
      {showText && <div className={`ag-diff-body ${layout}`} ref={host} />}
    </div>
  );
}
