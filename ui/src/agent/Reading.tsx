import { useRef, useState } from "react";
import { useDismiss } from "../useDismiss";
import { Type } from "lucide-react";
import { create } from "zustand";

/** Ancho de la columna de lectura de la conversación. `full`: todo el panel. */
export type ReadWidth = "narrow" | "comfort" | "wide" | "full";

const WIDTHS: { value: ReadWidth; label: string; px: number | null }[] = [
  { value: "narrow", label: "Estrecho", px: 680 },
  { value: "comfort", label: "Cómodo", px: 880 },
  { value: "wide", label: "Amplio", px: 1120 },
  { value: "full", label: "Todo el panel", px: null },
];
const SIZES = [13, 14, 15, 16, 17];
const KEY = "rascal.reading.v1";

interface Reading {
  width: ReadWidth;
  size: number;
  set: (r: Partial<Pick<Reading, "width" | "size">>) => void;
}

function load(): Pick<Reading, "width" | "size"> {
  try {
    const r = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return {
      width: WIDTHS.some((w) => w.value === r.width) ? r.width : "comfort",
      size: SIZES.includes(r.size) ? r.size : 14,
    };
  } catch {
    return { width: "comfort", size: 14 };
  }
}

/** Preferencia de lectura, la misma en todos los proyectos. */
export const useReading = create<Reading>((set, get) => ({
  ...load(),
  set: (r) => {
    set(r);
    try {
      localStorage.setItem(KEY, JSON.stringify({ width: get().width, size: get().size }));
    } catch {
      /* sin almacenamiento: vale para esta ventana */
    }
  },
}));

/** Variables CSS de la conversación según la preferencia. */
export function readingStyle(width: ReadWidth, size: number): React.CSSProperties {
  const px = WIDTHS.find((w) => w.value === width)?.px;
  return { ["--read-width" as string]: px ? `${px}px` : "100%", ["--read-size" as string]: `${size}px` };
}

/** Botón de la cabecera de Sesión: ancho de la columna y tamaño del texto. */
export function ReadingMenu() {
  const { width, size, set } = useReading();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(open, () => setOpen(false), ref);
  return (
    <div className="rd" ref={ref}>
      <button className={`tb-btn icon ${open ? "on" : ""}`} title="Lectura: ancho de la columna y tamaño del texto" aria-label="Lectura" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Type size={13} />
      </button>
      {open && (
        <div className="menu rd-menu" role="dialog" aria-label="Lectura">
          <div className="rd-label">Ancho de la columna</div>
          <div className="rd-seg" role="radiogroup" aria-label="Ancho de la columna">
            {WIDTHS.map((w) => (
              <button key={w.value} role="radio" aria-checked={width === w.value} className={width === w.value ? "on" : ""} onClick={() => set({ width: w.value })}>
                {w.label}
              </button>
            ))}
          </div>
          <div className="rd-label">Tamaño del texto</div>
          <div className="rd-seg" role="radiogroup" aria-label="Tamaño del texto">
            {SIZES.map((s) => (
              <button key={s} role="radio" aria-checked={size === s} className={size === s ? "on" : ""} onClick={() => set({ size: s })} style={{ fontSize: s - 1 }}>
                {s}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
