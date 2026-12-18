import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { ChevronDown, Check, Code, FolderOpen, Plus, X } from "lucide-react";
import { addProject, removeProject, useCurrentProject, useProjectList } from "./projects";

/** Elige la carpeta con el diálogo del sistema. `null` si se cancela. */
async function pickFolder(): Promise<string | null> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({ directory: true, multiple: false, title: "Carpeta del proyecto (un repositorio Git)" });
  return typeof picked === "string" ? picked : null;
}

/** Alta: carpeta (con el diálogo o pegando la ruta) y nombre opcional. Rust valida. */
function AddProjectForm({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="pj-add"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        addProject(path, name).then(onDone, (err) => {
          setError(String(err));
          setBusy(false);
        });
      }}
    >
      <div className="pj-add-row">
        <input autoFocus placeholder="Carpeta del repositorio" aria-label="Carpeta del repositorio" value={path} onChange={(e) => setPath(e.target.value)} />
        <button
          type="button"
          className="tb-btn icon"
          title="Elegir carpeta"
          onClick={() =>
            void pickFolder().then(
              (p) => p && setPath(p),
              (err) => setError(String(err)),
            )
          }
        >
          <FolderOpen size={14} />
        </button>
      </div>
      <input placeholder="Nombre (opcional: el de la carpeta raíz)" aria-label="Nombre" value={name} onChange={(e) => setName(e.target.value)} />
      <div className="pj-add-hint">Cualquier carpeta dentro del repositorio sirve: se registra su raíz.</div>
      {error && <div className="error">{error}</div>}
      <div className="pj-add-row">
        <span className="spacer" />
        <button type="button" className="tb-btn" onClick={onCancel}>
          Cancelar
        </button>
        <button type="submit" className="tb-btn primary" disabled={busy || !path.trim()}>
          Añadir
        </button>
      </div>
    </form>
  );
}

/** Proyecto activo y su rama, en la barra superior. El menú cambia, añade y quita proyectos. */
export function ProjectSwitcher() {
  const projects = useProjectList();
  const current = useCurrentProject((s) => s.id);
  const setCurrent = useCurrentProject((s) => s.set);
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [branch, setBranch] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const project = projects.find((p) => p.id === current);

  // La rama puede cambiar fuera de Rascal: se consulta al cambiar de proyecto y al volver a la ventana.
  useEffect(() => {
    if (!current || !isTauri()) return setBranch(null);
    const id = current;
    const load = () =>
      invoke<string>("project_branch", { id }).then(
        (b) => useCurrentProject.getState().id === id && setBranch(b),
        () => setBranch(null),
      );
    void load();
    addEventListener("focus", load);
    return () => removeEventListener("focus", load);
  }, [current]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    addEventListener("mousedown", close);
    return () => removeEventListener("mousedown", close);
  }, [open]);

  const toggle = () => {
    setOpen((v) => !v);
    setAdding(false);
    setError(null);
  };

  return (
    <div className="menu-wrap pj" ref={ref}>
      <button className="pj-btn" aria-expanded={open} aria-label="Proyecto" title={project?.root} onClick={toggle}>
        <span className="pj-name">{project?.name ?? (projects.length ? "Elige un proyecto" : "Añade un proyecto")}</span>
        {branch && <span className="branch">{branch}</span>}
        <ChevronDown size={14} />
      </button>
      {project && (
        <button
          className="tb-btn icon"
          title={`Abrir ${project.name} en VS Code`}
          aria-label="Abrir el proyecto en VS Code"
          onClick={() =>
            invoke("open_in_editor", { project: project.id, attempt: null }).catch((err) => {
              setError(String(err));
              setAdding(false);
              setOpen(true);
            })
          }
        >
          <Code size={14} />
        </button>
      )}
      {open && (
        <div className="menu pj-menu" role="menu">
          {!adding &&
            projects.map((p) => (
              <div key={p.id} className="pj-item">
                <button
                  role="menuitemradio"
                  aria-checked={p.id === current}
                  onClick={() => {
                    setCurrent(p.id);
                    setOpen(false);
                  }}
                >
                  <span className="pj-item-name">
                    {p.name}
                    {p.id === current && <Check size={12} />}
                  </span>
                  <span className="hint">{p.root}</span>
                </button>
                <button
                  className="pj-remove"
                  title={`Quitar ${p.name} de la lista`}
                  aria-label={`Quitar ${p.name}`}
                  onClick={() => {
                    if (!confirm(`¿Quitar «${p.name}» de la lista? No se borra nada del disco: el repositorio, sus worktrees, intentos y tareas se conservan y vuelven al registrarlo de nuevo.`)) return;
                    removeProject(p.id).then(
                      () => setError(null),
                      (err) => setError(String(err)),
                    );
                  }}
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          {!adding && error && <div className="error">{error}</div>}
          {!adding && (
            <button role="menuitem" onClick={() => setAdding(true)}>
              <span className="pj-item-name">
                <Plus size={12} /> Añadir proyecto…
              </span>
            </button>
          )}
          {adding && (
            <AddProjectForm
              onCancel={() => setAdding(false)}
              onDone={() => {
                setAdding(false);
                setOpen(false);
              }}
            />
          )}
        </div>
      )}
    </div>
  );
}
