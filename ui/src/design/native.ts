import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { type RefObject, useEffect, useRef } from "react";
import { create } from "zustand";

export type ViewKind = "refs" | "preview";

/**
 * Las vistas de Design son webviews nativos encima de la ventana: nada de React puede pintarse
 * sobre ellos. Mientras hay un menú o diálogo emergente abierto (`useDismiss` los cuenta) o se
 * arrastra un panel del dock, se ocultan para no tapar lo que el usuario está usando.
 */
export const useNativeVeil = create<{ overlays: number; dragging: boolean }>(() => ({ overlays: 0, dragging: false }));

export function overlayOpened() {
  useNativeVeil.setState((s) => ({ overlays: s.overlays + 1 }));
  return () => useNativeVeil.setState((s) => ({ overlays: Math.max(0, s.overlays - 1) }));
}

// Arrastrar una pestaña del dock usa drag and drop nativo de HTML.
if (typeof window !== "undefined") {
  addEventListener("dragstart", () => useNativeVeil.setState({ dragging: true }), true);
  addEventListener("dragend", () => useNativeVeil.setState({ dragging: false }), true);
  addEventListener("drop", () => useNativeVeil.setState({ dragging: false }), true);
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Coloca la vista `kind` sobre `host` (o sobre `box`, un rectángulo en píxeles CSS relativo a
 * `host`, para centrar un viewport más pequeño que el panel). Sigue al panel en cada fotograma
 * mientras está visible: un borde del dock que se arrastra lo mueve sin cambiar su tamaño, y eso
 * no lo avisa `ResizeObserver`. Solo llama a Rust cuando algo cambia.
 */
export function useNativeView(kind: ViewKind, host: RefObject<HTMLElement | null>, active: boolean, box?: Box | null) {
  const veil = useNativeVeil((s) => s.overlays > 0 || s.dragging);
  const boxRef = useRef(box);
  boxRef.current = box;
  useEffect(() => {
    const show = active && !veil;
    let last = "";
    let frame = 0;
    const place = (visible: boolean) => {
      const el = host.current;
      const r = el?.getBoundingClientRect();
      const b = boxRef.current;
      const dpr = devicePixelRatio || 1;
      const rect = r && visible ? (b ? { x: r.left + b.x, y: r.top + b.y, width: b.width, height: b.height } : { x: r.left, y: r.top, width: r.width, height: r.height }) : null;
      const args = rect
        ? { kind, x: rect.x * dpr, y: rect.y * dpr, width: rect.width * dpr, height: rect.height * dpr, visible: document.visibilityState === "visible" }
        : { kind, x: 0, y: 0, width: 0, height: 0, visible: false };
      const key = JSON.stringify(args);
      if (key === last) return;
      last = key;
      void invoke("design_bounds", args).catch(() => {});
    };
    const tick = () => {
      place(true);
      frame = requestAnimationFrame(tick);
    };
    if (show) tick();
    else place(false);
    return () => {
      cancelAnimationFrame(frame);
      void invoke("design_bounds", { kind, x: 0, y: 0, width: 0, height: 0, visible: false }).catch(() => {});
    };
  }, [kind, host, active, veil]);
}

export interface PageState {
  url: string;
  loading: boolean;
  title: string;
}

/** Dirección, carga y título de la vista, según los eventos de Rust. */
export function onPage(kind: ViewKind, cb: (p: Partial<PageState>) => void) {
  const offs = [
    listen<{ kind: string; url: string; loading: boolean }>("design://page", (e) => e.payload.kind === kind && cb({ url: e.payload.url, loading: e.payload.loading })),
    listen<{ kind: string; title: string }>("design://title", (e) => e.payload.kind === kind && cb({ title: e.payload.title })),
  ];
  return () => offs.forEach((p) => void p.then((off) => off()));
}

export const cdp = <T = unknown>(kind: ViewKind, method: string, params: Record<string, unknown> = {}) =>
  invoke<T>("design_cdp", { kind, method, params });

/** Ejecuta una expresión en la página y devuelve su valor (espera promesas). */
export async function evaluate<T>(kind: ViewKind, expression: string): Promise<T | undefined> {
  const r = await cdp<{ result?: { value?: T }; exceptionDetails?: { text?: string } }>(kind, "Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text ?? "falló en la página");
  return r.result?.value;
}

/**
 * Recorte con el ratón dentro de la página: una capa encima que dibuja el rectángulo. Devuelve el
 * recorte en píxeles CSS del documento (lo que pide `Page.captureScreenshot`), o `null` con
 * Escape o un recorte de menos de 8 px. La capa se quita antes de resolver.
 */
export const CROP_SCRIPT = `new Promise((done) => {
  const z = 2147483647, layer = document.createElement("div"), box = document.createElement("div"), tip = document.createElement("div");
  layer.style.cssText = "position:fixed;inset:0;z-index:" + z + ";cursor:crosshair;background:rgba(0,0,0,.25)";
  box.style.cssText = "position:fixed;border:1px solid #8fc8ff;background:rgba(143,200,255,.12);box-shadow:0 0 0 9999px rgba(0,0,0,.35);display:none;pointer-events:none";
  tip.style.cssText = "position:fixed;left:50%;top:12px;transform:translateX(-50%);padding:6px 10px;border-radius:6px;background:#111;color:#eee;font:13px system-ui;pointer-events:none";
  tip.textContent = "Arrastra para recortar · Esc cancela";
  layer.append(box, tip); document.documentElement.append(layer);
  let start = null;
  const finish = (r) => { layer.remove(); removeEventListener("keydown", key, true); requestAnimationFrame(() => requestAnimationFrame(() => done(r))); };
  const key = (e) => { if (e.key === "Escape") { e.preventDefault(); finish(null); } };
  addEventListener("keydown", key, true);
  layer.addEventListener("mousedown", (e) => { start = [e.clientX, e.clientY]; box.style.display = "block"; tip.remove(); });
  layer.addEventListener("mousemove", (e) => {
    if (!start) return;
    const x = Math.min(start[0], e.clientX), y = Math.min(start[1], e.clientY);
    Object.assign(box.style, { left: x + "px", top: y + "px", width: Math.abs(e.clientX - start[0]) + "px", height: Math.abs(e.clientY - start[1]) + "px" });
  });
  layer.addEventListener("mouseup", (e) => {
    const x = Math.min(start[0], e.clientX), y = Math.min(start[1], e.clientY), w = Math.abs(e.clientX - start[0]), h = Math.abs(e.clientY - start[1]);
    const v = window.visualViewport;
    finish(w < 8 || h < 8 ? null : { x: x + (v ? v.pageLeft : scrollX), y: y + (v ? v.pageTop : scrollY), width: w, height: h });
  });
})`;

/** Rejilla encima de la página: 8 px o 12 columnas (márgenes y medianil de 16 px). */
export function gridScript(kind: "off" | "8px" | "12col") {
  const css =
    kind === "8px"
      ? "background-image:linear-gradient(rgba(255,60,120,.18) 1px,transparent 1px),linear-gradient(90deg,rgba(255,60,120,.18) 1px,transparent 1px);background-size:8px 8px"
      : "display:grid;grid-template-columns:repeat(12,1fr);gap:16px;padding:0 16px";
  const cols = kind === "12col" ? `for (let i = 0; i < 12; i++) { const c = document.createElement("div"); c.style.background = "rgba(255,60,120,.1)"; g.append(c); }` : "";
  return `(() => {
    document.getElementById("__rascal_grid")?.remove();
    if (${JSON.stringify(kind)} === "off") return true;
    const g = document.createElement("div");
    g.id = "__rascal_grid";
    g.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483646;${css}";
    ${cols}
    document.documentElement.append(g);
    return true;
  })()`;
}
