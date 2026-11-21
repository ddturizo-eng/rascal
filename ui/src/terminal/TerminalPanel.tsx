import { useEffect, useRef } from "react";
import type { IDockviewPanelProps } from "dockview-react";
import { attachSession, type TermParams } from "./registry";

export function TerminalPanel({ api, params }: IDockviewPanelProps<TermParams>) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = host.current!;
    const session = attachSession(api.id, el, params);
    const ro = new ResizeObserver(() => {
      if (el.clientWidth > 0 && el.clientHeight > 0) session.fit.fit();
    });
    ro.observe(el);
    const focus = api.onDidActiveChange(({ isActive }) => {
      if (isActive) session.term.focus();
    });
    return () => {
      ro.disconnect();
      focus.dispose();
      // No se destruye: la sesión sobrevive a cambios de layout (ver registry.ts).
      session.term.element?.remove();
    };
  }, [api]);

  return <div className="term-host" ref={host} />;
}
