import { type RefObject, useEffect, useRef } from "react";
import { overlayOpened } from "./design/native";

/**
 * Cierra un menú o diálogo emergente al pulsar fuera de `ref` o con Escape. Con Escape, si el
 * foco estaba dentro, vuelve al botón que lo abre (el `[aria-expanded]` de `ref`), para que el
 * teclado no se pierda en el documento.
 */
export function useDismiss(open: boolean, onClose: () => void, ref: RefObject<HTMLElement | null>) {
  const latest = useRef(onClose);
  latest.current = onClose;
  useEffect(() => {
    const close = () => latest.current();
    if (!open) return;
    const outside = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const box = ref.current;
      if (box?.contains(document.activeElement)) box.querySelector<HTMLElement>("[aria-expanded]")?.focus();
      close();
    };
    addEventListener("mousedown", outside);
    addEventListener("keydown", esc);
    // Abierto, oculta las vistas nativas de Design, que taparían el menú.
    const closed = overlayOpened();
    return () => {
      closed();
      removeEventListener("mousedown", outside);
      removeEventListener("keydown", esc);
    };
  }, [open, ref]);
}
