import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Play, Square } from "lucide-react";
import { useProjectList } from "../projects";
import { openPanel } from "../panels";
import { isActive, serviceKey, statusLabel, useServices, type Status } from "./store";

function dotClass(s: Status | undefined) {
  switch (s?.state) {
    case "ready":
      return "dot ok";
    case "running":
    case "stopping":
      return "dot busy";
    case "failed":
    case "timedOut":
      return "dot bad";
    case "exited":
      return s.code === 0 ? "dot" : "dot bad";
    case "stopped":
      return s.confirmed ? "dot" : "dot bad";
    default:
      return "dot";
  }
}

function time(ts: number) {
  return new Date(ts).toLocaleTimeString([], { hour12: false });
}

export function ServicesPanel() {
  const projects = useProjectList();
  const [selected, setSelected] = useState<string | null>(null);
  const runs = useServices((s) => s.runs);
  const start = useServices((s) => s.start);
  const stop = useServices((s) => s.stop);
  const logRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    const first = projects.flatMap((p) => p.services.map((s) => serviceKey(p.id, s.name)))[0];
    setSelected((cur) => cur ?? first ?? null);
  }, [projects]);

  const run = selected ? runs[selected] : undefined;
  const lines = run?.logs ?? [];

  // Desplazamiento automático solo si el usuario está al final.
  useLayoutEffect(() => {
    const el = logRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [lines.length, selected]);

  const withServices = projects.filter((p) => p.services.length > 0);

  return (
    <div className="services">
      <div className="svc-list">
        {withServices.length === 0 && (
          <div className="svc-empty">
            Sin servicios: procesos largos del proyecto (servidor de desarrollo, API) que Rascal arranca, vigila y detiene.
            <button className="tb-btn" onClick={() => openPanel("settings")}>
              Configurar en Ajustes
            </button>
          </div>
        )}
        {withServices.map((p) => (
          <div key={p.id}>
            <div className="label">{p.name}</div>
            {p.services.map((s) => {
              const key = serviceKey(p.id, s.name);
              const st = runs[key]?.status;
              const active = isActive(st);
              return (
                <div
                  key={key}
                  className={`row svc ${selected === key ? "sel" : ""}`}
                  onClick={() => setSelected(key)}
                  title={statusLabel(st)}
                >
                  <span className={dotClass(st)} />
                  <span className="svc-name">{s.name}</span>
                  <span className="svc-state">{statusLabel(st)}</span>
                  <button
                    className="svc-btn"
                    title={active ? "Detener" : "Iniciar"}
                    disabled={st?.state === "stopping"}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelected(key);
                      void (active ? stop(key) : start(p.id, s.name));
                    }}
                  >
                    {active ? <Square size={12} /> : <Play size={12} />}
                  </button>
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <div
        className="svc-log"
        ref={logRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
      >
        {!selected && <div className="svc-empty">Elige un servicio.</div>}
        {selected && lines.length === 0 && <div className="svc-empty">Sin salida todavía.</div>}
        {lines.map((l) => (
          <div key={l.seq} className={`log-line ${l.stream}`}>
            <span className="ts">{time(l.ts)}</span>
            <span className="txt">{l.text}</span>
          </div>
        ))}
        {/* El backend ya escribe el error en el log; se muestra aparte solo si no llegó (por ejemplo, proyecto inexistente). */}
        {run?.status.state === "failed" && lines[lines.length - 1]?.text !== run.status.error && (
          <div className="log-line stderr">{run.status.error}</div>
        )}
      </div>
    </div>
  );
}
