import { invoke, isTauri } from "@tauri-apps/api/core";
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
}

/** `isolated`: solo la configuración del proyecto; `user`: también plugins, hooks y skills del usuario. */
export type ClaudeProfile = "isolated" | "user";
/** `default`: pide permiso para todo; `acceptEdits`: edita el worktree sin preguntar. */
export type ClaudeMode = "default" | "acceptEdits";

export interface ClaudeOptions {
  profile: ClaudeProfile;
  permissionMode: ClaudeMode;
}

export const CLAUDE_DEFAULTS: ClaudeOptions = { profile: "isolated", permissionMode: "default" };

/** Guarda las opciones de Claude del proyecto en `projects.json`. Valen desde la próxima sesión. */
export async function setClaudeOptions(project: string, options: ClaudeOptions): Promise<void> {
  await invoke("project_set_claude", { project, options });
  cache = null;
}

/** Servicio configurado en projects.json. El comando no sale de la UI: Rust lo lee del archivo. */
export interface ServiceConfig {
  name: string;
  program: string;
  args: string[];
  cwd?: string | null;
  port?: number | null;
  timeoutSecs?: number | null;
}

let cache: Promise<Project[]> | null = null;

export function listProjects(): Promise<Project[]> {
  if (!isTauri()) return Promise.resolve([]);
  cache ??= invoke<Project[]>("projects_list").catch((err) => {
    cache = null;
    console.error("projects_list", err);
    return [];
  });
  return cache;
}

/** Proyecto activo. Hasta que exista el selector de proyecto, es el primero de la lista. */
export async function defaultProject(): Promise<Project | undefined> {
  return (await listProjects())[0];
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
