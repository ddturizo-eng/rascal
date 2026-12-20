import { useEffect, useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";

/** Copia al portapapeles y lo confirma un momento en el propio botón. Con `children`, botón con texto. */
export function CopyButton({ text, label, className = "tb-btn icon", children }: { text: string; label: string; className?: string; children?: ReactNode }) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(false), 1200);
    return () => clearTimeout(t);
  }, [done]);
  return (
    <button
      type="button"
      className={className}
      title={done ? "Copiado" : label}
      aria-label={done ? "Copiado" : label}
      onClick={(e) => {
        e.stopPropagation();
        void navigator.clipboard.writeText(text).then(() => setDone(true), () => undefined);
      }}
    >
      {done ? <Check size={12} /> : <Copy size={12} />}
      {children && (done ? " Copiado" : children)}
    </button>
  );
}
