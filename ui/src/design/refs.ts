import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { openPanel } from "../panels";
import { useAgents } from "../agent/store";
import { palette, pixelsOf } from "./palette";
import type { ViewKind } from "./native";

/** Espejo de `design::DesignRef`. */
export interface DesignRef {
  id: string;
  source: ViewKind;
  url: string;
  title: string;
  createdAt: number;
  task: string | null;
  attempt: string | null;
  note: string;
  palette: string[];
  width: number;
  height: number;
  path: string;
}

interface RefsState {
  byProject: Record<string, DesignRef[] | undefined>;
  /** `blob:` de cada captura ya pedida, por id. */
  images: Record<string, string | undefined>;
  load: (project: string) => Promise<void>;
  image: (project: string, id: string) => Promise<string | undefined>;
  capture: (project: string, kind: ViewKind, clip: unknown, title: string) => Promise<DesignRef>;
  update: (project: string, id: string, patch: { note?: string; palette?: string[] }) => Promise<void>;
  remove: (project: string, id: string) => Promise<void>;
}

export const useDesignRefs = create<RefsState>()((set, get) => ({
  byProject: {},
  images: {},
  load: async (project) => {
    const refs = await invoke<DesignRef[]>("design_refs", { project });
    set((s) => ({ byProject: { ...s.byProject, [project]: refs } }));
  },
  image: async (project, id) => {
    const have = get().images[id];
    if (have) return have;
    const bytes = await invoke<ArrayBuffer>("design_ref_image", { project, id });
    const url = URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
    set((s) => ({ images: { ...s.images, [id]: url } }));
    return url;
  },
  capture: async (project, kind, clip, title) => {
    const attempt = useAgents.getState().sessions[project]?.attempt ?? null;
    const r = await invoke<DesignRef>("design_capture", {
      project,
      kind,
      clip,
      meta: { title, task: attempt?.task ?? null, attempt: attempt?.name ?? null },
    });
    set((s) => ({ byProject: { ...s.byProject, [project]: [r, ...(s.byProject[project] ?? [])] } }));
    // La paleta se calcula aquí (hay canvas) y se guarda con la referencia.
    try {
      const url = await get().image(project, r.id);
      if (url) {
        const colors = palette(await pixelsOf(await (await fetch(url)).blob()));
        await get().update(project, r.id, { palette: colors });
        return { ...r, palette: colors };
      }
    } catch {
      /* sin paleta: la captura vale igual */
    }
    return r;
  },
  update: async (project, id, patch) => {
    const r = await invoke<DesignRef>("design_ref_update", { project, id, note: patch.note ?? null, palette: patch.palette ?? null });
    set((s) => ({ byProject: { ...s.byProject, [project]: (s.byProject[project] ?? []).map((x) => (x.id === id ? r : x)) } }));
  },
  remove: async (project, id) => {
    await invoke("design_ref_delete", { project, id });
    const url = get().images[id];
    if (url) URL.revokeObjectURL(url);
    set((s) => ({ byProject: { ...s.byProject, [project]: (s.byProject[project] ?? []).filter((x) => x.id !== id) } }));
  },
}));

/** Propone al compositor de Sesión el texto y las capturas, y lo muestra. */
export function sendToAgent(project: string, text: string, files: string[]) {
  useAgents.getState().askCompose(project, text, files);
  openPanel("session");
}

/** Petición para una referencia guardada. */
export function refRequest(r: DesignRef): string {
  const where = r.title ? `${r.title} (${r.url})` : r.url;
  const lines = [
    r.source === "preview" ? `Captura de la Preview de ${where}.` : `Usa esta referencia de diseño: ${where}.`,
    r.palette.length ? `Paleta dominante: ${r.palette.join(", ")}.` : "",
    r.note.trim() ? `Nota: ${r.note.trim()}` : "",
    "La captura va adjunta: léela antes de proponer cambios.",
  ];
  return lines.filter(Boolean).join("\n");
}

export const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};
