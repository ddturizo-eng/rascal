import { invoke, isTauri } from "@tauri-apps/api/core";

/** Proyecto de `projects.json` en la carpeta de datos de la app. */
export interface Project {
  id: string;
  name: string;
  root: string;
  shell?: string | null;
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
