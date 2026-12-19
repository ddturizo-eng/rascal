import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { IDockviewPanelProps } from "dockview";
import { Camera, ChevronDown, ChevronUp, Grid3x3, Monitor, RotateCw, Send, Smartphone, Tablet, Maximize2 } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { useCurrentProject, useProjectList } from "../projects";
import { type Box, cdp, evaluate, gridScript, onPage, type PageState, useNativeView } from "./native";
import { refRequest, sendToAgent, useDesignRefs } from "./refs";
import { usePanelVisible } from "./RefsPanel";
import { normalizeUrl } from "./url";

type Viewport = "fill" | "mobile" | "tablet" | "desktop";
const SIZES: Record<Exclude<Viewport, "fill">, { w: number; h: number; label: string }> = {
  mobile: { w: 390, h: 844, label: "Móvil" },
  tablet: { w: 820, h: 1180, label: "Tablet" },
  desktop: { w: 1440, h: 900, label: "Escritorio" },
};
type Grid = "off" | "8px" | "12col";
type Scheme = "" | "light" | "dark";

interface ConsoleLine {
  level: "error" | "warning" | "info";
  text: string;
  at: number;
}

const PAD = 12;

/** Escala y caja centrada de un viewport fijo dentro del panel (nunca amplía). */
export function fitViewport(host: { width: number; height: number }, vp: { w: number; h: number }): { scale: number; box: Box } {
  const scale = Math.min(1, (host.width - PAD * 2) / vp.w, (host.height - PAD * 2) / vp.h);
  const s = Math.max(0.1, scale);
  const width = Math.round(vp.w * s), height = Math.round(vp.h * s);
  return { scale: s, box: { x: Math.round((host.width - width) / 2), y: Math.round((host.height - height) / 2), width, height } };
}

const storeKey = (project: string) => `rascal.design.preview.${project}`;

