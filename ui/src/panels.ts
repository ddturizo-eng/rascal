import type { Project } from "./projects";

/** Abre o enfoca un panel del dock por su componente. App lo fija cuando dockview está listo. */
export let openPanel: (id: string) => void = () => {};
/** Abre una terminal nueva en el proyecto (o en la carpeta de usuario con `null`). */
export let newTerminal: (project: Project | null) => void = () => {};

export function setOpenPanel(f: (id: string) => void) {
  openPanel = f;
}

export function setNewTerminal(f: (project: Project | null) => void) {
  newTerminal = f;
}
