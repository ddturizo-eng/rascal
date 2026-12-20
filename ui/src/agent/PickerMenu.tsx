import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";

export interface PickerItem {
  value: string;
  label: string;
  /** Segunda línea: descripción o alcance. */
  detail?: string;
  /** Texto en monoespaciada a la derecha (id exacto, atajo). */
  meta?: string;
  badges?: { text: string; tone?: "ok" | "warn" | "muted" }[];
  disabled?: boolean;
  /** Por qué está deshabilitado (título al pasar el ratón). */
  reason?: string;
  /** Grupo con cabecera propia; los ítems sin grupo van primero. */
  group?: string;
}

/**
 * Selector desplegable con detalle por opción, que un `<select>` nativo no muestra. Se abre
 * hacia arriba (vive junto a Enviar), se navega con flechas, Intro y Esc, y `hotkey` lo abre
 * con Alt+tecla.
 */
export function PickerMenu({
  label,
  icon,
  value,
  items,
  onPick,
  buttonText,
  buttonHint,
  title,
  disabled,
  danger,
  hotkey,
  header,
  footer,
  search,
  className,
}: {
  /** Nombre accesible del botón (y del menú). */
  label: string;
  icon: ReactNode;
  value: string;
  items: PickerItem[];
  onPick: (value: string) => void;
  buttonText: string;
  /** Texto secundario en el botón; se oculta en anchos estrechos. */
  buttonHint?: string;
  title?: string;
  disabled?: boolean;
  danger?: boolean;
  hotkey?: string;
  header?: ReactNode;
  footer?: ReactNode;
  /** Caja de búsqueda arriba del menú: recibe el foco al abrir; ↓ baja a la lista e Intro elige la primera. */
  search?: { value: string; onChange: (value: string) => void; placeholder: string };
  /** Clase extra del contenedor (p. ej. para que no se encoja). */
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [focus, setFocus] = useState(0);
  // Con búsqueda, el foco empieza en la caja y pasa a la lista con ↓.
  const [inList, setInList] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const id = useId();
  const enabled = items.map((it, i) => (it.disabled ? -1 : i)).filter((i) => i >= 0);

  const show = () => {
    if (disabled) return;
    const cur = items.findIndex((it) => it.value === value);
    setFocus(cur >= 0 && !items[cur].disabled ? cur : (enabled[0] ?? 0));
    setInList(false);
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    addEventListener("mousedown", close);
    return () => removeEventListener("mousedown", close);
  }, [open]);

  useEffect(() => {
    if (!hotkey) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === hotkey) {
        e.preventDefault();
        if (open) setOpen(false);
        else show();
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });

  useEffect(() => {
    if (!open) return;
    if (search && !inList) searchRef.current?.focus();
    else listRef.current?.querySelector<HTMLElement>(`[data-index="${focus}"]`)?.focus();
  }, [open, focus, inList]);

  const pick = (it: PickerItem) => {
    if (it.disabled) return;
    setOpen(false);
    if (it.value !== value) onPick(it.value);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
      ref.current?.querySelector("button")?.focus();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const pos = enabled.indexOf(focus);
      const next = e.key === "ArrowDown" ? enabled[(pos + 1) % enabled.length] : enabled[(pos - 1 + enabled.length) % enabled.length];
      if (next != null) setFocus(next);
    }
  };

  let lastGroup: string | undefined;
  return (
    <div className={className ? `pk ${className}` : "pk"} ref={ref}>
      <button
        type="button"
        className={`pk-btn${danger ? " danger" : ""}`}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        title={title}
        disabled={disabled}
        data-value={value}
        onClick={() => (open ? setOpen(false) : show())}
      >
        {icon}
        <span className="pk-text">{buttonText}</span>
        {buttonHint && <span className="pk-hint">{buttonHint}</span>}
        <ChevronDown size={11} className="pk-caret" />
      </button>
      {open && (
        <div className={`pk-menu${search ? " wide" : ""}`} role="menu" id={id} aria-label={label} ref={listRef} onKeyDown={onKeyDown}>
          {search && (
            <input
              ref={searchRef}
              className="pk-search"
              type="search"
              aria-label={search.placeholder}
              placeholder={search.placeholder}
              value={search.value}
              onChange={(e) => search.onChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown" && enabled.length) {
                  e.preventDefault();
                  e.stopPropagation();
                  setFocus(enabled[0]);
                  setInList(true);
                } else if (e.key === "Enter" && enabled.length) {
                  e.preventDefault();
                  pick(items[enabled[0]]);
                } else if (e.key === "ArrowUp") {
                  e.stopPropagation();
                }
              }}
            />
          )}
          {header}
          {items.map((it, i) => {
            const heading = it.group !== lastGroup && it.group ? it.group : null;
            lastGroup = it.group;
            return (
              <div key={it.value} className="pk-group-wrap">
                {heading && <div className="pk-group">{heading}</div>}
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={it.value === value}
                  aria-disabled={it.disabled || undefined}
                  data-value={it.value}
                  data-index={i}
                  tabIndex={i === focus ? 0 : -1}
                  className={`pk-item${it.disabled ? " disabled" : ""}`}
                  title={it.disabled ? it.reason : it.detail}
                  onClick={() => pick(it)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      pick(it);
                    }
                  }}
                >
                  <span className="pk-check">{it.value === value && <Check size={12} />}</span>
                  <span className="pk-body">
                    <span className="pk-line">
                      <span className="pk-label">{it.label}</span>
                      {it.badges?.map((b) => (
                        <span key={b.text} className={`pk-badge ${b.tone ?? "muted"}`}>
                          {b.text}
                        </span>
                      ))}
                      {it.meta && <code className="pk-meta">{it.meta}</code>}
                    </span>
                    {(it.disabled ? it.reason : it.detail) && <span className="pk-detail">{it.disabled ? it.reason : it.detail}</span>}
                  </span>
                </button>
              </div>
            );
          })}
          {footer}
        </div>
      )}
    </div>
  );
}
