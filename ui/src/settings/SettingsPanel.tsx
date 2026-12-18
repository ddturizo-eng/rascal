import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Plus, Trash2 } from "lucide-react";
import { setProjectServices, setProjectShell, useCurrentProject, useProjectList, type Project, type ServiceConfig } from "../projects";

/** Separa argumentos por espacios; las comillas dobles agrupan uno con espacios. */
export function parseArgs(text: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  let has = false;
  for (const ch of text) {
    if (ch === '"') {
      quoted = !quoted;
      has = true;
    } else if (/\s/.test(ch) && !quoted) {
      if (has) out.push(cur);
      cur = "";
      has = false;
    } else {
      cur += ch;
      has = true;
    }
  }
  if (has) out.push(cur);
  return out;
}

export function formatArgs(args: string[]): string {
  return args.map((a) => (a === "" || /[\s"]/.test(a) ? `"${a.replace(/"/g, "")}"` : a)).join(" ");
}

/** Avisos de escritorio: Rust los manda; aquí solo se activan o apagan. */
function NotificationsToggle() {
  const [on, setOn] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (isTauri()) void invoke<boolean>("notifications_get").then(setOn, (e) => setError(String(e)));
  }, []);
  return (
    <>
      {on !== null && (
        <label className="check">
          <input
            type="checkbox"
            checked={on}
            onChange={(e) => {
              const next = e.target.checked;
              setOn(next);
              setError(null);
              invoke("notifications_set", { enabled: next }).catch((err) => {
                setOn(!next);
                setError(String(err));
              });
            }}
          />
          Avisos de escritorio cuando Rascal está en segundo plano
        </label>
      )}
      <p className="st-hint">Aprobaciones pendientes, turnos terminados o fallidos, cierre del agente y checks terminados.</p>
      {error && <div className="error">{error}</div>}
    </>
  );
}

const SHELLS = [
  { id: "", label: "Predeterminado (pwsh si está instalado; si no, Windows PowerShell)" },
  { id: "pwsh", label: "PowerShell 7 (pwsh)" },
  { id: "powershell", label: "Windows PowerShell" },
  { id: "cmd", label: "Símbolo del sistema (cmd)" },
];

function ShellForm({ project }: { project: Project }) {
  const saved = project.shell ?? "";
  const known = SHELLS.some((s) => s.id === saved);
  const [choice, setChoice] = useState(known ? saved : "custom");
  const [custom, setCustom] = useState(known ? "" : saved);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const value = choice === "custom" ? custom.trim() : choice;
  const dirty = value !== saved;
  return (
    <form
      className="st-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setError(null);
        try {
          await setProjectShell(project.id, value || null);
          setDone(true);
        } catch (err) {
          setError(String(err));
        }
      }}
    >
      <label className="st-field">
        <span>Shell de las terminales</span>
        <select
          value={choice}
          onChange={(e) => {
            setChoice(e.target.value);
            setDone(false);
          }}
        >
          {SHELLS.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
          <option value="custom">Otro ejecutable…</option>
        </select>
      </label>
      {choice === "custom" && (
        <label className="st-field">
          <span>Ejecutable</span>
          <input
            value={custom}
            placeholder="C:\Program Files\Git\bin\bash.exe"
            onChange={(e) => {
              setCustom(e.target.value);
              setDone(false);
            }}
          />
        </label>
      )}
      <div className="st-foot">
        <span className="st-hint">Vale para las terminales nuevas; las abiertas siguen con el suyo.</span>
        <span className="spacer" />
        {done && !dirty && <span className="st-ok">Guardado</span>}
        <button className="tb-btn primary" type="submit" disabled={!dirty || (choice === "custom" && !custom.trim())}>
          Guardar
        </button>
      </div>
      {error && <div className="error">{error}</div>}
    </form>
  );
}

interface Draft {
  name: string;
  program: string;
  args: string;
  cwd: string;
  port: string;
  timeout: string;
  env?: Record<string, string>;
}

const toDraft = (s: ServiceConfig): Draft => ({
  name: s.name,
  program: s.program,
  args: formatArgs(s.args),
  cwd: s.cwd ?? "",
  port: s.port != null ? String(s.port) : "",
  timeout: s.timeoutSecs != null ? String(s.timeoutSecs) : "",
  env: s.env,
});

function fromDraft(d: Draft): ServiceConfig {
  const num = (v: string, what: string) => {
    if (!v.trim()) return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) throw new Error(`«${d.name || "sin nombre"}»: ${what} tiene que ser un número entero mayor que 0`);
    return n;
  };
  const out: ServiceConfig = {
    name: d.name.trim(),
    program: d.program.trim(),
    args: parseArgs(d.args),
    cwd: d.cwd.trim() || null,
    port: num(d.port, "el puerto"),
    timeoutSecs: num(d.timeout, "el límite de tiempo"),
  };
  if (d.env && Object.keys(d.env).length) out.env = d.env;
  return out;
}

const EMPTY: Draft = { name: "", program: "", args: "", cwd: "", port: "", timeout: "" };

function ServicesForm({ project }: { project: Project }) {
  const [drafts, setDrafts] = useState<Draft[]>(() => project.services.map(toDraft));
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const dirty = JSON.stringify(drafts) !== JSON.stringify(project.services.map(toDraft));
  const change = (i: number, patch: Partial<Draft>) => {
    setDrafts((ds) => ds.map((d, j) => (j === i ? { ...d, ...patch } : d)));
    setDone(false);
  };
  return (
    <form
      className="st-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setError(null);
        try {
          await setProjectServices(project.id, drafts.map(fromDraft));
          setDone(true);
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
      }}
    >
      {drafts.length === 0 && <p className="st-hint">Sin servicios. Un servicio es un proceso largo del proyecto (servidor de desarrollo, API, base de datos) que Rascal arranca, vigila y detiene.</p>}
      {drafts.map((d, i) => (
        <fieldset key={i} className="st-service" aria-label={`Servicio ${d.name || i + 1}`}>
          <div className="st-row">
            <label className="st-field">
              <span>Nombre</span>
              <input value={d.name} placeholder="web" onChange={(e) => change(i, { name: e.target.value })} />
            </label>
            <label className="st-field grow">
              <span>Programa</span>
              <input value={d.program} placeholder="pnpm" onChange={(e) => change(i, { program: e.target.value })} />
            </label>
            <button
              type="button"
              className="tb-btn icon"
              aria-label={`Quitar el servicio ${d.name || i + 1}`}
              title="Quitar este servicio"
              onClick={() => {
                setDrafts((ds) => ds.filter((_, j) => j !== i));
                setDone(false);
              }}
            >
              <Trash2 size={13} />
            </button>
          </div>
          <label className="st-field">
            <span>Argumentos</span>
            <input value={d.args} placeholder='dev --port 5173 (comillas dobles para un argumento con espacios)' onChange={(e) => change(i, { args: e.target.value })} />
          </label>
          <div className="st-row">
            <label className="st-field grow">
              <span>Carpeta</span>
              <input value={d.cwd} placeholder="raíz del proyecto (o relativa a ella)" onChange={(e) => change(i, { cwd: e.target.value })} />
            </label>
            <label className="st-field small">
              <span>Puerto</span>
              <input value={d.port} inputMode="numeric" placeholder="—" title="Rascal lo da por listo cuando el puerto responde" onChange={(e) => change(i, { port: e.target.value })} />
            </label>
            <label className="st-field small">
              <span>Límite (s)</span>
              <input
                value={d.timeout}
                inputMode="numeric"
                placeholder="sin límite"
                title="Tiempo total de vida: al cumplirse, Rascal detiene el servicio. Déjalo vacío para servidores que corren hasta que los detienes; úsalo para comandos que terminan (typecheck, tests)."
                onChange={(e) => change(i, { timeout: e.target.value })}
              />
            </label>
          </div>
          {d.env && Object.keys(d.env).length > 0 && (
            <p className="st-hint">
              {Object.keys(d.env).length} variable(s) de entorno: se conservan; se editan en projects.json.
            </p>
          )}
        </fieldset>
      ))}
      <div className="st-foot">
        <button
          type="button"
          className="tb-btn"
          onClick={() => {
            setDrafts((ds) => [...ds, { ...EMPTY }]);
            setDone(false);
          }}
        >
          <Plus size={12} /> Servicio
        </button>
        <span className="st-hint">El programa corre sin shell, con los argumentos tal cual. Para guardar, detén los servicios del proyecto.</span>
        <span className="spacer" />
        {done && !dirty && <span className="st-ok">Guardado</span>}
        <button className="tb-btn primary" type="submit" disabled={!dirty}>
          Guardar
        </button>
      </div>
      {error && <div className="error">{error}</div>}
    </form>
  );
}

/** Ajustes de Rascal y del proyecto activo, en un panel con sitio para formularios. */
export function SettingsPanel() {
  const id = useCurrentProject((s) => s.id);
  const project = useProjectList().find((p) => p.id === id) ?? null;
  return (
    <div className="pane settings-panel">
      <section>
        <h2>Rascal</h2>
        <NotificationsToggle />
      </section>
      {project && (
        <>
          <section>
            <h2>
              Proyecto <b>{project.name}</b>
            </h2>
            <p className="st-hint">
              {project.root}. Las opciones de Claude están en el panel Sesión y el check, en su fila.
            </p>
            <ShellForm key={project.id} project={project} />
          </section>
          <section>
            <h2>Servicios</h2>
            <ServicesForm key={project.id} project={project} />
          </section>
        </>
      )}
    </div>
  );
}