export function PreviewPanel({ api }: IDockviewPanelProps) {
  const project = useCurrentProject((s) => s.id);
  const projects = useProjectList();
  const info = projects.find((p) => p.id === project);
  const visible = usePanelVisible(api);
  const host = useRef<HTMLDivElement>(null);
  const [hostSize, setHostSize] = useState({ width: 0, height: 0 });
  const [page, setPage] = useState<PageState>({ url: "", loading: false, title: "" });
  const [address, setAddress] = useState("");
  const [opened, setOpened] = useState(false);
  const [error, setError] = useState("");
  const [viewport, setViewport] = useState<Viewport>("fill");
  const [grid, setGrid] = useState<Grid>("off");
  const [scheme, setScheme] = useState<Scheme>("");
  const [lines, setLines] = useState<ConsoleLine[]>([]);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [sending, setSending] = useState(false);

  const services = useMemo(() => (info?.services ?? []).filter((s) => s.port), [info]);

  // Tamaño del área de la vista, para encajar los viewports fijos.
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHostSize({ width: el.clientWidth, height: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fit = viewport === "fill" ? null : fitViewport(hostSize, SIZES[viewport]);
  useNativeView("preview", host, visible && opened, fit?.box ?? null);

  // Dirección guardada por proyecto; si no hay, la del primer servicio con puerto.
  useEffect(() => {
    if (!project) return;
    const saved = localStorage.getItem(storeKey(project));
    const fallback = services[0]?.port ? `http://localhost:${services[0].port}/` : "";
    setAddress(saved ?? fallback);
    void invoke<string | null>("design_url", { kind: "preview" }).then((u) => u && setOpened(true));
  }, [project, services]);

  useEffect(
    () =>
      onPage("preview", (p) => {
        setPage((cur) => ({ ...cur, ...p }));
        if (p.url) setAddress(p.url);
        if (p.loading) setLines([]);
      }),
    [],
  );

  useEffect(() => {
    const off = listen<{ kind: string; level: ConsoleLine["level"]; text: string }>("design://console", (e) => {
      if (e.payload.kind !== "preview") return;
      setLines((l) => [...l.slice(-199), { level: e.payload.level, text: e.payload.text, at: Date.now() }]);
    });
    return () => void off.then((f) => f());
  }, []);

  // Viewport: emulación de dispositivo con la escala que cabe en el panel.
  useEffect(() => {
    if (!opened) return;
    const run = fit
      ? cdp("preview", "Emulation.setDeviceMetricsOverride", { width: SIZES[viewport as Exclude<Viewport, "fill">].w, height: SIZES[viewport as Exclude<Viewport, "fill">].h, deviceScaleFactor: 0, mobile: viewport !== "desktop", scale: fit.scale })
      : cdp("preview", "Emulation.clearDeviceMetricsOverride");
    run.catch((e) => setError(String(e)));
  }, [opened, viewport, fit?.scale]);

  useEffect(() => {
    if (!opened) return;
    cdp("preview", "Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] }).catch((e) => setError(String(e)));
  }, [opened, scheme]);

  // La rejilla vive en la página: se vuelve a poner tras cada carga.
  useEffect(() => {
    if (!opened || page.loading) return;
    evaluate("preview", gridScript(grid)).catch(() => {});
  }, [opened, grid, page.loading, page.url]);

  const go = async (raw: string) => {
    const url = normalizeUrl(raw);
    if (!url || !project) return;
    setError("");
    try {
      await invoke("design_open", { kind: "preview", url });
      localStorage.setItem(storeKey(project), url);
      setOpened(true);
    } catch (e) {
      setError(String(e));
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void go(address);
  };

  const errors = lines.filter((l) => l.level === "error").length;
  const warnings = lines.filter((l) => l.level === "warning").length;
  const vpText = fit ? `${SIZES[viewport as Exclude<Viewport, "fill">].w}×${SIZES[viewport as Exclude<Viewport, "fill">].h}` : `${hostSize.width}×${hostSize.height}`;

  const capture = async (send: boolean) => {
    if (!project) return;
    setSending(true);
    setError("");
    try {
      // La rejilla no sale en la captura.
      if (grid !== "off") await evaluate("preview", gridScript("off"));
      const r = await useDesignRefs.getState().capture(project, "preview", null, page.title);
      if (grid !== "off") await evaluate("preview", gridScript(grid));
      if (send) {
        const issues = lines.filter((l) => l.level !== "info").slice(-10);
        const text = [
          refRequest(r),
          `Viewport: ${vpText}${viewport === "fill" ? " (ancho del panel)" : ` (${SIZES[viewport as Exclude<Viewport, "fill">].label.toLowerCase()})`}${scheme ? `, esquema ${scheme === "dark" ? "oscuro" : "claro"}` : ""}.`,
          issues.length ? `Consola de la página:\n${issues.map((l) => `- ${l.level === "error" ? "error" : "aviso"}: ${l.text}`).join("\n")}` : "",
        ]
          .filter(Boolean)
          .join("\n");
        sendToAgent(project, text, [r.path]);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="dz">
      <form className="dz-bar" onSubmit={submit}>
        <button type="button" className="tb-btn icon" aria-label="Recargar" title="Recargar" disabled={!opened} onClick={() => void invoke("design_nav", { kind: "preview", action: "reload" })}>
          <RotateCw size={14} className={page.loading ? "spin" : undefined} />
        </button>
        <input className="dz-url" aria-label="Dirección de la app" placeholder="http://localhost:5173/" value={address} onChange={(e) => setAddress(e.target.value)} spellCheck={false} list="dz-services" />
        <datalist id="dz-services">
          {services.map((s) => (
            <option key={s.name} value={`http://localhost:${s.port}/`}>
              {s.name}
            </option>
          ))}
        </datalist>
        <div className="seg" role="group" aria-label="Viewport">
          {(
            [
              ["fill", "Ajustar al panel", Maximize2],
              ["mobile", `Móvil ${SIZES.mobile.w}×${SIZES.mobile.h}`, Smartphone],
              ["tablet", `Tablet ${SIZES.tablet.w}×${SIZES.tablet.h}`, Tablet],
              ["desktop", `Escritorio ${SIZES.desktop.w}×${SIZES.desktop.h}`, Monitor],
            ] as const
          ).map(([v, label, Icon]) => (
            <button key={v} type="button" aria-pressed={viewport === v} aria-label={label} title={label} onClick={() => setViewport(v)}>
              <Icon size={14} />
            </button>
          ))}
        </div>
        <select className="dz-select" aria-label="Rejilla" value={grid} onChange={(e) => setGrid(e.target.value as Grid)} title="Rejilla encima de la página">
          <option value="off">Sin rejilla</option>
          <option value="8px">Rejilla 8 px</option>
          <option value="12col">12 columnas</option>
        </select>
        <select className="dz-select" aria-label="Esquema de color" value={scheme} onChange={(e) => setScheme(e.target.value as Scheme)}>
          <option value="">Esquema del sistema</option>
          <option value="light">Claro</option>
          <option value="dark">Oscuro</option>
        </select>
        <button type="button" className="tb-btn icon" aria-label="Capturar" title="Guardar una captura en Referencias" disabled={!opened || sending} onClick={() => void capture(false)}>
          <Camera size={14} />
        </button>
        <button type="button" className="tb-btn primary" disabled={!opened || sending} onClick={() => void capture(true)} title="Captura, viewport y errores de consola al compositor de Sesión">
          <Send size={14} /> Enviar a Claude
        </button>
      </form>
      {error && (
        <div className="dz-error" role="alert">
          {error}
        </div>
      )}
      <div className="dz-view dz-stage" ref={host}>
        {!opened && (
          <div className="rv-empty dz-start">
            <b>Preview</b>
            <span>
              {services.length
                ? "Arranca el servicio en Servicios y abre su dirección: la verás en cualquier viewport, con rejilla, esquema de color y su consola."
                : "Escribe la dirección de tu servidor de desarrollo. Si configuras un servicio con puerto en Ajustes, saldrá aquí sola."}
            </span>
            {address && (
              <button className="tb-btn primary" onClick={() => void go(address)}>
                Abrir {address}
              </button>
            )}
          </div>
        )}
      </div>
      <div className={`dz-console${consoleOpen ? " open" : ""}`}>
        <button className="dz-console-head" aria-expanded={consoleOpen} onClick={() => setConsoleOpen((v) => !v)}>
          {consoleOpen ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
          Consola
          <span className={errors ? "dz-count err" : "dz-count"}>{errors} {errors === 1 ? "error" : "errores"}</span>
          <span className={warnings ? "dz-count warn" : "dz-count"}>{warnings} {warnings === 1 ? "aviso" : "avisos"}</span>
          <span className="spacer" />
          {opened && <span className="dz-scale">{fit ? `${vpText} · ${Math.round(fit.scale * 100)} %` : vpText}</span>}
          {grid !== "off" && (
            <span className="dz-hint">
              <Grid3x3 size={12} /> {grid === "8px" ? "8 px" : "12 col"}
            </span>
          )}
        </button>
        {consoleOpen && (
          <ol className="dz-console-list" aria-label="Mensajes de consola">
            {lines.length === 0 && <li className="dz-console-empty">Sin mensajes desde la última carga.</li>}
            {lines.map((l, i) => (
              <li key={i} className={`lvl-${l.level}`}>
                {l.text}
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
