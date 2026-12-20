import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect } from "react";
import { create } from "zustand";

/** Proyecto de `projects.json` en la carpeta de datos de la app. */
export interface Project {
  id: string;
  name: string;
  root: string;
  shell?: string | null;
  services: ServiceConfig[];
  /** Opciones de Claude Code. Sin ellas: aislado y `default`. */
  claude?: ClaudeOptions | null;
  /** Modelo y esfuerzo de OpenCode. Sin ellos: los de su configuración. */
  opencode?: OpenCodeOptions | null;
}

/** `model`: `proveedor/modelo` de `opencode models`. */
export interface OpenCodeOptions {
  model?: string | null;
  effort?: string | null;
  /** Modo de permisos; sin él, «Editar sin preguntar». OpenCode no tiene «Automático». */
  mode?: ClaudeMode | null;
}

/** `isolated`: solo la configuración del proyecto; `user`: también plugins, hooks y skills del usuario. */
export type ClaudeProfile = "isolated" | "user";
/**
 * `default` (Manual): pide permiso para todo; `acceptEdits`: edita el worktree sin preguntar;
 * `plan`: solo lee y propone; `auto`: Claude Code decide qué pide permiso; `bypassPermissions`:
 * acceso completo, nada pide permiso.
 */
export type ClaudeMode = "default" | "acceptEdits" | "plan" | "auto" | "bypassPermissions";

export interface ClaudeOptions {
  profile: ClaudeProfile;
  permissionMode: ClaudeMode;
  /** Alias (`opus`, `sonnet`…) o id completo. Sin él: el de la cuenta. */
  model?: string | null;
  /** Esfuerzo (`low`, `medium`, `high`, `xhigh`, `max`). Sin él: el de la configuración. */
  effort?: string | null;
  /** Todas las herramientas integradas; sin él, el juego reducido (menos tokens por llamada). */
  allTools?: boolean;
}

export const CLAUDE_DEFAULTS: ClaudeOptions = { profile: "isolated", permissionMode: "default" };

/** Guarda las opciones de Claude del proyecto en `projects.json`. Valen desde la próxima sesión. */
export async function setClaudeOptions(project: string, options: ClaudeOptions): Promise<void> {
  await invoke("project_set_claude", { project, options });
  await reloadProjects();
}

/** Servicio configurado en projects.json. El comando no sale de la UI: Rust lo lee del archivo. */
export interface ServiceConfig {
  name: string;
  program: string;
  args: string[];
  cwd?: string | null;
  port?: number | null;
  timeoutSecs?: number | null;
  /** Variables de entorno: el editor las conserva tal cual. */
  env?: Record<string, string>;
}

/** Shell de las terminales nuevas del proyecto (`null`: el predeterminado). */
export async function setProjectShell(project: string, shell: string | null): Promise<void> {
  await invoke("project_set_shell", { project, shell });
  await reloadProjects();
}

/** Reemplaza los servicios del proyecto; Rust valida y exige que estén detenidos. */
export async function setProjectServices(project: string, services: ServiceConfig[]): Promise<void> {
  await invoke("project_set_services", { project, services });
  await reloadProjects();
}

interface ProjectList {
  list: Project[];
  loaded: boolean;
}

/** Lista de proyectos compartida por todos los paneles. Se recarga al añadir o quitar uno. */
export const useProjects = create<ProjectList>(() => ({ list: [], loaded: false }));

let cache: Promise<Project[]> | null = null;

/** Lee `projects.json` una vez; `reloadProjects` fuerza otra lectura. */
export function listProjects(): Promise<Project[]> {
  if (!isTauri()) return Promise.resolve([]);
  cache ??= invoke<Project[]>("projects_list").then(
    (list) => {
      useProjects.setState({ list, loaded: true });
      // El proyecto elegido ya no existe (o nunca se eligió): el primero.
      const cur = useCurrentProject.getState().id;
      if (list[0] && !list.some((p) => p.id === cur)) useCurrentProject.getState().set(list[0].id);
      return list;
    },
    (err) => {
      cache = null;
      console.error("projects_list", err);
      return [];
    },
  );
  return cache;
}

export function reloadProjects(): Promise<Project[]> {
  cache = null;
  return listProjects();
}

/** Registra la carpeta (o el repositorio que la contiene) como proyecto y lo deja elegido. */
export async function addProject(path: string, name?: string): Promise<Project> {
  const project = await invoke<Project>("project_add", { path, name: name?.trim() || null });
  await reloadProjects();
  useCurrentProject.getState().set(project.id);
  return project;
}

/** Quita el proyecto de la lista. No borra nada del disco. */
export async function removeProject(id: string): Promise<void> {
  await invoke("project_remove", { id });
  await reloadProjects();
}

/** Proyectos, cargados al primer uso. */
export function useProjectList(): Project[] {
  const list = useProjects((s) => s.list);
  useEffect(() => void listProjects(), []);
  return list;
}

/** Proyecto activo: el elegido en la barra superior. */
export async function defaultProject(): Promise<Project | undefined> {
  const list = await listProjects();
  const cur = useCurrentProject.getState().id;
  return list.find((p) => p.id === cur) ?? list[0];
}

const CURRENT_KEY = "rascal.agent.project";

/** Proyecto que muestran los paneles de agente y de tareas. Se recuerda entre aperturas. */
export const useCurrentProject = create<{ id: string | null; set: (id: string) => void }>((set) => ({
  id: (() => {
    try {
      return localStorage.getItem(CURRENT_KEY);
    } catch {
      return null;
    }
  })(),
  set: (id) => {
    set({ id });
    try {
      localStorage.setItem(CURRENT_KEY, id);
    } catch {
      /* ignorar */
    }
  },
}));
