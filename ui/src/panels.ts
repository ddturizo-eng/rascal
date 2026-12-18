/** Abre o enfoca un panel del dock por su id. App lo fija cuando dockview está listo. */
export let openPanel: (id: string) => void = () => {};

export function setOpenPanel(f: (id: string) => void) {
  openPanel = f;
}
