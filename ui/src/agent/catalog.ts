import { create } from "zustand";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { parseCachedCatalog, type CachedCatalog, type ModelChoice } from "./models";

const KEY = "rascal.claude.catalog.v1";

interface CatalogState {
  models: ModelChoice[];
  version: string | null;
  /** Cuándo se obtuvo (ms). `null`: nunca. */
  at: number | null;
  status: "idle" | "loading" | "ok" | "error";
  error: string | null;
  /** Pide el catálogo a la CLI (sin abrir sesión). Sin `force`, reutiliza el de las últimas 24 h. */
  load: (project: string, force?: boolean) => Promise<void>;
}

function cached(): Pick<CatalogState, "models" | "version" | "at"> {
  try {
    const c = parseCachedCatalog(localStorage.getItem(KEY), Date.now());
    if (c) return { models: c.models, version: c.version, at: c.at };
  } catch {
    /* sin almacenamiento */
  }
  return { models: [], version: null, at: null };
}

/** Modelos de la cuenta de Claude, compartidos por todos los proyectos. */
export const useCatalog = create<CatalogState>((set, get) => ({
  ...cached(),
  status: "idle",
  error: null,
  load: async (project, force = false) => {
    if (!isTauri() || get().status === "loading") return;
    if (!force && get().models.length) return set({ status: "ok" });
    set({ status: "loading", error: null });
    try {
      const c = await invoke<{ models: ModelChoice[]; version: string | null }>("claude_catalog", { project });
      const entry: CachedCatalog = { v: 1, models: c.models, version: c.version, at: Date.now() };
      set({ models: c.models, version: c.version, at: entry.at, status: "ok" });
      try {
        localStorage.setItem(KEY, JSON.stringify(entry));
      } catch {
        /* sin almacenamiento */
      }
    } catch (e) {
      // Se conserva la última lista buena: el error se muestra aparte.
      set({ status: "error", error: String(e) });
    }
  },
}));
