import { useEffect, useRef, useState } from "react";
import { ImageIcon } from "lucide-react";
import { invoke, isTauri } from "@tauri-apps/api/core";

/**
 * Fondo de la ventana y vidrio de los paneles.
 * - mica: el efecto de Windows 11 (deja ver el escritorio).
 * - gradient: degradado oscuro con luz cálida, sin imágenes.
 * - image: imagen elegida por el usuario, guardada en la carpeta de datos de la app.
 * Las preferencias viven en localStorage; la imagen, en disco (puede pesar varios MB).
 */
export type Background = "mica" | "gradient" | "image";

export interface Appearance {
  background: Background;
  /** Opacidad de los paneles sobre el fondo, de 0.3 a 0.95. */
  panelAlpha: number;
  /** Desenfoque detrás de los paneles. Cuesta GPU; se puede apagar. */
  blur: boolean;
}

const KEY = "rascal.appearance.v1";
const DEFAULTS: Appearance = { background: "gradient", panelAlpha: 0.6, blur: true };

function load(): Appearance {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...DEFAULTS, ...JSON.parse(raw) };
  } catch {
    /* sin almacenamiento: valores por defecto */
  }
  return DEFAULTS;
}

function persist(a: Appearance) {
  try {
    localStorage.setItem(KEY, JSON.stringify(a));
  } catch {
    /* ignorar */
  }
}

let imageUrl: string | null = null;

async function loadImage(): Promise<string | null> {
  if (!isTauri()) return null;
  const bytes = await invoke<ArrayBuffer>("wallpaper_get").catch(() => new ArrayBuffer(0));
  if (imageUrl) URL.revokeObjectURL(imageUrl);
  imageUrl = bytes.byteLength ? URL.createObjectURL(new Blob([bytes])) : null;
  return imageUrl;
}

function apply(a: Appearance, image: string | null) {
  const root = document.documentElement;
  const bg = a.background === "image" && !image ? "gradient" : a.background;
  root.dataset.bg = bg;
  root.dataset.blur = a.blur ? "on" : "off";
  root.style.setProperty("--panel-alpha", String(a.panelAlpha));
  if (image) root.style.setProperty("--wallpaper-image", `url("${image}")`);
  else root.style.removeProperty("--wallpaper-image");
}

export function useAppearance() {
  const [appearance, setAppearance] = useState<Appearance>(load);
  const [image, setImage] = useState<string | null>(null);

  useEffect(() => {
    void loadImage().then(setImage);
  }, []);

  useEffect(() => {
    apply(appearance, image);
    persist(appearance);
  }, [appearance, image]);

  const update = (patch: Partial<Appearance>) => setAppearance((a) => ({ ...a, ...patch }));

  const pickImage = async (file: File) => {
    await invoke("wallpaper_set", new Uint8Array(await file.arrayBuffer()));
    setImage(await loadImage());
    update({ background: "image" });
  };

  const clearImage = async () => {
    await invoke("wallpaper_clear");
    setImage(await loadImage());
    update({ background: "gradient" });
  };

  return { appearance, image, update, pickImage, clearImage };
}

const OPTIONS: { id: Background; label: string }[] = [
  { id: "gradient", label: "Degradado" },
  { id: "image", label: "Imagen" },
  { id: "mica", label: "Mica" },
];

/** Avisos de escritorio: Rust los manda; aquí solo se activan o apagan. */
function NotificationsToggle({ onError }: { onError: (e: string) => void }) {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    if (isTauri()) void invoke<boolean>("notifications_get").then(setOn, (e) => onError(String(e)));
  }, [onError]);
  if (on === null) return null;
  return (
    <label className="check" title="Aprobaciones pendientes, turnos terminados o fallidos, y checks terminados. Solo cuando Rascal no está en primer plano.">
      <input
        type="checkbox"
        checked={on}
        onChange={(e) => {
          const next = e.target.checked;
          setOn(next);
          invoke("notifications_set", { enabled: next }).catch((err) => {
            setOn(!next);
            onError(String(err));
          });
        }}
      />
      Avisos de escritorio cuando Rascal está en segundo plano
    </label>
  );
}

export function AppearanceMenu() {
  const { appearance, image, update, pickImage, clearImage } = useAppearance();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    addEventListener("mousedown", close);
    return () => removeEventListener("mousedown", close);
  }, [open]);

  const choose = (id: Background) => {
    if (id === "image" && !image) file.current?.click();
    else update({ background: id });
  };

  return (
    <div className="menu-wrap" ref={ref}>
      <button className="tb-btn icon" title="Apariencia y avisos" aria-label="Apariencia y avisos" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <ImageIcon size={14} />
      </button>
      {open && (
        <div className="menu settings" role="dialog" aria-label="Apariencia y avisos">
          <div className="field-label">Fondo</div>
          <div className="seg" role="group" aria-label="Fondo">
            {OPTIONS.map((o) => (
              <button key={o.id} aria-pressed={appearance.background === o.id} onClick={() => choose(o.id)}>
                {o.label}
              </button>
            ))}
          </div>
          <div className="row-actions">
            <button className="tb-btn" onClick={() => file.current?.click()}>
              {image ? "Cambiar imagen…" : "Elegir imagen…"}
            </button>
            {image && (
              <button className="tb-btn" onClick={() => void clearImage().catch((e) => setError(String(e)))}>
                Quitar
              </button>
            )}
          </div>
          <label className="field">
            <span className="field-label">
              Opacidad de paneles <span className="hint">{Math.round(appearance.panelAlpha * 100)}%</span>
            </span>
            <input
              type="range"
              min={0.3}
              max={0.95}
              step={0.05}
              value={appearance.panelAlpha}
              onChange={(e) => update({ panelAlpha: Number(e.target.value) })}
            />
          </label>
          <label className="check">
            <input type="checkbox" checked={appearance.blur} onChange={(e) => update({ blur: e.target.checked })} />
            Desenfoque detrás de los paneles
          </label>
          <NotificationsToggle onError={setError} />
          {error && <div className="error">{error}</div>}
          <input
            ref={file}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/avif"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void pickImage(f).then(() => setError(null), (err) => setError(String(err)));
            }}
          />
        </div>
      )}
    </div>
  );
}
