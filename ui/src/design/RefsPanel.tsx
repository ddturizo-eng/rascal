import type { IDockviewPanelProps } from "dockview";
import { ArrowLeft, ArrowRight, Crop, Camera, ExternalLink, PanelRightClose, PanelRightOpen, RotateCw, Send, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { useCurrentProject } from "../projects";
import { CROP_SCRIPT, evaluate, onPage, type PageState, useNativeView } from "./native";
import { oklch } from "./palette";
import { type DesignRef, hostOf, refRequest, sendToAgent, useDesignRefs } from "./refs";
import { invoke } from "@tauri-apps/api/core";

/** Sitios de partida; cualquier dirección vale. */
const SITES = [
  { name: "Mobbin", url: "https://mobbin.com/" },
  { name: "Dribbble", url: "https://dribbble.com/" },
  { name: "Behance", url: "https://www.behance.net/" },
  { name: "Awwwards", url: "https://www.awwwards.com/" },
  { name: "Godly", url: "https://godly.website/" },
];

const LAST_KEY = "rascal.design.refs.url";

/** Lo escrito en la barra: con esquema, tal cual; sin él, https. */
export function normalizeUrl(raw: string): string {
  const t = raw.trim();
  if (!t) return "";
  if (/^https?:\/\//i.test(t)) return t;
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(t)) return `http://${t}`;
  return `https://${t}`;
}

/** Hook común: el panel está a la vista en su grupo del dock. */
export function usePanelVisible(api: IDockviewPanelProps["api"]) {
  const [visible, setVisible] = useState(api.isVisible);
  useEffect(() => {
    setVisible(api.isVisible);
    const d = api.onDidVisibilityChange((e) => setVisible(e.isVisible));
    return () => d.dispose();
  }, [api]);
  return visible;
}

export function RefsPanel({ api }: IDockviewPanelProps) {
  const project = useCurrentProject((s) => s.id);
  const visible = usePanelVisible(api);
  const host = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState<PageState>({ url: "", loading: false, title: "" });
  const [address, setAddress] = useState("");
  const [opened, setOpened] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"" | "capture" | "crop">("");
  const [aside, setAside] = useState(() => localStorage.getItem("rascal.design.refs.aside") !== "off");
  const refs = useDesignRefs((s) => (project ? s.byProject[project] : undefined));

  useNativeView("refs", host, visible && opened);

  useEffect(
    () =>
      onPage("refs", (p) => {
        setPage((cur) => ({ ...cur, ...p }));
        if (p.url) {
          setAddress(p.url);
          localStorage.setItem(LAST_KEY, p.url);
        }
      }),
    [],
  );

  useEffect(() => {
    if (project) void useDesignRefs.getState().load(project).catch((e) => setError(String(e)));
  }, [project]);

  // Vuelve a la última dirección si la vista ya existía (al cambiar de actividad) o al abrir.
  useEffect(() => {
    void invoke<string | null>("design_url", { kind: "refs" }).then((u) => {
      const last = u ?? localStorage.getItem(LAST_KEY);
      if (!last) return;
      setAddress(last);
      if (u) setOpened(true);
    });
  }, []);

  const go = async (raw: string) => {
    const url = normalizeUrl(raw);
    if (!url) return;
    setError("");
    try {
      await invoke("design_open", { kind: "refs", url });
      setOpened(true);
      setAddress(url);
    } catch (e) {
      setError(String(e));
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void go(address);
  };

  const capture = async (crop: boolean) => {
    if (!project || busy) return;
    setBusy(crop ? "crop" : "capture");
    setError("");
    try {
      const clip = crop ? await evaluate<{ x: number; y: number; width: number; height: number } | null>("refs", CROP_SCRIPT) : null;
      if (crop && !clip) return;
      await useDesignRefs.getState().capture(project, "refs", clip, page.title);
      setAside(true);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy("");
    }
  };

  const toggleAside = () => {
    setAside((v) => {
      localStorage.setItem("rascal.design.refs.aside", v ? "off" : "on");
      return !v;
    });
  };

  return (
    <div className="dz">
      <form className="dz-bar" onSubmit={submit}>
        <button type="button" className="tb-btn icon" aria-label="Atrás" title="Atrás" disabled={!opened} onClick={() => void invoke("design_nav", { kind: "refs", action: "back" })}>
          <ArrowLeft size={14} />
        </button>
        <button type="button" className="tb-btn icon" aria-label="Adelante" title="Adelante" disabled={!opened} onClick={() => void invoke("design_nav", { kind: "refs", action: "forward" })}>
          <ArrowRight size={14} />
        </button>
        <button type="button" className="tb-btn icon" aria-label="Recargar" title="Recargar" disabled={!opened} onClick={() => void invoke("design_nav", { kind: "refs", action: "reload" })}>
          <RotateCw size={14} className={page.loading ? "spin" : undefined} />
        </button>
        <input className="dz-url" aria-label="Dirección" placeholder="mobbin.com, dribbble.com/shots/…" value={address} onChange={(e) => setAddress(e.target.value)} spellCheck={false} />
        <button type="button" className="tb-btn" disabled={!opened || !project || !!busy} onClick={() => void capture(false)} title="Guarda lo que se ve ahora">
          <Camera size={14} /> Capturar
        </button>
        <button type="button" className="tb-btn" disabled={!opened || !project || !!busy} onClick={() => void capture(true)} title="Arrastra sobre la página para recortar una zona">
          <Crop size={14} /> {busy === "crop" ? "Recortando…" : "Recortar"}
        </button>
        <button type="button" className="tb-btn icon" aria-label={aside ? "Ocultar guardadas" : "Mostrar guardadas"} title={aside ? "Ocultar guardadas" : "Mostrar guardadas"} aria-pressed={aside} onClick={toggleAside}>
          {aside ? <PanelRightClose size={14} /> : <PanelRightOpen size={14} />}
        </button>
      </form>
      {error && (
        <div className="dz-error" role="alert">
          {error}
        </div>
      )}
      <div className={`dz-body${aside ? " with-aside" : ""}`}>
        <div className="dz-view" ref={host}>
          {!opened && (
            <div className="rv-empty dz-start">
              <b>Referencias</b>
              <span>Abre un sitio, inicia sesión si hace falta (queda guardada) y captura o recorta lo que te sirva. Cada captura queda ligada al intento actual.</span>
              <div className="dz-sites">
                {SITES.map((s) => (
                  <button key={s.name} className="tb-btn" onClick={() => void go(s.url)}>
                    {s.name}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
        {aside && <SavedRefs project={project} refs={refs} onOpen={(u) => void go(u)} />}
      </div>
    </div>
  );
}

function SavedRefs({ project, refs, onOpen }: { project: string | null; refs: DesignRef[] | undefined; onOpen: (url: string) => void }) {
  return (
    <aside className="dz-aside" aria-label="Referencias guardadas">
      <div className="dz-aside-head">
        Guardadas <span>{refs?.length ?? 0}</span>
      </div>
      {!refs?.length ? (
        <p className="dz-aside-empty">Todavía no hay capturas en este proyecto.</p>
      ) : (
        <ul className="dz-refs">
          {refs.map((r) => (
            <RefCard key={r.id} project={project!} r={r} onOpen={onOpen} />
          ))}
        </ul>
      )}
    </aside>
  );
}

function RefCard({ project, r, onOpen }: { project: string; r: DesignRef; onOpen: (url: string) => void }) {
  const img = useDesignRefs((s) => s.images[r.id]);
  const [note, setNote] = useState(r.note);
  const [copied, setCopied] = useState("");
  useEffect(() => {
    void useDesignRefs.getState().image(project, r.id).catch(() => {});
  }, [project, r.id]);
  useEffect(() => setNote(r.note), [r.note]);

  const copy = (hex: string) => {
    void navigator.clipboard.writeText(hex);
    setCopied(hex);
    setTimeout(() => setCopied((c) => (c === hex ? "" : c)), 1200);
  };
  const saveNote = () => {
    if (note !== r.note) void useDesignRefs.getState().update(project, r.id, { note });
  };
  const remove = () => {
    if (confirm("¿Borrar esta captura? No se puede deshacer.")) void useDesignRefs.getState().remove(project, r.id);
  };

  return (
    <li className="dz-ref">
      {img ? <img src={img} alt={`Captura de ${hostOf(r.url)}`} width={r.width} height={r.height} /> : <div className="dz-ref-ph" />}
      <div className="dz-ref-meta">
        <span className="dz-ref-host" title={r.url}>
          {r.source === "preview" ? "Preview · " : ""}
          {r.title || hostOf(r.url)}
        </span>
        {(r.task || r.attempt) && <span className="dz-ref-link">{[r.task, r.attempt].filter(Boolean).join(" · ")}</span>}
      </div>
      {r.palette.length > 0 && (
        <div className="dz-swatches" role="group" aria-label="Paleta">
          {r.palette.map((hex) => (
            <button key={hex} className="dz-swatch" style={{ background: hex }} title={`${hex} · ${oklch(hex)} · pulsa para copiar`} aria-label={`Copiar ${hex}`} onClick={() => copy(hex)}>
              {copied === hex && <span>✓</span>}
            </button>
          ))}
        </div>
      )}
      <textarea className="dz-note" rows={1} placeholder="Nota: qué te sirve de aquí" value={note} onChange={(e) => setNote(e.target.value)} onBlur={saveNote} aria-label="Nota de la referencia" />
      <div className="dz-ref-actions">
        {r.source === "refs" && (
          <button className="tb-btn icon" aria-label="Abrir la dirección" title="Abrir la dirección" onClick={() => onOpen(r.url)}>
            <ExternalLink size={13} />
          </button>
        )}
        <button className="tb-btn icon" aria-label="Borrar la captura" title="Borrar" onClick={remove}>
          <Trash2 size={13} />
        </button>
        <span className="spacer" />
        <button
          className="tb-btn"
          onClick={() => {
            saveNote();
            sendToAgent(project, refRequest({ ...r, note }), [r.path]);
          }}
        >
          <Send size={13} /> A Claude
        </button>
      </div>
    </li>
  );
}
