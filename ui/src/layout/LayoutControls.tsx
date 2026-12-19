import { useRef, useState } from "react";
import type { DockviewApi, DockviewGroupPanel, IDockviewHeaderActionsProps } from "dockview-react";
import {
  Check,
  LayoutGrid,
  Maximize2,
  Minimize2,
  PanelBottomClose,
  PanelBottomOpen,
  PanelLeftClose,
  PanelLeftOpen,
  PictureInPicture2,
  RotateCcw,
  Save,
  SquareArrowDownLeft,
  Trash2,
} from "lucide-react";
import { PRESETS, collapse, expand, naturalAxis, useLayout, type PresetId } from "./dock";
import { useDismiss } from "../useDismiss";

/** Botones a la derecha de las pestañas de cada grupo: colapsar, enfocar y sacar a flotante. */
export function GroupActions({ api, containerApi, group }: IDockviewHeaderActionsProps) {
  const collapsed = useLayout((s) => s.collapsed[group.id]);
  const maximized = useLayout((s) => s.maximized) && api.isMaximized();
  const location = api.location.type;
  const g = group as DockviewGroupPanel;

  if (collapsed) {
    const Icon = collapsed.axis === "x" ? PanelLeftOpen : PanelBottomOpen;
    return (
      <div className="grp-actions">
        <button className="grp-btn" title="Restaurar (o clic en su pestaña)" aria-label="Restaurar" onClick={() => expand(containerApi, g)}>
          <Icon size={15} />
        </button>
      </div>
    );
  }

  const axis = location === "grid" && api.width && api.height ? naturalAxis(g) : "y";
  const CollapseIcon = axis === "x" ? PanelLeftClose : PanelBottomClose;
  return (
    <div className="grp-actions">
      {location === "grid" && !maximized && (
        <button className="grp-btn" title="Minimizar a su cabecera (doble clic en el divisor también)" aria-label="Minimizar" onClick={() => collapse(containerApi, g, axis)}>
          <CollapseIcon size={15} />
        </button>
      )}
      {location === "grid" && (
        <button
          className="grp-btn"
          aria-pressed={maximized}
          title={maximized ? "Salir del enfoque (Ctrl+Mayús+Intro)" : "Enfocar: ocupa todo el dock (Ctrl+Mayús+Intro)"}
          aria-label={maximized ? "Salir del enfoque" : "Enfocar"}
          onClick={() => (maximized ? api.exitMaximized() : api.maximize())}
        >
          {maximized ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
        </button>
      )}
      {location === "grid" && !maximized && (
        <button className="grp-btn" title="Sacar a una ventana flotante dentro del dock" aria-label="Flotante" onClick={() => floatGroup(containerApi, g)}>
          <PictureInPicture2 size={15} />
        </button>
      )}
      {location === "floating" && (
        <button
          className="grp-btn"
          title="Volver a acoplar en el dock"
          aria-label="Acoplar"
          onClick={() => api.moveTo({ position: api.width > api.height ? "bottom" : "right" })}
        >
          <SquareArrowDownLeft size={15} />
        </button>
      )}
    </div>
  );
}

/** Ventana flotante centrada, con un tamaño cómodo y dentro del dock. */
function floatGroup(api: DockviewApi, g: DockviewGroupPanel) {
  const width = Math.min(Math.max(g.api.width, 420), api.width - 80);
  const height = Math.min(Math.max(g.api.height, 280), api.height - 80);
  api.addFloatingGroup(g, { position: { left: Math.round((api.width - width) / 2), top: Math.round((api.height - height) / 3) }, width, height });
}

/** Menú de espacios: incorporados, guardados por el usuario y restablecer. */
export function SpacesMenu({
  onPreset,
  onApply,
  onSave,
  onDelete,
  onReset,
  panels,
  onPanel,
}: {
  onPreset: (id: PresetId) => void;
  onApply: (name: string) => void;
  onSave: (name: string) => void;
  onDelete: (name: string) => void;
  onReset: () => void;
  /** Paneles que se pueden abrir, con si ya están en el dock. */
  panels: () => { id: string; label: string; present: boolean }[];
  onPanel: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const spaces = useLayout((s) => s.spaces);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(open, () => setOpen(false), ref);
  const done = () => {
    setOpen(false);
    setNaming(false);
    setName("");
  };
  const exists = spaces.some((s) => s.name === name.trim());
  return (
    <div className="menu-wrap" ref={ref}>
      <button className="tb-btn" title="Espacios: layouts guardados y atajos de enfoque" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <LayoutGrid size={14} /> Espacios
      </button>
      {open && (
        <div className="menu spaces-menu" role="menu">
          <div className="menu-label">Incorporados</div>
          {PRESETS.map((p) => (
            <button
              key={p.id}
              role="menuitem"
              onClick={() => {
                onPreset(p.id);
                done();
              }}
            >
              <span>{p.label}</span>
              <span className="hint">{p.hint}</span>
            </button>
          ))}
          <div className="menu-label">Guardados</div>
          {!spaces.length && <div className="menu-empty">Guarda el layout actual para volver a él con un clic.</div>}
          {spaces.map((s) => (
            <div key={s.name} className="menu-row">
              <button
                role="menuitem"
                onClick={() => {
                  onApply(s.name);
                  done();
                }}
              >
                <span>{s.name}</span>
              </button>
              <button className="grp-btn" title={`Borrar «${s.name}»`} aria-label={`Borrar ${s.name}`} onClick={() => onDelete(s.name)}>
                <Trash2 size={12} />
              </button>
            </div>
          ))}
          {naming ? (
            <form
              className="menu-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (!name.trim()) return;
                onSave(name.trim());
                done();
              }}
            >
              <input autoFocus value={name} placeholder="Nombre del espacio" aria-label="Nombre del espacio" onChange={(e) => setName(e.target.value)} />
              <button className="tb-btn" type="submit" disabled={!name.trim()} title={exists ? "Sustituye el guardado con ese nombre" : "Guardar"}>
                {exists ? "Sustituir" : <Check size={15} />}
              </button>
            </form>
          ) : (
            <button role="menuitem" onClick={() => setNaming(true)}>
              <span className="menu-icon">
                <Save size={15} /> Guardar el layout actual…
              </span>
            </button>
          )}
          <div className="menu-label">Paneles</div>
          {panels().map((p) => (
            <button
              key={p.id}
              role="menuitem"
              onClick={() => {
                onPanel(p.id);
                done();
              }}
            >
              <span className="menu-icon">
                <span className="menu-check">{p.present && <Check size={12} />}</span>
                {p.label}
              </span>
            </button>
          ))}
          <div className="menu-sep" />
          <button
            role="menuitem"
            onClick={() => {
              onReset();
              done();
            }}
          >
            <span className="menu-icon">
              <RotateCcw size={15} /> Restablecer layout
            </span>
            <span className="hint">Ctrl+Mayús+0</span>
          </button>
        </div>
      )}
    </div>
  );
}
