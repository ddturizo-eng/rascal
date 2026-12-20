// Piezas comunes de la e2e y del guion de capturas: cliente CDP, ayudantes de la interfaz,
// puertos y git. Sin efectos al importar.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createConnection } from "node:net";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function portOpen(port) {
  return new Promise((res) => {
    const s = createConnection({ port, host: "127.0.0.1" }, () => (s.end(), res(true)));
    s.on("error", () => res(false));
  });
}

export function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** Cliente CDP mínimo sobre el WebSocket de Node. */
export class Page {
  static async connect(cdpPort, devPort) {
    const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
    const page = targets.find((t) => t.type === "page" && t.url.startsWith(`http://127.0.0.1:${devPort}`));
    if (!page) return null;
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((res, rej) => ((ws.onopen = res), (ws.onerror = rej)));
    return new Page(ws);
  }
  constructor(ws) {
    this.ws = ws;
    this.n = 0;
    this.waiting = new Map();
    ws.onmessage = (m) => {
      const d = JSON.parse(m.data);
      const w = this.waiting.get(d.id);
      if (w) this.waiting.delete(d.id), w(d);
    };
  }
  call(method, params = {}) {
    const id = ++this.n;
    return new Promise((res) => {
      this.waiting.set(id, res);
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const r = await this.call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text);
    return r.result?.result?.value;
  }
  async shot(path) {
    const r = await this.call("Page.captureScreenshot", { format: "png" });
    if (r.result?.data) writeFileSync(path, Buffer.from(r.result.data, "base64"));
  }
  close() {
    this.ws.close();
  }
}

/** Funciones que se instalan en la página para manejar la interfaz como una persona. */
export const HELPERS = `
window.__e2e = {
  q: (sel) => document.querySelector(sel),
  btn(text, scope = document) {
    return [...scope.querySelectorAll("button")].find((b) => b.textContent.trim() === text || b.title === text || b.getAttribute("aria-label") === text);
  },
  click(text, scope) {
    const b = this.btn(text, scope);
    if (!b) throw new Error("no hay botón: " + text);
    if (b.disabled) throw new Error("botón deshabilitado: " + text + (b.title ? " (" + b.title + ")" : ""));
    b.click();
  },
  type(el, value) {
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  },
  // Menús propios (PickerMenu): abre el de label y elige la opción value.
  async openMenu(label) {
    const btn = document.querySelector('button[data-picker="' + label + '"]');
    // Mientras se aplica el cambio anterior, los selectores están bloqueados.
    for (let i = 0; i < 200 && btn.disabled; i++) await new Promise((r) => setTimeout(r, 25));
    if (btn.getAttribute("aria-expanded") !== "true") btn.click();
    for (let i = 0; i < 40; i++) {
      const menu = document.querySelector('[role="menu"][aria-label="' + label + '"]');
      if (menu) return { btn, menu };
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error("no se abrió el menú " + label);
  },
  async choose(label, value) {
    const { menu } = await window.__e2e.openMenu(label);
    const item = menu.querySelector('[data-value="' + value + '"]');
    if (!item) throw new Error("no hay opción " + value + " en " + label);
    item.click();
    return true;
  },
  async options(label) {
    const { btn, menu } = await window.__e2e.openMenu(label);
    const items = [...menu.querySelectorAll('[role="menuitemradio"]')].map((i) => ({ value: i.dataset.value, disabled: i.getAttribute("aria-disabled") === "true", text: i.innerText }));
    btn.click();
    return items;
  },
  value: (label) => document.querySelector('button[data-picker="' + label + '"]')?.dataset.value,
  pick(el, value) {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(el, value);
    el.dispatchEvent(new Event("change", { bubbles: true }));
  },
  state: () => document.querySelector(".ag-state")?.textContent ?? "",
  badge: () => document.querySelector(".ag-check-badge")?.textContent ?? "",
  rows: () => [...document.querySelectorAll(".ag-list > *")].map((e) => e.innerText.replace(/\\s+/g, " ").trim()),
  openProjects() {
    if (document.querySelector(".pj-btn").getAttribute("aria-expanded") !== "true") document.querySelector(".pj-btn").click();
  },
  task: (key) => [...document.querySelectorAll(".tk-item")].find((e) => e.querySelector(".tk-row code")?.textContent === key),
  taskState: (key) => window.__e2e.task(key)?.querySelector(".tk-state")?.textContent ?? "",
  // Alto de la cabecera de Sesión: del borde del panel al inicio de la conversación.
  headH: () => Math.round(document.querySelector(".ag-list-wrap").getBoundingClientRect().top - document.querySelector(".agent").getBoundingClientRect().top),
};
true`;

/** Hay un `rascal-app.exe` en marcha desde target/debug (un `pnpm tauri dev` del usuario). */
export function debugAppRunning() {
  if (process.platform !== "win32") return false;
  try {
    const out = execFileSync("powershell", ["-NoProfile", "-Command", "(Get-Process rascal-app -ErrorAction SilentlyContinue).Path"], { encoding: "utf8" });
    const exe = join(ROOT, "target", "debug", "rascal-app.exe").toLowerCase();
    return out.split(/\r?\n/).some((l) => l.trim().toLowerCase() === exe);
  } catch {
    return false;
  }
}
