import { invoke, isTauri } from "@tauri-apps/api/core";

/** Proyecto de `projects.json` en la carpeta de datos de la app. */
export interface Project {
  id: string;
  name: string;
  root: string;
  shell?: string | null;
  services: ServiceConfig[];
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
