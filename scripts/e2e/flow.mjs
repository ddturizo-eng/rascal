// Prueba de extremo a extremo de SPEC-001 y SPEC-004 en la app real, con proveedor simulado.
//
//   pnpm e2e            (añade --keep para conservar la carpeta temporal y una captura final)
//
// Lanza `pnpm tauri dev` con datos, worktrees y CLI de Claude aislados (RASCAL_DATA_DIR,
// RASCAL_WORKTREES, RASCAL_CLAUDE → scripts/e2e/fake-claude.cmd) y lo maneja por CDP desde
// la interfaz: crea una tarea, empieza un intento desde ella, pide el cambio, aprueba el
// permiso, revisa el diff, ejecuta el check, aprueba y cierra, y comprueba que el intento y la
// tarea quedan cerrados y que el roadmap exportado lo refleja; al final, un roadmap editado fuera
// queda en conflicto y bloquea agentes hasta pausar la exportación. No usa red ni cuentas
// y no toca los datos del usuario, salvo dos claves de localStorage del webview que restaura.
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createConnection } from "node:net";
import { createServer } from "node:http";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const CDP_PORT = 9334;
// Con un `pnpm tauri dev` abierto (puerto 1420 y su exe bloqueado), la prueba usa el 1421 y su
// propia carpeta de compilación, para correr al lado sin tocarlo.
let DEV_PORT = 1420;
let SIDE_BY_SIDE = false;
const PROJECT = "e2e";
const KEEP = process.argv.includes("--keep");
const BUILD_TIMEOUT = 15 * 60_000;
const STEP_TIMEOUT = 60_000;
const CONTENT = "hola desde el agente simulado\n";
const TASK = "E2E-1";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (msg) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s] ${msg}`);

function portOpen(port) {
  return new Promise((res) => {
    const s = createConnection({ port, host: "127.0.0.1" }, () => (s.end(), res(true)));
    s.on("error", () => res(false));
  });
}

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** Cliente CDP mínimo sobre el WebSocket de Node. */
class Page {
  static async connect() {
    const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
    const page = targets.find((t) => t.type === "page" && t.url.startsWith(`http://127.0.0.1:${DEV_PORT}`));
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
const HELPERS = `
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
function debugAppRunning() {
  if (process.platform !== "win32") return false;
  try {
    const out = execFileSync("powershell", ["-NoProfile", "-Command", "(Get-Process rascal-app -ErrorAction SilentlyContinue).Path"], { encoding: "utf8" });
    const exe = join(ROOT, "target", "debug", "rascal-app.exe").toLowerCase();
    return out.split(/\r?\n/).some((l) => l.trim().toLowerCase() === exe);
  } catch {
    return false;
  }
}

async function main() {
  if (await portOpen(DEV_PORT)) {
    DEV_PORT = 1421;
    SIDE_BY_SIDE = true;
    if (await portOpen(DEV_PORT)) throw new Error("los puertos 1420 y 1421 están ocupados: cierra un `pnpm tauri dev`");
    log("el puerto 1420 está ocupado: se usa el 1421 y target/e2e (la primera vez compila desde cero)");
  }
  if (await portOpen(CDP_PORT)) throw new Error(`el puerto ${CDP_PORT} está ocupado`);
  // Un Rascal abierto desde target/debug bloquea su .exe: la compilación de la prueba fallaría.
  if (!SIDE_BY_SIDE && debugAppRunning()) {
    SIDE_BY_SIDE = true;
    log("hay un Rascal abierto desde target/debug: se usa target/e2e (la primera vez compila desde cero)");
  }

  const tmp = mkdtempSync(join(tmpdir(), "rascal-e2e-"));
  const data = join(tmp, "data");
  const worktrees = join(tmp, "worktrees");
  const repo = join(tmp, "repo");
  for (const d of [data, worktrees, repo]) mkdirSync(d, { recursive: true });
  log(`carpeta temporal: ${tmp}`);

  // Repositorio de prueba: el check exige el archivo que crea el agente simulado.
  writeFileSync(join(repo, "README.md"), "# e2e\n");
  writeFileSync(
    join(repo, "check.cjs"),
    `const fs = require("fs");\nconst ok = fs.existsSync("saludo.txt") && fs.readFileSync("saludo.txt", "utf8") === ${JSON.stringify(CONTENT)};\nconsole.log(ok ? "saludo.txt correcto" : "falta saludo.txt");\nprocess.exit(ok ? 0 : 1);\n`,
  );
  git(repo, "init", "-q", "-b", "main");
  // Identidad propia del repo de prueba: aprobar hace un commit y no debe depender de la global.
  git(repo, "config", "user.name", "e2e");
  git(repo, "config", "user.email", "e2e@localhost");
  git(repo, "config", "commit.gpgsign", "false");
  git(repo, "config", "core.autocrlf", "false");
  git(repo, "add", ".");
  git(repo, "-c", "user.name=e2e", "-c", "user.email=e2e@localhost", "commit", "-q", "-m", "base");
  writeFileSync(
    join(data, "projects.json"),
    JSON.stringify([{ id: PROJECT, name: "E2E", root: repo, shell: null, services: [], check: { program: "node", args: ["check.cjs"], timeoutSecs: 60 } }], null, 2),
  );

  // Avisos apagados: se anotan en avisos.jsonl sin salir en el escritorio de quien corre la prueba.
  writeFileSync(join(data, "settings.json"), JSON.stringify({ notifications: false }));
  const appLog = join(tmp, "app.log");
  const notifyLog = join(tmp, "avisos.jsonl");
  const editorLog = join(tmp, "editor.jsonl");
  const out = (await import("node:fs")).openSync(appLog, "w");
  const env = {
    ...process.env,
    RASCAL_DATA_DIR: data,
    RASCAL_WORKTREES: worktrees,
    RASCAL_CLAUDE: join(HERE, "fake-claude.cmd"),
    RASCAL_CLAUDE_PROJECTS: join(tmp, "claude-projects"),
    RASCAL_OPENCODE: join(HERE, "fake-opencode.cmd"),
    RASCAL_NOTIFY_LOG: notifyLog,
    RASCAL_EDITOR: join(HERE, "fake-editor.cmd"),
    E2E_EDITOR_LOG: editorLog,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP_PORT}`,
    // Perfil de WebView2 propio: compartir el de un Rascal abierto con otros argumentos hace
    // fallar la creación del webview (0x8007139F), y así tampoco hereda su localStorage.
    WEBVIEW2_USER_DATA_FOLDER: join(tmp, "webview2"),
    RASCAL_DEV_PORT: String(DEV_PORT),
    ...(SIDE_BY_SIDE ? { CARGO_TARGET_DIR: join(ROOT, "target", "e2e") } : {}),
  };
  log("lanzando `pnpm tauri dev` (la primera vez compila)…");
  const devCmd = SIDE_BY_SIDE ? `pnpm tauri dev --config "{\\"build\\":{\\"devUrl\\":\\"http://127.0.0.1:${DEV_PORT}\\"}}"` : "pnpm tauri dev";
  const app = spawn(devCmd, { cwd: ROOT, env, stdio: ["ignore", out, out], shell: true, windowsHide: true });
  let exited = null;
  app.on("exit", (code) => (exited = code));

  let page = null;
  let saved = null;
  let failed = null;
  try {
    const deadline = Date.now() + BUILD_TIMEOUT;
    while (!page) {
      if (exited !== null) throw new Error(`la app terminó (código ${exited}); ver ${appLog}`);
      if (Date.now() > deadline) throw new Error(`la app no arrancó en ${BUILD_TIMEOUT / 60000} min; ver ${appLog}`);
      page = await Page.connect().catch(() => null);
      if (!page) await sleep(2000);
    }
    const until = async (what, expr, timeout = STEP_TIMEOUT) => {
      const end = Date.now() + timeout;
      let last;
      for (;;) {
        try {
          last = await page.eval(expr);
          if (last) return last;
        } catch (e) {
          last = String(e.message ?? e);
        }
        if (Date.now() > end) throw new Error(`${what}: no se cumplió en ${timeout / 1000} s (último valor: ${JSON.stringify(last)})`);
        await sleep(250);
      }
    };
    let shotN = 0;
    const step = async (name, fn) => {
      const s = Date.now();
      await fn();
      log(`ok  ${name} (${Date.now() - s} ms)`);
      // Con --keep, una captura tras cada paso: sirve para revisar la interfaz en cada estado.
      if (KEEP) await page.shot(join(tmp, `paso-${String(++shotN).padStart(2, "0")}.png`));
    };

    await until("página cargada", "document.readyState === 'complete' && !!document.querySelector('.agent')", 120_000);
    saved = await page.eval(`(() => {
      const keys = ["rascal.agent.project", "rascal.agent.kind"];
      const prev = Object.fromEntries(keys.map((k) => [k, localStorage.getItem(k)]));
      localStorage.setItem(keys[0], ${JSON.stringify(PROJECT)});
      localStorage.setItem(keys[1], "claude");
      return prev;
    })()`);
    await page.eval("location.reload(), true");
    await sleep(1000);
    await until("panel recargado", "document.readyState === 'complete' && !!document.querySelector('.pj-btn') && !!document.querySelector('.ag-head')", 60_000);
    await page.eval(HELPERS);

    await step("panel en el proyecto e2e con la cuenta simulada", async () => {
      await until("proyecto y rama en la barra", "document.querySelector('.pj-btn .pj-name')?.textContent === 'E2E' && document.querySelector('.pj-btn .branch')?.textContent === 'main'");
      await until("sin aviso de cuenta", "!document.querySelector('.ag-account')");
      // Navegación: solo entradas que hacen algo, cada una con su estado; sin el panel Detalle.
      await until(
        "navegación útil",
        "JSON.stringify([...document.querySelectorAll('.nav .nav-label')].map((e) => e.textContent)) === JSON.stringify(['Tareas','Sesión','Servicios','Terminal nueva'])" +
          " && document.querySelector('.nav .row .n')?.textContent === 'sin abiertas'",
      );
      const tabs = await page.eval("[...document.querySelectorAll('.dv-tab')].map((t) => t.textContent.trim())");
      if (tabs.some((t) => t.startsWith("Detalle"))) throw new Error("sigue el panel Detalle: " + JSON.stringify(tabs));
      // Review: el intento y sus tareas, no marcadores vacíos.
      await page.eval("__e2e.click('Review'), true");
      await until("Review con Sesión y Tareas", "(() => { const t = [...document.querySelectorAll('.dv-tab')].map((e) => e.textContent.trim()); return t.includes('Sesión') && t.includes('Tareas') && !t.includes('Diff') && !t.includes('Checks'); })()");
      await page.eval("__e2e.click('Build'), true");
      await until("de vuelta en Build", "[...document.querySelectorAll('.dv-tab')].some((e) => e.textContent.trim() === 'Terminal 1')");
    });

    const roadmap = join(repo, "docs", "rascal-tasks.md");
    const roadmapHas = async (text) => {
      const end = Date.now() + 15_000;
      while (Date.now() < end) {
        if (existsSync(roadmap) && readFileSync(roadmap, "utf8").includes(text)) return;
        await sleep(250);
      }
      throw new Error(`${roadmap} no contiene ${JSON.stringify(text)}: ${existsSync(roadmap) ? readFileSync(roadmap, "utf8") : "(no existe)"}`);
    };

    await step("crear una tarea con criterio de aceptación", async () => {
      await page.eval(`(() => {
        if (!document.querySelector('.tasks')) [...document.querySelectorAll('.row.link')].find((e) => e.querySelector('.nav-label')?.textContent === 'Tareas').click();
        return true;
      })()`);
      await until("panel de tareas", "!!document.querySelector('.tasks .ag-head')");
      await page.eval("__e2e.click('Tarea', document.querySelector('.tasks')), true");
      await until("formulario de tarea", "!!document.querySelector('.tk-form')");
      await page.eval(`(() => {
        const f = document.querySelector('.tk-form');
        __e2e.type(f.querySelector('input'), 'Crear saludo');
        __e2e.type(f.querySelector('textarea'), 'saludo.txt existe y el check pasa');
        return true;
      })()`);
      await sleep(100);
      await page.eval("__e2e.click('Crear', document.querySelector('.tk-form')), true");
      await until("tarea pendiente", `__e2e.taskState(${JSON.stringify(TASK)}) === 'Pendiente'`);
      await roadmapHas(`| ${TASK} | Crear saludo | Pendiente |`);
    });

    await step("empezar un intento desde la tarea, con Claude", async () => {
      await page.eval(`__e2e.task(${JSON.stringify(TASK)}).querySelector('.tk-row').click(), true`);
      await until("detalle", `!!__e2e.btn('Empezar', __e2e.task(${JSON.stringify(TASK)}))`);
      await page.eval(`__e2e.click('Empezar', __e2e.task(${JSON.stringify(TASK)})), true`);
      // Empezar propone la petición en Sesión (título, clave y criterio); se envía desde ahí.
      await until("petición propuesta", `document.querySelector('.ag-compose textarea')?.value.startsWith('Trabaja en la tarea ${TASK}: Crear saludo') && document.querySelector('.ag-compose-bar').innerText.includes('${TASK}')`);
      await page.eval("__e2e.click('Enviar'), true");
      await until("sesión con la petición", "document.querySelector('.ag-provider').textContent === 'Claude' && !!document.querySelector('.ag-approval')");
      // La tarea del intento se ve en Sesión.
      await until("tarea en la sesión", `document.querySelector('.ag-task-row')?.innerText.includes('${TASK}')`);
      await until("intento de la tarea", `(async () => (await window.__TAURI_INTERNALS__.invoke('attempt_list', { project: 'e2e' }))[0]?.name === '${TASK}-1')()`);
      await until("tarea en ejecución", `__e2e.taskState(${JSON.stringify(TASK)}) === 'En ejecución'`);
      await roadmapHas(`| ${TASK} | Crear saludo | En ejecución |`);
    });

    await step("control: sin el cambio, el check falla", async () => {
      await page.eval("__e2e.click('Cerrar la sesión'), true");
      await until("intento en revisión", "document.querySelector('.ag-attempt-state')?.textContent === 'en revisión'");
      await page.eval("__e2e.click('Ejecutar check'), true");
      await until("check fallido", "__e2e.badge() === 'falló'");
      const closeDisabled = await page.eval("__e2e.btn('Aprobar y cerrar').disabled");
      if (!closeDisabled) throw new Error("con el check fallido se puede cerrar");
      await page.eval("__e2e.click(__e2e.btn('Reanudar') ? 'Reanudar' : 'Abrir sesión'), true");
      await until("sesión lista otra vez", "__e2e.state() === 'Lista'");
    });

    await step("pedir el cambio desde el compositor", async () => {
      await page.eval("__e2e.type(document.querySelector('.ag-compose textarea'), 'Crea saludo.txt'), true");
      await sleep(100);
      await page.eval("__e2e.click('Enviar'), true");
    });

    await step("resolver la aprobación", async () => {
      const title = await until("tarjeta de aprobación", "document.querySelector('.ag-approval .ag-approval-title')?.textContent");
      if (!title.includes("Claude pide cambiar un archivo")) throw new Error("título inesperado: " + title);
      await page.eval("__e2e.click('Permitir una vez', document.querySelector('.ag-approval')), true");
      await until("turno terminado", "__e2e.state() === 'Lista' && __e2e.rows().some((r) => r.includes('Listo: creé saludo.txt.'))");
      // La respuesta del agente se lee como Markdown: negrita, lista y código, sin marcas sueltas.
      await until(
        "respuesta en Markdown",
        "(() => { const m = [...document.querySelectorAll('.from-agent')].pop(); return !!m && m.querySelector('strong')?.textContent === 'Qué cambió:' && m.querySelectorAll('li').length === 2 && m.querySelector('li code')?.textContent === 'saludo.txt' && !m.innerText.includes('**'); })()",
      );
      await until("uso visible", "[...document.querySelectorAll('.ag-head .ag-usage')].map((e) => e.innerText).join(' ').includes('5 h 10 %')");
      // Cabecera compacta (AUDITORIA-UI-01 P1-A): con la sesión abierta, una sola fila (antes 198 px),
      // el check plegado y el estado del intento una sola vez.
      const headActive = await page.eval("__e2e.headH()");
      log(`    cabecera con la sesión abierta: ${headActive} px`);
      if (headActive > 48) {
        const widths = await page.eval(`(() => { const h = document.querySelector('.ag-head'), m = h.querySelector('.ag-head-main'), a = h.querySelector('.ag-head-actions'); const w = (e) => Math.round(e.getBoundingClientRect().width); const items = [...m.querySelectorAll(':scope > *, :scope > .ag-head-slot > *')].filter((e) => !e.classList.contains('ag-head-slot')).map((e) => (e.className || e.tagName) + '=' + w(e)); return 'head ' + h.clientWidth + ' main ' + w(m) + ' actions ' + w(a) + ' · ' + items.join(', '); })()`);
        throw new Error(`la cabecera con la sesión abierta ocupa ${headActive} px: debería ser una fila. ${widths}`);
      }
      if (await page.eval("!!document.querySelector('.ag-check') || !!document.querySelector('.ag-head .ag-attempt-state')")) throw new Error("check desplegado o estado del intento repetido con la sesión abierta");
      // Los chips despliegan su detalle debajo y lo vuelven a plegar.
      await page.eval("document.querySelector('.ag-head .ag-task-row').click(), true");
      await until("criterio de la tarea", "document.querySelector('.ag-task-detail')?.textContent.includes('Criterio de aceptación') && document.querySelector('.ag-head .ag-task-row').getAttribute('aria-expanded') === 'true'");
      await page.eval("document.querySelector('.ag-head .ag-task-row').click(), true");
      await until("criterio plegado", "!document.querySelector('.ag-task-detail')");
      await page.eval("document.querySelector('.ag-head .ag-check-chip').click(), true");
      await until("check desplegado a mano", "!!document.querySelector('.ag-check') && !!__e2e.btn('Ejecutar check')");
      await page.eval("document.querySelector('.ag-head .ag-check-chip').click(), true");
      await until("check plegado", "!document.querySelector('.ag-check')");
    });

    await step("modo, modelo y esfuerzo en caliente desde el compositor", async () => {
      const view = "(async () => (await window.__TAURI_INTERNALS__.invoke('agent_list')).find((s) => s.project === 'e2e'))()";
      const has = (label) => `!!document.querySelector('button[data-picker="${label}"]')`;
      await until("selectores visibles", `${has("Modo de permisos")} && ${has("Modelo")} && ${has("Esfuerzo")} && __e2e.value('Modo de permisos') === 'default'`);
      // La lista de modelos sale de `initialize` de la sesión abierta: nombre, id exacto y versiones aparte.
      const models = await page.eval("__e2e.options('Modelo')");
      // Con el intento de Claude abierto, primero los de Claude; los de OpenCode salen como intento nuevo, bloqueados con la sesión viva.
      if (models.slice(0, 3).map((m) => m.value).join("|") !== "claude:default|claude:sonnet|claude:claude-sim-legacy") throw new Error("modelos: " + JSON.stringify(models));
      const others = models.slice(3);
      if (!others.length || !others.every((m) => m.value.startsWith("opencode:") && m.disabled)) throw new Error("OpenCode en un intento de Claude: " + JSON.stringify(others));
      if (!models[0].text.includes("claude-sim-1") || !models[2].text.includes("sin esfuerzo")) throw new Error("detalle de modelos: " + JSON.stringify(models));
      await page.eval("__e2e.choose('Esfuerzo', 'high')");
      await until("esfuerzo en la sesión", `(async () => (await ${view}).effort === 'high')()`);
      await until("aviso de esfuerzo", "__e2e.rows().some((r) => r.includes('Esfuerzo alto desde el próximo mensaje.'))");
      await page.eval("__e2e.choose('Modo de permisos', 'plan')");
      await until("modo Plan en la sesión", `(async () => (await ${view}).mode === 'plan')()`);
      await until("aviso de modo", "__e2e.rows().some((r) => r.includes('Claude pasa a modo Plan.'))");
      await page.eval("__e2e.choose('Modelo', 'claude:sonnet')");
      await until("modelo en la sesión", `(async () => (await ${view}).model === 'sonnet')()`);
      // Sonnet simulado no tiene «Muy alto»: el nivel sale deshabilitado.
      const efforts = await page.eval("__e2e.options('Esfuerzo')");
      if (!efforts.find((x) => x.value === "xhigh")?.disabled || efforts.find((x) => x.value === "high")?.disabled) throw new Error("niveles: " + JSON.stringify(efforts));
      // Acceso completo pide confirmación; cancelar no cambia nada.
      await page.eval("__e2e.choose('Modo de permisos', 'bypassPermissions')");
      await until("confirmación de acceso completo", "!!document.querySelector('.ag-confirm')");
      await page.eval("__e2e.click('Cancelar', document.querySelector('.ag-confirm')), true");
      await until("sigue en Plan", "!document.querySelector('.ag-confirm') && __e2e.value('Modo de permisos') === 'plan'");
      await page.eval("__e2e.choose('Modo de permisos', 'bypassPermissions')");
      await page.eval("__e2e.click('Activar', document.querySelector('.ag-confirm')), true");
      await until("acceso completo en la sesión", `(async () => (await ${view}).mode === 'bypassPermissions')()`);
      await until("marcado en rojo", "!!document.querySelector('.pk-btn.danger[data-picker=\"Modo de permisos\"]')");
      // Guardado en el proyecto para las próximas sesiones.
      const saved = await page.eval("(async () => (await window.__TAURI_INTERNALS__.invoke('projects_list')).find((p) => p.id === 'e2e').claude)()");
      if (saved?.permissionMode !== "bypassPermissions" || saved?.model !== "sonnet" || saved?.effort !== "high") throw new Error("no se guardó en el proyecto: " + JSON.stringify(saved));
      // Un modelo sin esfuerzo invalida el nivel elegido: vuelve al de la configuración.
      await page.eval("__e2e.choose('Modelo', 'claude:claude-sim-legacy')");
      await until("esfuerzo invalidado", `(async () => { const v = await ${view}; return v.model === 'claude-sim-legacy' && v.effort === null; })()`);
      await until("aviso de esfuerzo invalidado", "__e2e.rows().some((r) => r.includes('no admite ese esfuerzo'))");
      const legacy = await page.eval("(async () => (await window.__TAURI_INTERNALS__.invoke('projects_list')).find((p) => p.id === 'e2e').claude)()");
      if (legacy?.effort) throw new Error("el esfuerzo invalidado sigue guardado: " + JSON.stringify(legacy));
      await page.eval("__e2e.choose('Modo de permisos', 'default')");
      await page.eval("__e2e.choose('Modelo', 'claude:default')");
      await until("de vuelta a Manual, modelo y esfuerzo por defecto", `(async () => { const v = await ${view}; return v.mode === 'default' && v.model === null && v.effort === null; })()`);
      // Catálogo sin sesión: la orden responde con la lista de la cuenta (simulada).
      const catalog = await page.eval("(async () => (await window.__TAURI_INTERNALS__.invoke('claude_catalog', { project: 'e2e' })).models.map((m) => m.value + ':' + m.effortLevels.length).join('|'))()");
      if (catalog !== "default:5|sonnet:3|claude-sim-legacy:0") throw new Error("catálogo: " + catalog);
    });

    const worktree = await page.eval("(async () => (await window.__TAURI_INTERNALS__.invoke('attempt_list', { project: 'e2e' }))[0].worktree)()");
    const file = join(worktree, "saludo.txt");
    if (!existsSync(file) || readFileSync(file, "utf8") !== CONTENT) throw new Error(`el agente no escribió ${file}`);
    if (!worktree.startsWith(worktrees)) throw new Error(`el worktree no está en la carpeta aislada: ${worktree}`);

    await step("abrir en VS Code el worktree del intento y el proyecto", async () => {
      const opened = async (folder) => {
        const end = Date.now() + 15_000;
        while (Date.now() < end) {
          const lines = existsSync(editorLog) ? readFileSync(editorLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
          if (lines.some((args) => args.length === 1 && args[0].toLowerCase() === folder.toLowerCase())) return;
          await sleep(250);
        }
        throw new Error(`el editor no recibió ${folder}: ${existsSync(editorLog) ? readFileSync(editorLog, "utf8") : "(sin llamadas)"}`);
      };
      // Va en «⋯» de la cabecera.
      await page.eval("document.querySelector('.ag-head button[aria-label=\"Más opciones\"]').click(), true");
      await until("menú ⋯ abierto", "!!__e2e.btn('Abrir el intento en VS Code')");
      await page.eval("__e2e.click('Abrir el intento en VS Code'), true");
      await opened(worktree);
      await page.eval("__e2e.click('Abrir el proyecto en VS Code'), true");
      await opened(repo);
    });

    await step("cerrar la sesión", async () => {
      await page.eval("__e2e.click('Cerrar la sesión'), true");
      await until("intento en revisión", "document.querySelector('.ag-attempt-state')?.textContent === 'en revisión' && __e2e.state() === 'Sin sesión'");
      log(`    cabecera en revisión, con tarea y check: ${await page.eval("__e2e.headH()")} px`);
      // Sin sesión, el check se despliega solo: ahí están ejecutar, aprobar e integrar.
      await until("check desplegado en revisión", "!!document.querySelector('.ag-check') && !!__e2e.btn('Ejecutar check') && document.querySelector('.ag-head .ag-check-chip').getAttribute('aria-expanded') === 'true'");
    });

    await step("revisar el diff", async () => {
      await page.eval("__e2e.click('Cambios'), true");
      await until("archivo en la lista", "[...document.querySelectorAll('.ag-review-file')].some((b) => b.textContent.includes('saludo.txt'))");
      await page.eval("[...document.querySelectorAll('.ag-review-file')].find((b) => b.textContent.includes('saludo.txt')).click(), true");
      await until("diff con el contenido", "!!document.querySelector('.ag-diff .cm-editor') && document.querySelector('.ag-diff').innerText.includes('hola desde el agente simulado')");
    });

    await step("ejecutar el check", async () => {
      await until("check anterior no vigente", "__e2e.badge() === 'falló'");
      await page.eval("__e2e.click('Ejecutar check'), true");
      await until("check vigente", "__e2e.badge() === 'pasó · vigente'");
    });

    await step("aprobar y cerrar", async () => {
      await page.eval("window.confirm = () => true, __e2e.click('Aprobar y cerrar'), true");
      await until("intento cerrado", "__e2e.badge() === 'cerrado' && !!document.querySelector('.ag-check-closed')");
      // Lo aprobado queda en un commit de la rama del intento, con solo lo revisado.
      const branch = `rascal/${TASK}-1`;
      const files = git(repo, "show", "--name-only", "--format=", branch).trim();
      if (files !== "saludo.txt") throw new Error(`commit de ${branch} con ${JSON.stringify(files)}`);
      const subject = git(repo, "log", "-1", "--format=%s", branch).trim();
      if (subject !== `${TASK}: Crear saludo`) throw new Error("mensaje del commit: " + subject);
      if (existsSync(join(repo, "saludo.txt"))) throw new Error("aprobar no debe tocar el checkout principal");
      await until("botón de integrar", "!!__e2e.btn('Integrar en main')");
    });

    await step("integrar en main con un clic", async () => {
      // Un cambio local sin relación en el checkout principal se respeta.
      writeFileSync(join(repo, "local.txt"), "mío\n");
      await page.eval("window.confirm = () => true, __e2e.click('Integrar en main'), true");
      await until("integrado", "(document.querySelector('.ag-integrate-done')?.textContent ?? '').replace(/\s+/g, ' ').includes('Integrado en main')");
      if (readFileSync(join(repo, "saludo.txt"), "utf8") !== CONTENT) throw new Error("saludo.txt no llegó a main");
      if (readFileSync(join(repo, "local.txt"), "utf8") !== "mío\n") throw new Error("se tocó un archivo local");
      const parents = git(repo, "log", "-1", "--format=%P", "main").trim().split(" ");
      if (parents.length !== 2) throw new Error("se esperaba un commit de merge en main");
      if (git(repo, "status", "--porcelain", "--", "saludo.txt").trim()) throw new Error("saludo.txt quedó sin commit en main");
      const again = await page.eval("window.__TAURI_INTERNALS__.invoke('attempt_integrate', { project: 'e2e' }).then(() => 'otra vez', (e) => String(e))");
      if (!again.includes("ya está integrado")) throw new Error("se integró dos veces: " + again);
    });

    await step("estado cerrado persistido y sin reanudar", async () => {
      const a = await page.eval("(async () => (await window.__TAURI_INTERNALS__.invoke('attempt_list', { project: 'e2e' }))[0])()");
      if (a.state !== "closed") throw new Error("estado en el registro: " + a.state);
      await until("sin Reanudar ni Abrir sesión", "!__e2e.btn('Reanudar') && !__e2e.btn('Abrir sesión') && !__e2e.btn('Ejecutar check')");
    });

    await step("tarea cerrada y roadmap al día", async () => {
      await until("tarea cerrada", `__e2e.taskState(${JSON.stringify(TASK)}) === 'Cerrada'`);
      await until("cerrada con el intento", `__e2e.task(${JSON.stringify(TASK)}).innerText.includes('Cerrada con el intento ${TASK}-1')`);
      await roadmapHas(`| ${TASK} | Crear saludo | Cerrada |`);
      if (await page.eval(`!!__e2e.btn('Nuevo intento', __e2e.task(${JSON.stringify(TASK)}))`)) throw new Error("una tarea cerrada ofrece otro intento");
    });

    await step("roadmap editado fuera: conflicto, agentes bloqueados, pausa", async () => {
      writeFileSync(roadmap, "notas mías\n");
      await page.eval("__e2e.click('Tarea', document.querySelector('.tasks')), true");
      await until("formulario de tarea", "!!document.querySelector('.tk-form')");
      await page.eval(`(() => {
        const f = document.querySelector('.tk-form');
        __e2e.type(f.querySelector('input'), 'Otra');
        __e2e.type(f.querySelector('textarea'), 'algo comprobable');
        return true;
      })()`);
      await sleep(100);
      await page.eval("__e2e.click('Crear', document.querySelector('.tk-form')), true");
      await until("exportación en conflicto", "document.querySelector('.tk-export')?.innerText.includes('en conflicto')");
      if (readFileSync(roadmap, "utf8") !== "notas mías\n") throw new Error("se sobrescribió un roadmap editado fuera");
      const err = await page.eval(
        "window.__TAURI_INTERNALS__.invoke('agent_start', { project: 'e2e', mode: 'newAttempt', attempt: null, agent: 'claude', task: 'E2E-2', base: null }).then(() => 'abrió', (e) => String(e))",
      );
      if (!err.includes("conflicto")) throw new Error("con el roadmap en conflicto se abrió un agente: " + err);
      // Un rechazo no deja la sesión en «Error»: vuelve a como estaba.
      await until("sesión sin estado de error", "document.querySelector('.ag-state')?.textContent === 'Sin sesión'");
      await page.eval("__e2e.click('Pausar exportación'), true");
      await until("exportación en pausa", "document.querySelector('.tk-export')?.innerText.includes('en pausa')");
      if (readFileSync(roadmap, "utf8") !== "notas mías\n") throw new Error("pausar tocó el archivo");
    });
    await step("avisos de escritorio: aprobación, turno y checks, sin falsos", async () => {
      const avisos = existsSync(notifyLog) ? readFileSync(notifyLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
      const kinds = avisos.map((a) => a.kind);
      // La primera aprobación es la de la petición enviada al empezar la tarea (se cerró sin decidir).
      const expect = ["approval", "checkFailed", "approval", "turnDone", "checkPassed"];
      if (JSON.stringify(kinds) !== JSON.stringify(expect)) throw new Error(`avisos ${JSON.stringify(kinds)}, se esperaban ${JSON.stringify(expect)}`);
      if (avisos[2].body !== "Claude pide cambiar un archivo: saludo.txt") throw new Error("texto de la aprobación: " + avisos[2].body);
      if (avisos.some((a) => a.shown)) throw new Error("con los avisos apagados se mostró uno");
      // La preferencia se lee de settings.json y el interruptor del menú la cambia y la guarda.
      if ((await page.eval("window.__TAURI_INTERNALS__.invoke('notifications_get')")) !== false) throw new Error("no se leyó la preferencia guardada");
      await page.eval("window.__TAURI_INTERNALS__.invoke('notifications_set', { enabled: true })");
      const saved = JSON.parse(readFileSync(join(data, "settings.json"), "utf8"));
      await page.eval("window.__TAURI_INTERNALS__.invoke('notifications_set', { enabled: false })");
      if (saved.notifications !== true) throw new Error("notifications_set no guardó: " + JSON.stringify(saved));
      if (!avisos.every((a) => a.title === "Rascal · E2E" && a.project === PROJECT)) throw new Error("título o proyecto: " + JSON.stringify(avisos[0]));
      if (!avisos[4].body.includes(`${TASK}-1`)) throw new Error("el aviso del check no nombra el intento: " + avisos[4].body);
    });

    await step("intento nuevo escribiendo y enviando, sin abrir nada antes", async () => {
      await page.eval("__e2e.click('Pausar exportación'), true").catch(() => {});
      await page.eval("__e2e.click('Intento nuevo'), true");
      await until("modo intento nuevo", "document.querySelector('.ag-compose-bar')?.innerText.includes('Rama nueva desde') && document.querySelector('.ag-compose-pick')?.value === 'main'");
      await until("vista de inicio", "document.querySelector('.ag-start-title')?.textContent.includes('¿Qué hacemos en E2E?')");
      await page.eval("__e2e.type(document.querySelector('.ag-compose textarea'), 'Crea saludo.txt otra vez'), true");
      await sleep(100);
      await page.eval("__e2e.click('Enviar'), true");
      const title = await until("aprobación en el intento nuevo", "document.querySelector('.ag-approval .ag-approval-title')?.textContent");
      if (!title.includes("Claude pide cambiar un archivo")) throw new Error("título inesperado: " + title);
      const a = await page.eval("(async () => (await window.__TAURI_INTERNALS__.invoke('attempt_list', { project: 'e2e' }))[0])()");
      if (!/^intento-\d+$/.test(a.name) || a.baseRef !== "main" || a.task !== null) throw new Error("intento nuevo: " + JSON.stringify({ name: a.name, base: a.baseRef, task: a.task }));
      await until("petición enviada", "__e2e.rows().some((r) => r.includes('Crea saludo.txt otra vez'))");
      await page.eval("__e2e.click('Permitir una vez', document.querySelector('.ag-approval')), true");
      await until("turno terminado", "__e2e.state() === 'Lista'");
      // La navegación lista el intento con su rama y lo marca como actual.
      await until("intento en la navegación", `document.querySelector('.nav .row.attempt.on')?.innerText.includes(${JSON.stringify(a.name)})`);
    });

    await step("panel Revisión: archivos, diff, comentario en una línea y pedir cambios", async () => {
      // El intento nuevo sale de main, que ya tiene saludo.txt: se le añade un archivo a mano.
      const wt = await page.eval("(async () => (await window.__TAURI_INTERNALS__.invoke('attempt_list', { project: 'e2e' }))[0].worktree)()");
      writeFileSync(join(wt, "notas.txt"), "primera línea\nsegunda línea\n");
      // En Review, delante va Revisión (archivos, diff y check) y Sesión queda como pestaña detrás.
      await page.eval("__e2e.click('Review'), true");
      await until("panel Revisión con el archivo", "[...document.querySelectorAll('.rv .rv-file')].some((f) => f.textContent.includes('notas.txt'))");
      const tabs = await page.eval("[...document.querySelectorAll('.dv-tab')].map((t) => t.textContent.trim())");
      if (!tabs.includes("Revisión") || !tabs.includes("Sesión")) throw new Error("pestañas de Review: " + JSON.stringify(tabs));
      await until(
        "diff abierto solo, con cifras y check",
        "document.querySelector('.rv-totals')?.textContent.includes('+2') && !!document.querySelector('.rv .cm-editor') && document.querySelector('.rv-diff').innerText.includes('primera línea') && !!document.querySelector('.rv .ag-check')",
      );
      // Comentar la línea 1 pulsando su número.
      await page.eval(`(() => {
        const g = [...document.querySelectorAll('.rv .cm-lineNumbers .cm-gutterElement')].find((e) => e.textContent.trim() === '1');
        const r = g.getBoundingClientRect();
        g.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: r.x + 2, clientY: r.y + r.height / 2 }));
        return true;
      })()`);
      await until("formulario del comentario", "document.querySelector('.rv-draft')?.innerText.includes('notas.txt:1') && document.activeElement === document.querySelector('.rv-draft textarea')");
      await page.eval("__e2e.type(document.querySelector('.rv-draft textarea'), 'Numera las dos líneas'), true");
      await page.eval("__e2e.click('Guardar comentario'), true");
      await until("comentario bajo su línea", "document.querySelector('.rv .cm-editor .rv-note')?.innerText.includes('Numera las dos líneas') && !!document.querySelector('.rv-file.on .rv-file-notes')");
      const stored = await page.eval("Object.keys(localStorage).filter((k) => k.startsWith('rascal.review.comments.e2e.')).map((k) => localStorage.getItem(k)).join('')");
      if (!stored.includes("Numera las dos líneas")) throw new Error("el comentario no se guardó: " + stored);
      // Marcar como visto.
      await page.eval("document.querySelector('.rv-file.on .rv-seen').click(), true");
      await until("progreso de lo visto", "document.querySelector('.rv-progress')?.textContent.trim() === '1 de 1 vistos' && document.querySelector('.rv-file.on .rv-seen').getAttribute('aria-checked') === 'true'");
      if (KEEP) await page.shot(join(tmp, "revision.png"));
      // Pedir cambios: el agente recibe los comentarios en un turno del mismo intento.
      await page.eval("__e2e.click('Pedir cambios (1)'), true");
      await until("resumen de la petición", "document.querySelector('.rv-request-list')?.innerText.includes('notas.txt:1')");
      await page.eval("__e2e.type(document.querySelector('.rv-request textarea'), 'Sin tocar nada más.'), true");
      if (KEEP) await page.shot(join(tmp, "pedir-cambios.png"));
      await page.eval("__e2e.click('Enviar a Claude'), true");
      await until(
        "petición en la conversación",
        "__e2e.rows().some((r) => r.includes('Revisé los cambios del intento') && r.includes('notas.txt:1') && r.includes('Numera las dos líneas') && r.includes('Además: Sin tocar nada más.'))",
      );
      await until("aprobación del turno de cambios", "!!document.querySelector('.ag-approval')");
      await page.eval("__e2e.click('Permitir una vez', document.querySelector('.ag-approval')), true");
      await until("turno de cambios terminado", "__e2e.state() === 'Lista'");
      // Enviados, los comentarios se vacían.
      const left = await page.eval("Object.keys(localStorage).filter((k) => k.startsWith('rascal.review.comments.e2e.')).length");
      if (left) throw new Error("quedaron comentarios tras pedir los cambios");
      await page.eval("__e2e.click('Build'), true");
      await until("de vuelta en Build", "!!document.querySelector('.ag-list') && !document.querySelector('.rv')");
    });

    await step("conversación: comando completo, «Ir al final», anuncio y movimiento", async () => {
      // Velo de legibilidad bajo todo el panel Sesión (P2-H): con --panel-alpha 0,6, 0,625 de negro;
      // la lista ya no lleva el suyo (no se suma dos veces).
      const veil = await page.eval("(() => { const a = (e) => Number((getComputedStyle(e).backgroundColor.match(/[\\d.]+(?=\\))/) || [0])[0]); const alpha = Number(getComputedStyle(document.documentElement).getPropertyValue('--panel-alpha')) || 0.6; return { agent: a(document.querySelector('.agent')), list: getComputedStyle(document.querySelector('.ag-list')).backgroundColor, want: (0.85 - alpha) / (1 - alpha) }; })()");
      if (Math.abs(veil.agent - veil.want) > 0.02 || !/rgba\(0, 0, 0, 0\)|transparent/.test(veil.list)) throw new Error("velo del panel Sesión: " + JSON.stringify(veil));
      // Lectores de pantalla: la lista es un registro que no lee el streaming; una región
      // aparte anuncia la respuesta completa al terminar el turno.
      if (!(await page.eval("(() => { const l = document.querySelector('.ag-list'); return l.getAttribute('role') === 'log' && l.getAttribute('aria-live') === 'off' && !!document.querySelector('.agent [role=status][aria-live=polite]'); })()")))
        throw new Error("la conversación no es un registro con región de anuncio");
      // Los menús emergentes se cierran con Escape y devuelven el foco al botón que los abre.
      const attach = "document.querySelector('.ag-compose button[aria-label=\"Adjuntar contexto\"]')";
      await page.eval(`${attach}.click(), true`);
      await until("menú de adjuntar abierto", `${attach}.getAttribute('aria-expanded') === 'true' && !!${attach}.parentElement.querySelector('[role=menuitem]')`);
      await page.eval(`${attach}.parentElement.querySelector('[role=menuitem]').focus(), true`);
      for (const type of ["keyDown", "keyUp"]) await page.call("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await until("Escape cierra el menú y devuelve el foco", `${attach}.getAttribute('aria-expanded') === 'false' && document.activeElement === ${attach}`);
      // Rendimiento del streaming: tareas largas del hilo principal mientras entran 42 mensajes.
      if (!(await page.eval("PerformanceObserver.supportedEntryTypes.includes('longtask')"))) throw new Error("el WebView no mide tareas largas: la medición no probaría nada");
      await page.eval("(() => { window.__lt = []; window.__ltObs = new PerformanceObserver((l) => window.__lt.push(...l.getEntries().map((e) => e.duration))); window.__ltObs.observe({ type: 'longtask' }); return true; })()");
      await page.eval("__e2e.type(document.querySelector('.ag-compose textarea'), '/largo'), true");
      await sleep(100);
      await page.eval("__e2e.click('Enviar'), true");
      // El comando no cabe en el resumen (elipsis); desplegado se lee entero, ajustado y con copiar.
      const tool = "[...document.querySelectorAll('.ag-tool')].find((t) => t.querySelector('summary code')?.title.includes('--no-cache'))";
      await until("comando largo en la conversación", `(() => { const t = ${tool}; return !!t && t.querySelector('.ag-tool-state').textContent === 'terminado'; })()`);
      // La acción va dentro de su línea gris: se despliega primero.
      await page.eval(`(${tool}).closest('.ag-line').querySelector('summary').click(), true`);
      await until("línea desplegada", `(${tool}).closest('.ag-line').open`);
      const cut = await page.eval(`(() => { const c = (${tool}).querySelector('summary code'); return c.scrollWidth > c.clientWidth; })()`);
      if (!cut) throw new Error("el comando largo no se corta en el resumen: la prueba no prueba nada");
      await page.eval(`(${tool}).querySelector('summary').click(), true`);
      const full = await until(
        "comando completo al desplegar",
        `(() => { const t = ${tool}, pre = t.querySelector('.ag-tool-cmd pre'); if (!t.open || !pre) return null; const r = pre.getBoundingClientRect(); return pre.textContent === t.querySelector('summary code').title && pre.scrollWidth <= pre.clientWidth && r.width > 0 && !!t.querySelector('.ag-tool-cmd button[aria-label="Copiar el comando"]') && t.querySelector('.ag-tool-out')?.textContent === 'compilado en 3,2 s' ? pre.textContent : null; })()`,
      );
      if (!full.startsWith("node scripts/build.mjs") || !full.endsWith("--no-cache")) throw new Error("comando: " + full);
      if (KEEP) await page.shot(join(tmp, "comando.png"));
      // Subir mientras entra la respuesta: no se arrastra al final y aparece «Ir al final»,
      // que avisa del contenido nuevo.
      await until("respuesta entrando", "__e2e.rows().some((r) => r.includes('Párrafo 3 '))");
      await page.eval("(() => { const l = document.querySelector('.ag-list'); l.scrollTop = 0; l.dispatchEvent(new Event('scroll')); return true; })()");
      await until("botón Ir al final", "!!document.querySelector('.ag-jump')");
      await until("aviso de contenido nuevo", "document.querySelector('.ag-jump.unseen')?.textContent.includes('Contenido nuevo')");
      if (await page.eval("document.querySelector('.ag-list').scrollTop > 40")) throw new Error("la conversación se desplazó sola mientras se leía arriba");
      if (KEEP) await page.shot(join(tmp, "ir-al-final.png"));
      await page.eval("document.querySelector('.ag-jump').click(), true");
      await until("vuelve al final y sigue pegado", "(() => { const l = document.querySelector('.ag-list'); return !document.querySelector('.ag-jump') && l.scrollHeight - l.scrollTop - l.clientHeight < 32; })()");
      await until("turno largo terminado", "__e2e.state() === 'Lista' && __e2e.rows().some((r) => r.includes('Fin del texto largo.'))");
      await until("sigue al final con todo dentro", "(() => { const l = document.querySelector('.ag-list'); return !document.querySelector('.ag-jump') && l.scrollHeight - l.scrollTop - l.clientHeight < 32; })()");
      const lt = await page.eval("(() => { window.__ltObs.disconnect(); const l = window.__lt; return { n: l.length, max: Math.round(Math.max(0, ...l)), total: Math.round(l.reduce((a, b) => a + b, 0)) }; })()");
      log(`    streaming de /largo: ${lt.n} tareas largas, máx ${lt.max} ms, total ${lt.total} ms`);
      if (lt.max > 250) throw new Error("el streaming bloquea el hilo principal: " + JSON.stringify(lt));
      await until("respuesta anunciada entera", "(() => { const s = document.querySelector('.agent [role=status]').textContent; return s.includes('Párrafo 1 ') && s.includes('Fin del texto largo.'); })()");
      // Asa del divisor: anima el recorte, no el tamaño; con movimiento reducido, sin recorte animado.
      const sash = "getComputedStyle(document.querySelector('.dockview-theme-rascal .dv-sash.dv-enabled'), '::after').transitionProperty";
      const normal = await page.eval(sash);
      if (/width|height/.test(normal) || !normal.includes("clip-path")) throw new Error("transición del asa: " + normal);
      await page.call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
      try {
        const reduced = await page.eval(sash);
        if (reduced.includes("clip-path") || !reduced.includes("opacity")) throw new Error("asa con movimiento reducido: " + reduced);
      } finally {
        await page.call("Emulation.setEmulatedMedia", { features: [] });
      }
    });

    await step("pegar texto largo: adjunto con vista previa, editar y enviar", async () => {
      const ta = "document.querySelector('.ag-compose textarea')";
      const pasteInto = (v) =>
        `(() => { const t = ${ta}; const dt = new DataTransfer(); dt.setData('text/plain', ${v}); t.focus(); return t.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })) === false; })()`;
      // 40 líneas con saltos de Windows y un bloque de código dentro: no deben romper el envío.
      const forty = "Array.from({ length: 40 }, (_, i) => i === 20 ? '```js' : 'línea ' + (i + 1) + ' del log pegado').join('\\r\\n')";
      await page.eval(`__e2e.type(${ta}, ''), true`);
      await sleep(100);
      const h0 = await page.eval(`${ta}.offsetHeight`);
      if (!(await page.eval(pasteInto(forty)))) throw new Error("el pegado largo no se interceptó");
      await until("chip del pegado y caja en una línea", `(() => { const c = document.querySelector('.ag-compose-chip.paste'); return !!c && c.innerText.includes('Texto pegado · 40 líneas') && ${ta}.value === '' && ${ta}.offsetHeight <= ${h0} + 2; })()`);
      // Vista previa: primeras líneas, cuántas faltan y las acciones.
      await page.eval("document.querySelector('.ag-compose-chip.paste .ag-chip-open').click(), true");
      await until("vista previa", "(() => { const p = document.querySelector('.ag-paste-preview'); return !!p && p.innerText.includes('línea 1 del log pegado') && p.innerText.includes('… y 28 líneas más') && !!__e2e.btn('Editar en el compositor', p) && !!__e2e.btn('Quitar', p); })()");
      if (KEEP) await page.shot(join(tmp, "pegado.png"));
      // Editar en el compositor: vuelve como texto y la caja crece hasta el 25 % del panel.
      await page.eval("__e2e.click('Editar en el compositor', document.querySelector('.ag-paste-preview')), true");
      await until("texto de vuelta en la caja con tope del 25 %", `(() => { const t = ${ta}, pane = t.closest('.dv-content-container').clientHeight; return !document.querySelector('.ag-compose-chip.paste') && !document.querySelector('.ag-paste-preview') && t.value.split('\\n').length === 40 && t.offsetHeight > ${h0} + 40 && t.offsetHeight <= Math.max(120, Math.round(pane * 0.25)) + 3 && getComputedStyle(t).overflowY === 'auto'; })()`);
      // Se vacía, se pega otra vez y se envía con una petición: viaja entero, en un bloque cercado.
      await page.eval(`__e2e.type(${ta}, ''), true`);
      await sleep(100);
      await page.eval(pasteInto(forty));
      await until("chip otra vez", "!!document.querySelector('.ag-compose-chip.paste')");
      await page.eval(`__e2e.type(${ta}, 'Resume este log'), true`);
      await sleep(100);
      await page.eval("__e2e.click('Enviar'), true");
      await until("petición con el pegado entero", "__e2e.rows().some((r) => r.includes('Resume este log') && r.includes('Texto pegado (40 líneas):') && r.includes('línea 40 del log pegado') && r.includes('````'))");
      await until("adjunto consumido", "!document.querySelector('.ag-compose-chip.paste')");
      await until("aprobación", "!!document.querySelector('.ag-approval')");
      await page.eval("__e2e.click('Permitir una vez', document.querySelector('.ag-approval')), true");
      await until("turno terminado", "__e2e.state() === 'Lista'");
    });

    await step("Claude ve y gestiona las tareas con las herramientas de Rascal", async () => {
      const tasks = "(async () => (await window.__TAURI_INTERNALS__.invoke('tasks_list', { project: 'e2e' })).tasks)()";
      const before = (await page.eval(tasks)).length;
      await page.eval("__e2e.type(document.querySelector('.ag-compose textarea'), '/tareas'), true");
      await sleep(100);
      await page.eval("__e2e.click('Enviar'), true");
      await until("turno de tareas terminado", "__e2e.rows().some((r) => r.includes('Creé '))");
      await until("sesión lista", "__e2e.state() === 'Lista'");
      const reply = await page.eval("__e2e.rows().find((r) => r.includes('Creé '))");
      // Vio las seis herramientas, la tarea cerrada de antes, sin pedir permiso y con el contexto de Rascal.
      for (const want of ["tasks_list", "task_start", `${TASK} [closed]`, "Permisos: mcp__rascal", "Contexto: sí"]) if (!reply.includes(want)) throw new Error(`falta «${want}» en: ${reply}`);
      // Lo hecho se ve en la conversación con nombres legibles, sin aprobaciones pendientes.
      // Las cinco acciones seguidas son una línea gris plegada, en lenguaje normal y sin fallos;
      // al abrirla se ven todas con nombres legibles.
      const group = "[...document.querySelectorAll('.ag-line')].find((g) => g.textContent.includes('Tareas · crear «Exportar CSV»'))";
      await until("acciones en una línea plegada", `(() => { const g = ${group}; return !!g && !g.open && g.querySelector('.ag-line-text').textContent === 'Gestionó tareas (5)' && !g.classList.contains('bad'); })()`);
      if (KEEP) await page.eval(`(${group}).scrollIntoView({ block: 'center' }), true`), await page.shot(join(tmp, "grupo.png"));
      await page.eval(`(${group}).querySelector('summary').click(), true`);
      await until("herramientas en la conversación", "__e2e.rows().some((r) => r.includes('Tareas · crear «Exportar CSV»')) && __e2e.rows().some((r) => r.includes('→ bloqueada'))");
      const after = await page.eval(tasks);
      if (after.length !== before + 2) throw new Error("tareas: " + after.length);
      const csv = after.find((t) => t.title === "Exportar CSV");
      const db = after.find((t) => t.title === "Migrar la base de datos");
      if (csv.state !== "ready" || csv.attempts.length !== 1 || csv.attempts[0].state !== "ready") throw new Error("CSV: " + JSON.stringify(csv));
      if (db.state !== "blocked" || db.mark?.by !== "claude" || !db.mark.note.includes("staging")) throw new Error("migración: " + JSON.stringify(db));
      // En el panel Tareas: la marca de Claude, el intento preparado listo para abrir y el cambio a mano.
      await page.eval("[...document.querySelectorAll('.nav .row')].find((e) => e.querySelector('.nav-label')?.textContent === 'Tareas').click(), true");
      const item = (key) => `document.querySelector('.tk-item[data-key="${key}"]')`;
      await until("tareas en el panel", `!!${item(db.key)} && !!${item(db.key)}.querySelector('.tk-by')`);
      await page.eval(`${item(db.key)}.querySelector('.tk-row').click(), true`);
      await until("marca de Claude", `${item(db.key)}.innerText.includes('Claude la marcó bloqueada: falta acceso a la base de staging')`);
      await page.eval(`${item(db.key)}.querySelector('[data-value="discarded"]').click(), true`);
      await until("descartada a mano", `(async () => (await ${tasks}).find((t) => t.key === '${db.key}').mark?.by === 'user')()`);
      // Desplegada sigue a la vista, atenuada; al plegarla sale de «Abiertas».
      await until("atenuada", `${item(db.key)}.classList.contains('done') && ${item(db.key)}.innerText.includes('Descartada')`);
      await page.eval(`${item(db.key)}.querySelector('.tk-row').click(), true`);
      await until("fuera de las abiertas", `!${item(db.key)}`);
      await page.eval(`${item(csv.key)}.querySelector('.tk-row').click(), true`);
      await until("intento preparado para abrir", `!!__e2e.btn('Abrir ${csv.attempts[0].name}')`);
      if (KEEP) await page.shot(join(tmp, "tareas.png"));
      // Con la sesión abierta, una tarea se pide en ella: no se pierde la conversación ni salta
      // «la sesión ya está activa», y al enviar el intento pasa a ser de la tarea.
      const other = after.find((t) => t.title === "Otra");
      await page.eval(`${item(other.key)}.querySelector('.tk-row').click(), true`);
      await until("pedir en la sesión", `!!__e2e.btn('Pedir en la sesión', ${item(other.key)})`);
      await page.eval(`__e2e.click('Pedir en la sesión', ${item(other.key)}), true`);
      await until("petición en la sesión abierta", `document.querySelector('.ag-compose textarea')?.value.startsWith('Trabaja en la tarea ${other.key}: Otra') && __e2e.rows().some((r) => r.includes('Creé '))`);
      if (await page.eval("!!document.querySelector('.ag-error')")) throw new Error("error al pedir en la sesión: " + (await page.eval("document.querySelector('.ag-error').innerText")));
      // Un texto largo hace crecer la caja hasta un tope y se desplaza dentro; la barra y Enviar
      // siguen en la caja, debajo del texto, y nada se sale del panel.
      const typeInto = (v) => `(() => { const t = document.querySelector('.ag-compose textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ${v}); t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`;
      const pedido = await page.eval("document.querySelector('.ag-compose textarea').value");
      const h0 = await page.eval("document.querySelector('.ag-compose textarea').offsetHeight");
      await page.eval(typeInto("Array.from({ length: 40 }, (_, i) => 'línea ' + (i + 1) + ' de un texto largo pegado en el compositor').join('\\n')"));
      await until("la caja crece con tope", `(() => { const t = document.querySelector('.ag-compose textarea'), box = t.closest('.ag-box'), pane = t.closest('.dv-content-container').getBoundingClientRect(), b = box.getBoundingClientRect(), send = box.querySelector('.ag-send').getBoundingClientRect(); return t.offsetHeight > ${h0} + 40 && t.scrollHeight > t.clientHeight && getComputedStyle(t).overflowY === 'auto' && b.bottom <= pane.bottom + 1 && send.top >= t.getBoundingClientRect().bottom && document.querySelector('.ag-list').clientHeight > 80; })()`);
      if (KEEP) await page.shot(join(tmp, "compositor.png"));
      await page.eval(typeInto(JSON.stringify(pedido)));
      await until("la caja vuelve a su tamaño", `document.querySelector('.ag-compose textarea').offsetHeight < ${h0} + 60`);
      await page.eval("__e2e.click('Enviar'), true");
      await until("aprobación en la misma sesión", "!!document.querySelector('.ag-approval')");
      await page.eval("__e2e.click('Permitir una vez', document.querySelector('.ag-approval')), true");
      await until("turno terminado", "__e2e.state() === 'Lista' && __e2e.rows().some((r) => r.includes('Creé '))");
      await until("intento de la tarea", `(async () => (await ${tasks}).find((t) => t.key === '${other.key}').state === 'running')()`);
      await until("tarea en la sesión", `document.querySelector('.ag-task-row')?.innerText.includes('${other.key}')`);
      await page.eval("[...document.querySelectorAll('.nav .row')].find((e) => e.querySelector('.nav-label')?.textContent === 'Sesión').click(), true");
      await page.eval("__e2e.click('Cerrar la sesión'), true");
      await until("sesión cerrada", "__e2e.state() === 'Sin sesión'");
      // Volver al intento anterior desde la navegación.
      await page.eval(`[...document.querySelectorAll('.nav .row.attempt')].find((r) => r.innerText.includes(${JSON.stringify(TASK)})).click(), true`);
      await until("intento anterior mostrado", `document.querySelector('.ag-attempt-pick')?.selectedOptions[0]?.textContent.startsWith('${TASK}-1')`);
    });

    await step("conversación como en Claude: tareas, captura a la vista, acción en curso, cambios y respuestas", async () => {
      await page.eval("__e2e.type(document.querySelector('.ag-compose textarea'), '/captura'), true");
      await sleep(100);
      await page.eval("__e2e.click('Enviar'), true");
      // Antes de que llegue nada, «Pensando…» con su tiempo.
      await until("pensando tras enviar", "(() => { const t = document.querySelector('.ag-thinking'); return !!t && /\\d+ s/.test(t.textContent); })()");
      // Mientras corre el comando, la línea dice lo que hace y cuánto lleva.
      const live = await until("acción en curso con su tiempo", "(() => { const l = document.querySelector('.ag-line.live'); return l && /^\\d+ s$/.test(l.querySelector('.ag-line-time')?.textContent ?? '') ? l.querySelector('.ag-line-text').textContent : null; })()");
      if (live !== "Pasa las pruebas de la interfaz") throw new Error("línea viva: " + live);
      await until("lista de tareas en curso", "document.querySelectorAll('.ag-todos').length === 1 && document.querySelector('.ag-todos header b').textContent === 'Pasando las pruebas'");
      // La captura leída se ve a tamaño de lectura.
      await until("captura a la vista", "(() => { const i = document.querySelector('.ag-line-wrap .ag-img img'); return !!i && i.complete && i.naturalWidth === 320; })()");
      // La respuesta final crece en su sitio, sin saltar entera, y luego queda terminada.
      const partial = await until("respuesta creciendo", "(() => { const m = document.querySelector('.ag-msg.from-agent.live'); const t = m?.innerText.trim() ?? ''; return t.length > 0 && t.length < 40 && t.startsWith('Listo') ? t : null; })()");
      if (!"Listo: ajusté los estilos y las pruebas pasan.".startsWith(partial)) throw new Error("texto parcial: " + partial);
      await until("turno terminado", "__e2e.state() === 'Lista' && __e2e.rows().some((r) => r.includes('las pruebas pasan')) && !document.querySelector('.ag-msg.live') && !document.querySelector('.ag-thinking')");
      if ((await page.eval("[...document.querySelectorAll('.ag-msg.from-agent')].filter((e) => e.innerText.includes('las pruebas pasan')).length")) !== 1) throw new Error("respuesta duplicada");
      const line = await page.eval("[...document.querySelectorAll('.ag-line-text')].map((e) => e.textContent).find((t) => t.includes('captura.png'))");
      if (line !== "Leyó captura.png, editó app.css, creó nuevo.ts, ejecutó un comando") throw new Error("línea de acciones: " + line);
      const stats = await page.eval("[...document.querySelectorAll('.ag-line')].find((l) => l.textContent.includes('captura.png')).querySelector('.ag-stats').textContent");
      if (stats !== "+7 −2") throw new Error("cifras de la línea: " + stats);
      if ((await page.eval("document.querySelector('.ag-todos header span').textContent")) !== "3 de 3") throw new Error("tareas sin terminar");
      // Tarjeta de cambios al final del turno.
      const card = await until("tarjeta de cambios", "(() => { const c = [...document.querySelectorAll('.ag-changes')].pop(); return c ? c.innerText.replace(/\\s+/g, ' ') : null; })()");
      if (!card.includes("Se modificaron 2 archivos +7 −2") || !card.includes("app.css") || !card.includes("nuevo.ts")) throw new Error("tarjeta: " + card);
      // Respuestas rápidas a la pregunta final: rellenan el compositor y se apartan.
      await until("respuestas rápidas", "JSON.stringify([...document.querySelectorAll('.ag-replies .tb-btn:not(.icon)')].map((b) => b.textContent)) === JSON.stringify(['Lo pruebas primero', 'Lo mergeo ya'])");
      if (KEEP) {
        await page.eval("document.querySelector('.ag-list').scrollTop = 1e9, true"), await sleep(200), await page.shot(join(tmp, "conversacion.png"));
        await page.eval("document.querySelector('.ag-line-wrap .ag-img').scrollIntoView({ block: 'center' }), true"), await sleep(200), await page.shot(join(tmp, "conversacion-captura.png"));
      }
      await page.eval("__e2e.click('Lo pruebas primero'), true");
      await until("respuesta en el compositor", "document.querySelector('.ag-compose textarea').value === 'Lo pruebas primero' && !document.querySelector('.ag-replies')");
      await page.eval("__e2e.type(document.querySelector('.ag-compose textarea'), ''), true");
      // La captura se amplía encima de todo y se cierra con Escape.
      await page.eval("document.querySelector('.ag-line-wrap .ag-img').click(), true");
      await until("captura ampliada", "!!document.querySelector('.ag-lightbox img')");
      for (const type of ["keyDown", "keyUp"]) await page.call("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await until("captura cerrada", "!document.querySelector('.ag-lightbox')");
    });

    await step("Claude termina una tarea: queda en revisión con su evidencia, y Tareas se refresca a mano", async () => {
      await page.eval("__e2e.type(document.querySelector('.ag-compose textarea'), '/revision'), true");
      await sleep(100);
      await page.eval("__e2e.click('Enviar'), true");
      await until("turno de revisión terminado", "__e2e.state() === 'Lista' && __e2e.rows().some((r) => r.includes('Hecho: '))");
      const reply = await page.eval("__e2e.rows().find((r) => r.includes('Hecho: '))");
      if (!reply.includes("queda en revisión")) throw new Error("respuesta: " + reply);
      const t = await page.eval("(async () => (await window.__TAURI_INTERNALS__.invoke('tasks_list', { project: 'e2e' })).tasks.find((t) => t.title === 'Documentar la API'))()");
      if (t.state !== "review" || t.mark?.by !== "claude" || !t.mark.note.includes("PATCH")) throw new Error("tarea: " + JSON.stringify(t));
      // En el panel: arriba (pide atención), con la evidencia y «Revisar».
      await page.eval("[...document.querySelectorAll('.nav .row')].find((e) => e.querySelector('.nav-label')?.textContent === 'Tareas').click(), true");
      await page.eval("__e2e.click('Refrescar tareas'), true");
      await until("refresco con giro", "!!document.querySelector('.tk-refresh.spinning')");
      await until("refresco terminado", "!document.querySelector('.tk-refresh.spinning')");
      const item = `document.querySelector('.tk-item[data-key="${t.key}"]')`;
      await until("tarea en revisión en el panel", `!!${item} && ${item}.innerText.includes('En revisión')`);
      await page.eval(`${item}.querySelector('.tk-row').click(), true`);
      await until("evidencia y Revisar", `${item}.innerText.includes('Claude la marcó en revisión: docs/api.md cubre') && !!__e2e.btn('Revisar', ${item})`);
      if (KEEP) await page.shot(join(tmp, "tarea-revision.png"));
      await page.eval(`${item}.querySelector('.tk-row').click(), true`);
      await page.eval("[...document.querySelectorAll('.nav .row')].find((e) => e.querySelector('.nav-label')?.textContent === 'Sesión').click(), true");
    });

    await step("tarea nueva en una conversación cargada: se envía con contexto limpio en el mismo intento", async () => {
      await page.eval("__e2e.type(document.querySelector('.ag-compose textarea'), '/grande'), true");
      await sleep(100);
      await page.eval("__e2e.click('Enviar'), true");
      await until("conversación cargada", "__e2e.state() === 'Lista' && __e2e.rows().some((r) => r.includes('Contexto cargado.'))");
      const attemptBefore = await page.eval("document.querySelector('.ag-branch-pill code')?.textContent");
      const t = await page.eval("window.__TAURI_INTERNALS__.invoke('task_create', { project: 'e2e', title: 'Revisar el README', acceptance: 'el README enlaza la guía' }).then((b) => b.tasks.find((t) => t.title === 'Revisar el README'))");
      await page.eval("[...document.querySelectorAll('.nav .row')].find((e) => e.querySelector('.nav-label')?.textContent === 'Tareas').click(), true");
      await page.eval("__e2e.click('Refrescar tareas'), true");
      const item = `document.querySelector('.tk-item[data-key="${t.key}"]')`;
      await until("tarea en el panel", `!!${item}`);
      await page.eval(`${item}.querySelector('.tk-row').click(), true`);
      await until("pedir en la sesión", `!!__e2e.btn('Pedir en la sesión', ${item})`);
      if (!(await page.eval(`!!${item}.querySelector('button[aria-label^="Copiar la tarea"]')`))) throw new Error("la tarea no tiene «Copiar»");
      await page.eval(`__e2e.click('Pedir en la sesión', ${item}), true`);
      await until("chip de contexto nuevo", "document.querySelector('.ag-clean')?.getAttribute('aria-checked') === 'true' && document.querySelector('.ag-clean').textContent.includes('Conversación nueva')");
      if (KEEP) await page.shot(join(tmp, "contexto-nuevo.png"));
      // Se puede desactivar y volver a activar.
      await page.eval("document.querySelector('.ag-clean').click(), true");
      await until("mismo contexto", "document.querySelector('.ag-clean').textContent.includes('Sigue la conversación · 90k')");
      await page.eval("document.querySelector('.ag-clean').click(), true");
      await page.eval("__e2e.click('Enviar'), true");
      // Conversación nueva en el mismo intento: lo anterior ya no está y la petición sí.
      await until("conversación nueva con la tarea", `!__e2e.rows().some((r) => r.includes('Contexto cargado.')) && __e2e.rows().some((r) => r.includes('Trabaja en la tarea ${t.key}'))`, 30_000);
      // El turno del simulado pide escribir un archivo: se rechaza y termina.
      await until("aprobación del turno", "!!__e2e.btn('Rechazar y terminar el turno')");
      await page.eval("__e2e.click('Rechazar y terminar el turno'), true");
      await until("turno terminado", "__e2e.state() === 'Lista'");
      const attemptAfter = await page.eval("document.querySelector('.ag-branch-pill code')?.textContent");
      if (attemptAfter !== attemptBefore) throw new Error(`cambió de intento: ${attemptBefore} → ${attemptAfter}`);
      if (await page.eval("!!document.querySelector('.ag-clean')")) throw new Error("el chip sigue a la vista");
    });

    await step("conversación fría (caché caducada): se propone contexto nuevo y no se reanuda", async () => {
      await page.eval("__e2e.type(document.querySelector('.ag-compose textarea'), '/frio'), true");
      await sleep(100);
      await page.eval("__e2e.click('Enviar'), true");
      await until("conversación guardada", "__e2e.state() === 'Lista' && __e2e.rows().some((r) => r.includes('Conversación guardada.'))");
      // Recién usada no está fría: sin chip.
      if (await page.eval("!!document.querySelector('.ag-clean')")) throw new Error("chip con la caché viva");
      await page.eval("__e2e.click('Cerrar la sesión'), true");
      // Cerrada, Rascal lee el transcript: última llamada hace 2 h con 90k de contexto.
      await page.eval("__e2e.type(document.querySelector('.ag-compose textarea'), '/grande'), true");
      await until("chip de conversación fría", "document.querySelector('.ag-clean')?.getAttribute('aria-checked') === 'true' && document.querySelector('.ag-clean').title.includes('2 h parada')");
      if (KEEP) await page.shot(join(tmp, "contexto-frio.png"));
      await page.eval("__e2e.click('Enviar'), true");
      await until("conversación nueva", "__e2e.state() === 'Lista' && __e2e.rows().some((r) => r.includes('Contexto cargado.'))", 30_000);
      const rows = await page.eval("__e2e.rows().join('\\n')");
      if (rows.includes("reanudó la conversación") || rows.includes("Conversación guardada.")) throw new Error("reanudó la conversación fría:\n" + rows);
    });

    await step("OpenCode: recomendación, selector común con búsqueda, intento nuevo, edición, permiso y respuesta", async () => {
      await page.eval("__e2e.click('Cerrar la sesión'), true");
      await until("sesión cerrada", "!!__e2e.btn('Intento nuevo') && !__e2e.btn('Intento nuevo').disabled");
      // Desde el intento de Claude (sin sesión), un modelo de OpenCode prepara un intento nuevo con él.
      await until("OpenCode como intento nuevo", "(async () => { const { menu } = await __e2e.openMenu('Modelo'); return menu.innerText.includes('INTENTO NUEVO') && !menu.querySelector('[data-value=\"opencode:deepseek/deepseek-v4-pro\"]').getAttribute('aria-disabled'); })()");
      await page.eval("__e2e.choose('Modelo', 'opencode:deepseek/deepseek-v4-pro')");
      await until("modo intento nuevo", "document.querySelector('.ag-compose-bar')?.innerText.includes('Rama nueva desde') && document.querySelector('button[data-picker=\"Modelo\"]')?.dataset.value === 'opencode:deepseek/deepseek-v4-pro'");
      // El agente sale del modelo elegido (no hay selector aparte): se lee en la cabecera.
      const agentSel = "({ OpenCode: 'opencode', Claude: 'claude' })[document.querySelector('.ag-provider')?.textContent.trim()]";
      // Recomendación según la petición: un cambio mecánico propone el DeepSeek gratuito; un clic lo aplica y cambia el agente.
      await page.eval("__e2e.type(document.querySelector('.ag-compose textarea'), 'Renombra la función y formatea el archivo'), true");
      await until("recomendación", "document.querySelector('.ag-suggest')?.innerText.includes('Sugerido: DeepSeek V4.1 Flash (gratis)')");
      if (KEEP) {
        await page.eval("__e2e.openMenu('Modelo').then(() => true)");
        await page.shot(join(tmp, "modelos-recomendados.png"));
        await page.eval("document.querySelector('button[data-picker=\"Modelo\"]').click(), true");
        // Anchos estrechos: la barra del compositor con chip, modo, modelo y esfuerzo.
        for (const w of [1280, 1024, 800]) {
          await page.call("Emulation.setDeviceMetricsOverride", { width: w, height: 800, deviceScaleFactor: 1, mobile: false });
          await sleep(300);
          await page.shot(join(tmp, `compositor-${w}.png`));
        }
        await page.call("Emulation.clearDeviceMetricsOverride", {});
        await sleep(300);
      }
      await page.eval("document.querySelector('.ag-suggest').click(), true");
      await until("agente y modelo recomendados", `${agentSel} === 'opencode' && document.querySelector('button[data-picker="Modelo"]')?.dataset.value === 'opencode:opencode/deepseek-v4.1-flash-free' && !document.querySelector('.ag-suggest')`);
      await until("MCP de OpenCode", "document.querySelector('.ag-mcp')?.textContent.includes('OpenCode')");
      // Selector común: Claude Code y OpenCode por proveedor, los recomendados arriba, sin embeddings.
      await until("selector común", "(async () => { const { menu } = await __e2e.openMenu('Modelo'); const t = menu.innerText; return t.includes('6 modelos de OpenCode') && t.includes('CLAUDE CODE') && t.includes('OPENCODE · DEEPSEEK') && t.includes('RECOMENDADO PARA') && !t.includes('embedding') && t.includes('gratis'); })()");
      await page.eval(`(() => {
        const box = document.querySelector('[role="menu"][aria-label="Modelo"] .pk-search');
        if (document.activeElement !== box) throw new Error('la búsqueda no tiene el foco');
        __e2e.type(box, 'qwen coder');
        return true;
      })()`);
      await until("filtrado", "[...document.querySelectorAll('[role=\"menu\"][aria-label=\"Modelo\"] [role=\"menuitemradio\"]')].map((i) => i.dataset.value).join() === 'opencode:openrouter/qwen/qwen3-coder'");
      if (KEEP) await page.shot(join(tmp, "opencode-modelos.png"));
      await page.eval("document.querySelector('[role=\"menu\"][aria-label=\"Modelo\"] .pk-search').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })), true");
      await until("modelo guardado", "document.querySelector('button[data-picker=\"Modelo\"]')?.dataset.value === 'opencode:openrouter/qwen/qwen3-coder'");
      const saved = await page.eval("(async () => (await window.__TAURI_INTERNALS__.invoke('projects_list')).find((p) => p.id === 'e2e').opencode)()");
      if (saved?.model !== "openrouter/qwen/qwen3-coder") throw new Error("modelo de OpenCode no guardado: " + JSON.stringify(saved));
      await page.eval("__e2e.type(document.querySelector('.ag-compose textarea'), 'Crea opencode.txt'), true");
      await sleep(100);
      await page.eval("__e2e.click('Enviar'), true");
      const title = await until("permiso del comando", "document.querySelector('.ag-approval .ag-approval-title')?.textContent");
      if (!title.includes("OpenCode pide ejecutar un comando")) throw new Error("título inesperado: " + title);
      if (!(await page.eval("document.querySelector('.ag-approval').innerText.includes('git status --short')"))) throw new Error("el permiso no muestra el comando");
      await page.eval("__e2e.click('Permitir una vez', document.querySelector('.ag-approval')), true");
      await until("respuesta con el modelo elegido", "__e2e.state() === 'Lista' && __e2e.rows().some((r) => r.includes('Hecho con openrouter/qwen/qwen3-coder: creé opencode.txt y git status lo muestra'))", 30_000);
      // El mensaje del usuario va antes que lo que el agente hizo con él.
      const order = await page.eval("(() => { const r = __e2e.rows(); return [r.findIndex((t) => t.includes('Crea opencode.txt')), r.findIndex((t) => t.includes('Editó opencode.txt'))]; })()");
      if (!(order[0] >= 0 && order[1] > order[0])) throw new Error("orden de la conversación: " + JSON.stringify(order));
      const a = await page.eval("(async () => (await window.__TAURI_INTERNALS__.invoke('attempt_list', { project: 'e2e' }))[0])()");
      if (a.agent !== "opencode" || !a.sessionRef?.startsWith("ses_")) throw new Error("intento: " + JSON.stringify({ agent: a.agent, ref: a.sessionRef }));
      if (!existsSync(join(a.worktree, "opencode.txt"))) throw new Error("OpenCode no escribió en el worktree del intento");
      // «Editar sin preguntar» (por defecto): la edición la aprobó Rascal solo; si no, el primer permiso
      // habría sido «pide cambiar un archivo» y no el del comando (comprobado arriba).
      if (!(await page.eval("__e2e.rows().some((r) => r.includes('en modo Editar sin preguntar'))"))) throw new Error("falta el aviso del modo al abrir");
      // Modo en caliente: Manual, guardado en el proyecto; «Automático» no existe en OpenCode.
      const modes = await page.eval("__e2e.options('Modo de permisos')");
      if (modes.map((m) => m.value).join("|") !== "default|acceptEdits|plan|bypassPermissions") throw new Error("modos de OpenCode: " + JSON.stringify(modes));
      await page.eval("__e2e.choose('Modo de permisos', 'default')");
      await until("modo Manual en la sesión", "__e2e.rows().some((r) => r.includes('OpenCode pasa a modo Manual'))");
      const savedMode = await page.eval("(async () => (await window.__TAURI_INTERNALS__.invoke('projects_list')).find((p) => p.id === 'e2e').opencode.mode)()");
      if (savedMode !== "default") throw new Error("modo de OpenCode no guardado: " + savedMode);
      // Copiar: en la petición y en la respuesta terminada.
      const copies = await page.eval("[...document.querySelectorAll('.ag-msg-row .ag-msg-copy')].map((b) => b.getAttribute('aria-label'))");
      // La fila de la respuesta no hereda nada del panel (.agent): mide lo que su texto.
      const rowH = await page.eval("Math.round(document.querySelector('.ag-msg-row.is-agent').getBoundingClientRect().height)");
      if (rowH > 120) throw new Error(`la fila de la respuesta mide ${rowH}px: hereda estilos que no son suyos`);
      if (!copies.includes("Copiar la petición") || !copies.includes("Copiar la respuesta (Markdown)")) throw new Error("botones de copiar: " + JSON.stringify(copies));
      // ↑ en la caja: la petición anterior; ↓ vuelve a lo que se estaba escribiendo.
      const arrows = await page.eval(`(async () => {
        const box = document.querySelector('.ag-compose textarea');
        __e2e.type(box, 'a medias');
        await new Promise((r) => setTimeout(r, 50));
        box.focus();
        box.setSelectionRange(0, 0);
        const key = async (k) => { box.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); await new Promise((r) => setTimeout(r, 80)); return box.value; };
        const up = await key('ArrowUp');
        const down = await key('ArrowDown');
        __e2e.type(box, '');
        return [up, down];
      })()`);
      if (arrows[0] !== "Crea opencode.txt" || arrows[1] !== "a medias") throw new Error("historial con flechas: " + JSON.stringify(arrows));
      if (KEEP) await page.shot(join(tmp, "opencode.png"));
    });

    await step("navegación en su ancho mínimo: la pestaña se ve entera", async () => {
      // Antes (mínimo de 180 px) dockview mandaba la pestaña al desplegable: «Proye ⌄ 1» (P2-I).
      const sashes = "[...document.querySelectorAll('.dv-horizontal > .dv-sash-container > .dv-sash.dv-enabled')]";
      const geo = await page.eval(`(() => {
        const nav = document.querySelector('.nav').closest('.dv-groupview').getBoundingClientRect();
        const all = ${sashes};
        const i = all.findIndex((e) => { const b = e.getBoundingClientRect(); return Math.abs(b.left + b.width / 2 - nav.right) < 8; });
        const b = all[i].getBoundingClientRect();
        return { i, x: b.left + b.width / 2, y: b.top + b.height / 2 };
      })()`);
      const mouse = (type, x, y) => page.call("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
      await mouse("mousePressed", geo.x, geo.y);
      for (let x = geo.x; x >= 0; x -= 20) await mouse("mouseMoved", x, geo.y);
      await mouse("mouseReleased", 0, geo.y);
      await sleep(300);
      const m = await page.eval(`(() => {
        const g = document.querySelector('.nav').closest('.dv-groupview');
        const tab = g.querySelector('.dv-tab').getBoundingClientRect(), acts = g.querySelector('.grp-actions').getBoundingClientRect();
        const dropdown = [...g.querySelectorAll('.dv-tabs-overflow-dropdown-default')].some((e) => e.getBoundingClientRect().width > 0);
        return { width: Math.round(g.getBoundingClientRect().width), tabEnd: Math.round(tab.right), actions: Math.round(acts.left), dropdown, text: g.querySelector('.dv-tab').innerText.trim() };
      })()`);
      log(`    navegación al mínimo: ${JSON.stringify(m)}`);
      if (KEEP) await page.shot(join(tmp, "nav-minimo.png"));
      if (m.dropdown || m.tabEnd > m.actions + 1 || !m.text.startsWith("Proyecto")) throw new Error("pestaña de la navegación cortada al mínimo: " + JSON.stringify(m));
      // Vuelve a su ancho con el mismo divisor.
      const now = await page.eval(`(() => { const b = ${sashes}[${geo.i}].getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
      await mouse("mousePressed", now.x, now.y);
      for (let x = now.x; x <= geo.x; x += 20) await mouse("mouseMoved", x, now.y);
      await mouse("mouseMoved", geo.x, now.y);
      await mouse("mouseReleased", geo.x, now.y);
      await sleep(300);
    });

    await step("Design: Preview con viewport, consola y captura a Claude; Referencias con recorte y paleta", async () => {
      // Página local: dos bloques de color, un error y un aviso de consola.
      const html = `<!doctype html><meta name="viewport" content="width=device-width"><title>Pedidos</title>
        <style>body{margin:0;background:#101012;color:#eee;font:16px system-ui}header{height:120px;background:#f05a28}main{padding:24px}</style>
        <header></header><main><h1>Pedidos</h1><p id="w"></p></main>
        <script>document.getElementById("w").textContent = innerWidth; console.error("fallo de prueba"); console.warn("aviso de prueba");</script>`;
      // /login imita un inicio de sesión en ventana emergente: avisa a quien la abrió y se cierra.
      const login = `<!doctype html><title>Entrar</title><p>Entrando…</p><script>opener.postMessage("sesion-ok", "*"); setTimeout(() => close(), 300);</script>`;
      const otra = `<!doctype html><title>Otra</title><p>otra</p>`;
      const server = createServer((req, res) =>
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(req.url.startsWith("/login") ? login : req.url.startsWith("/otra") ? otra : html),
      );
      await new Promise((r) => server.listen(0, "127.0.0.1", r));
      const url = `http://127.0.0.1:${server.address().port}/`;
      try {
        await page.eval("__e2e.click('Design'), true");
        await until("paneles de Design", "!!document.querySelector('.dz-url[aria-label=\\'Dirección de la app\\']') && !!document.querySelector('.dz-url[aria-label=\\'Dirección\\']')");
        // Preview: abrir, consola con el error y el aviso.
        await page.eval(`(() => { const i = document.querySelector(".dz-url[aria-label='Dirección de la app']"); __e2e.type(i, ${JSON.stringify(url)}); i.form.requestSubmit(); return true; })()`);
        await until("consola de la Preview", "document.querySelector('.dz-console .dz-count.err')?.textContent === '1 error' && document.querySelector('.dz-console .dz-count.warn')?.textContent === '1 aviso'");
        const inv = (cmd, args) => page.eval(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`);
        const inPreview = async (expr) => (await inv("design_cdp", { kind: "preview", method: "Runtime.evaluate", params: { expression: expr, awaitPromise: true, returnByValue: true } })).result?.value;
        // La página no puede usar Rascal: los comandos propios se rechazan desde un origen remoto.
        const ipc = await inPreview("(async () => { try { await window.__TAURI_INTERNALS__.invoke('projects_list'); return 'permitido'; } catch (e) { return 'rechazado: ' + e; } })()");
        if (!String(ipc).startsWith("rechazado")) throw new Error("la Preview pudo llamar a Rascal: " + ipc);
        // Viewport móvil: la página se maqueta a 390 px.
        await page.eval("document.querySelector('.dz-bar .seg button[aria-label^=\\'Móvil\\']').click(), true");
        await until("viewport móvil", "document.querySelector('.dz-console .dz-scale')?.textContent.startsWith('390×844')");
        await sleep(300);
        await inv("design_nav", { kind: "preview", action: "reload" });
        await sleep(800);
        const w = await inPreview("document.getElementById('w').textContent");
        if (w !== "390") throw new Error("ancho dentro de la Preview móvil: " + w);
        // Rejilla de 8 px dentro de la página.
        await page.eval("(() => { const s = document.querySelector('.dz-select[aria-label=Rejilla]'); s.value = '8px'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
        await until("rejilla", "document.querySelector('.dz-hint')?.textContent.includes('8 px')");
        for (let i = 0; i < 20 && !(await inPreview("!!document.getElementById('__rascal_grid')")); i++) await sleep(150);
        if (!(await inPreview("!!document.getElementById('__rascal_grid')"))) throw new Error("no se puso la rejilla en la página");
        // Enviar a Claude: captura + viewport + consola al compositor de Sesión.
        await page.eval("__e2e.click('Enviar a Claude'), true");
        await until(
          "borrador con la captura",
          "(document.querySelector('.ag-compose textarea')?.value ?? '').includes('Captura de la Preview de Pedidos') && document.querySelector('.ag-compose textarea').value.includes('Viewport: 390×844') && document.querySelector('.ag-compose textarea').value.includes('error: fallo de prueba') && [...document.querySelectorAll('.ag-compose-chip')].some((c) => (c.title ?? '').endsWith('.png'))",
        );
        if (await inPreview("!!document.getElementById('__rascal_grid')") !== true) throw new Error("la rejilla no volvió tras la captura");
        const refs = await inv("design_refs", { project: PROJECT });
        // La captura sale en píxeles del dispositivo: se comprueba la proporción del viewport.
        log(`    captura de la Preview: ${refs[0]?.width}×${refs[0]?.height}`);
        if (refs.length !== 1 || refs[0].source !== "preview" || Math.abs(refs[0].width / refs[0].height - 390 / 844) > 0.02 || !existsSync(refs[0].path)) throw new Error("captura de la Preview: " + JSON.stringify(refs));
        await page.eval("__e2e.type(document.querySelector('.ag-compose textarea'), ''), true");
        await page.eval("[...document.querySelectorAll('.ag-compose-chip button')].forEach((b) => b.click()), true");
        // Referencias: abrir la misma página, recortar la cabecera naranja con el ratón.
        await page.eval("__e2e.click('Design'), true").catch(() => {});
        await page.eval("document.querySelector('.dv-tab')?.isConnected && [...document.querySelectorAll('.dv-tab')].find((t) => t.textContent.trim() === 'Referencias')?.click(), true");
        await page.eval(`(() => { const i = document.querySelector(".dz-url[aria-label='Dirección']"); __e2e.type(i, ${JSON.stringify(url)}); i.form.requestSubmit(); return true; })()`);
        await until("referencia abierta", "!__e2e.btn('Recortar')?.disabled");
        await sleep(500);
        await page.eval("__e2e.click('Recortar'), true");
        await until("modo recorte", "__e2e.btn('Recortando…') !== null");
        await sleep(300);
        const mouse = (type, x, y) => inv("design_cdp", { kind: "refs", method: "Input.dispatchMouseEvent", params: { type, x, y, button: "left", clickCount: 1 } });
        await mouse("mousePressed", 10, 10);
        await mouse("mouseMoved", 200, 100);
        await mouse("mouseReleased", 200, 100);
        await until("recorte guardado", "document.querySelectorAll('.dz-ref').length === 2 && document.querySelectorAll('.dz-ref')[0].querySelectorAll('.dz-swatch').length >= 1");
        const cut = (await inv("design_refs", { project: PROJECT }))[0];
        log(`    recorte: ${cut.width}×${cut.height}`);
        if (cut.source !== "refs" || cut.width < 190 || Math.abs(cut.width / cut.height - 190 / 90) > 0.05) throw new Error("recorte: " + JSON.stringify({ w: cut.width, h: cut.height, s: cut.source }));
        if (cut.palette[0] !== "#f05a28") throw new Error("paleta del recorte: " + JSON.stringify(cut.palette));
        if (KEEP) {
          // Las vistas nativas no salen en la captura del documento principal: la ventana entera
          // se captura con PrintWindow.
          await sleep(300);
          try {
            execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(HERE, "winshot.ps1"), join(tmp, "design.png")], { stdio: "pipe" });
          } catch (e) {
            log(`    sin captura de la ventana: ${String(e.stderr ?? e).trim().split("\n")[0]}`);
          }
        }
        // Inicio de sesión en ventana emergente: ventana real con window.opener, que se cierra sola.
        const inRefs = async (expr) => (await inv("design_cdp", { kind: "refs", method: "Runtime.evaluate", params: { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true } })).result?.value;
        await inRefs("addEventListener('message', (e) => { document.title = 'recibido:' + e.data; }), true");
        await inRefs("window.open('/login', 'entrar', 'width=480,height=560'), true");
        let got = "";
        for (let i = 0; i < 40 && got !== "recibido:sesion-ok"; i++) {
          await sleep(150);
          got = await inRefs("document.title");
        }
        if (got !== "recibido:sesion-ok") throw new Error("la emergente no llegó a window.opener: " + got);
        const windows = async () => (await inv("plugin:window|get_all_windows", {})).filter((l) => l.startsWith("design-popup-"));
        let left = await windows();
        for (let i = 0; i < 20 && left.length; i++) await sleep(150), (left = await windows());
        if (left.length) throw new Error("la emergente no se cerró: " + JSON.stringify(left));
        if (!(await inv("design_url", { kind: "refs" })).endsWith("/")) throw new Error("la vista dejó su página al abrir la emergente");
        // Sin tamaño (target=_blank): se abre en la misma vista.
        await inRefs("window.open('/otra'), true");
        await until("enlace en la misma vista", "document.querySelector(\".dz-url[aria-label='Dirección']\")?.value.endsWith('/otra')");
        await page.eval("window.__TAURI_INTERNALS__.invoke('design_nav', { kind: 'refs', action: 'back' })");
        await until("de vuelta en la página", "document.querySelector(\".dz-url[aria-label='Dirección']\")?.value.endsWith('/')");
        // A Claude desde la tarjeta: nota, paleta y la captura adjunta.
        await page.eval("(() => { const n = document.querySelector('.dz-ref .dz-note'); __e2e.type(n, 'Cabecera de color pleno'); n.dispatchEvent(new FocusEvent('blur')); return true; })()");
        await page.eval("__e2e.click('A Claude', document.querySelector('.dz-ref')), true");
        await until("borrador con la referencia", "(document.querySelector('.ag-compose textarea')?.value ?? '').includes('Usa esta referencia de diseño: Pedidos') && document.querySelector('.ag-compose textarea').value.includes('Paleta dominante: #f05a28') && document.querySelector('.ag-compose textarea').value.includes('Nota: Cabecera de color pleno')");
        await page.eval("__e2e.type(document.querySelector('.ag-compose textarea'), ''), true");
        await page.eval("[...document.querySelectorAll('.ag-compose-chip button')].forEach((b) => b.click()), true");
        await page.eval("__e2e.click('Build'), true");
        await until("de vuelta en Build", "!document.querySelector('.dz')");
      } finally {
        server.close();
      }
    });

    await step("ajustes: shell y servicios del proyecto desde la interfaz", async () => {
      const projectsFile = join(data, "projects.json");
      const saved = () => JSON.parse(readFileSync(projectsFile, "utf8")).find((p) => p.id === PROJECT);
      // Servicios vacío lleva a Ajustes.
      await page.eval("[...document.querySelectorAll('.nav .row')].find((e) => e.querySelector('.nav-label')?.textContent === 'Servicios').click(), true");
      await until("enlace a Ajustes", "!!__e2e.btn('Configurar en Ajustes')");
      await page.eval("__e2e.click('Configurar en Ajustes'), true");
      await until("panel de ajustes", "!!document.querySelector('.settings-panel .st-form')");
      // Shell: cmd.
      await page.eval("__e2e.pick(document.querySelector('.settings-panel select'), 'cmd'), true");
      await sleep(100);
      await page.eval("__e2e.click('Guardar', document.querySelectorAll('.settings-panel .st-form')[0]), true");
      await until("shell guardado", "document.querySelectorAll('.settings-panel .st-ok').length === 1");
      if (saved().shell !== "cmd") throw new Error("shell en projects.json: " + saved().shell);
      // Dos servicios con el mismo nombre: rechazo sin escribir.
      const form = "document.querySelectorAll('.settings-panel .st-form')[1]";
      const fill = (i, name, program, args) => `(() => {
        const f = ${form}.querySelectorAll('.st-service')[${i}].querySelectorAll('input');
        __e2e.type(f[0], ${JSON.stringify(name)}); __e2e.type(f[1], ${JSON.stringify(program)}); __e2e.type(f[2], ${JSON.stringify(args)});
        return true;
      })()`;
      await page.eval(`__e2e.click('Servicio', ${form}), true`);
      await page.eval(`__e2e.click('Servicio', ${form}), true`);
      await until("dos servicios en el formulario", `${form}.querySelectorAll('.st-service').length === 2`);
      await page.eval(fill(0, "web", "node", 'server.js --title "mi web"'));
      await page.eval(fill(1, "Web", "node", "otro.js"));
      await sleep(100);
      await page.eval(`__e2e.click('Guardar', ${form}), true`);
      await until("rechazo por nombre repetido", `${form}.querySelector('.error')?.textContent.includes('dos servicios')`);
      if (saved().services?.length) throw new Error("se guardó una lista inválida");
      // Quitar el repetido y guardar.
      await page.eval(`__e2e.click('Quitar el servicio Web', ${form}), true`);
      await sleep(100);
      await page.eval(`__e2e.click('Guardar', ${form}), true`);
      await until("servicio guardado", `!!${form}.querySelector('.st-ok')`);
      const svc = saved().services;
      const one = svc?.length === 1 ? svc[0] : {};
      if (Object.keys(one).sort().join() !== "args,name,program" || one.name !== "web" || one.program !== "node" || JSON.stringify(one.args) !== JSON.stringify(["server.js", "--title", "mi web"])) throw new Error("servicios en projects.json: " + JSON.stringify(svc));
      await until("servicio en el panel Servicios", "[...document.querySelectorAll('.svc-name')].some((e) => e.textContent === 'web')");
      if (KEEP) await page.shot(join(tmp, "ajustes.png"));
      // Dejar el proyecto como estaba para el paso siguiente.
      await page.eval("window.__TAURI_INTERNALS__.invoke('project_set_services', { project: 'e2e', services: [] })");
      await page.eval("window.__TAURI_INTERNALS__.invoke('project_set_shell', { project: 'e2e', shell: null })");
      if (saved().services || saved().shell) throw new Error("no se limpiaron los ajustes: " + JSON.stringify(saved()));
      // Ajustes se abrió como pestaña junto a Tareas: volver a Tareas.
      await page.eval("[...document.querySelectorAll('.nav .row')].find((e) => e.querySelector('.nav-label')?.textContent === 'Tareas').click(), true");
      await until("Tareas visible", "!!document.querySelector('.tasks')");
    });

    await step("registrar proyectos: duplicado, worktree, alta, cambio y baja", async () => {
      const repo2 = join(tmp, "segundo");
      mkdirSync(join(repo2, "src"), { recursive: true });
      writeFileSync(join(repo2, "src", "a.txt"), "a\n");
      git(repo2, "init", "-q", "-b", "trabajo");
      git(repo2, "add", ".");
      git(repo2, "-c", "user.name=e2e", "-c", "user.email=e2e@localhost", "commit", "-q", "-m", "base");
      const add = async (path, name = "") => {
        await page.eval("__e2e.openProjects(), true");
        await until("menú de proyectos", "!!document.querySelector('.pj-menu')");
        await page.eval("document.querySelector('.pj-add') || __e2e.click('Añadir proyecto…', document.querySelector('.pj-menu')), true");
        await until("formulario de alta", "!!document.querySelector('.pj-add')");
        await page.eval(`(() => {
          const f = document.querySelector('.pj-add');
          const [p, n] = f.querySelectorAll('input');
          __e2e.type(p, ${JSON.stringify(path)});
          __e2e.type(n, ${JSON.stringify(name)});
          return true;
        })()`);
        await sleep(100);
        await page.eval("__e2e.click('Añadir', document.querySelector('.pj-add')), true");
      };
      // El mismo repositorio por una subcarpeta y con otras mayúsculas: se rechaza.
      mkdirSync(join(repo, "sub"), { recursive: true });
      await add(join(repo, "sub").toUpperCase());
      await until("duplicado rechazado", "document.querySelector('.pj-add .error')?.textContent.includes('ya está registrado como «E2E»')");
      if (KEEP) await page.shot(join(tmp, "proyectos.png"));
      // El worktree de un intento no es un proyecto.
      await add(worktree);
      await until("worktree rechazado", "document.querySelector('.pj-add .error')?.textContent.includes('worktree enlazado')");
      // Alta desde una subcarpeta: se registra la raíz y queda elegido, con su rama.
      await add(join(repo2, "src"), "Segundo");
      await until("proyecto nuevo elegido", "document.querySelector('.pj-btn .pj-name')?.textContent === 'Segundo' && document.querySelector('.pj-btn .branch')?.textContent === 'trabajo'");
      const list = await page.eval("window.__TAURI_INTERNALS__.invoke('projects_list')");
      const added = list.find((p) => p.id === "segundo");
      if (!added || added.root.toLowerCase() !== repo2.toLowerCase()) throw new Error("raíz registrada inesperada: " + JSON.stringify(added));
      await until("paneles en el proyecto nuevo", "document.querySelector('.tasks .svc-empty')?.textContent.startsWith('Sin tareas') && !document.querySelector('.ag-attempt')");
      // Volver a E2E: sus tareas y su intento cerrado siguen ahí.
      await page.eval("__e2e.openProjects(), true");
      await until("menú de proyectos", "!!document.querySelector('.pj-menu [role=menuitemradio]')");
      await page.eval("[...document.querySelectorAll('.pj-menu [role=menuitemradio]')].find((b) => b.textContent.startsWith('E2E')).click(), true");
      await until("de vuelta en E2E", "document.querySelector('.pj-btn .pj-name')?.textContent === 'E2E'");
      // Las cerradas no están en «Abiertas», el filtro por defecto: se miran en «Todas».
      await page.eval("[...document.querySelectorAll('.tk-filter button')].find((b) => b.textContent.startsWith('Todas')).click(), true");
      await until("tarea cerrada en Todas", `__e2e.taskState(${JSON.stringify(TASK)}) === 'Cerrada'`);
      // Quitar el segundo: deja de estar en la lista y su carpeta sigue en disco.
      await page.eval("window.confirm = () => true, __e2e.openProjects(), true");
      await until("menú de proyectos", "!!__e2e.btn('Quitar Segundo')");
      await page.eval("__e2e.click('Quitar Segundo'), true");
      await until("proyecto quitado", "![...document.querySelectorAll('.pj-menu [role=menuitemradio]')].some((b) => b.textContent.startsWith('Segundo'))");
      if (!existsSync(join(repo2, "src", "a.txt"))) throw new Error("quitar el proyecto borró archivos");
      await page.eval("document.querySelector('.pj-btn').click(), true");
    });

    if (KEEP) await page.shot(join(tmp, "final.png"));
  } catch (e) {
    failed = e;
    if (page) await page.shot(join(tmp, "fallo.png")).catch(() => {});
  } finally {
    if (page && saved) {
      await page
        .eval(`(() => { const s = ${JSON.stringify(saved)}; for (const [k, v] of Object.entries(s)) v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); return true; })()`)
        .catch(() => {});
    }
    page?.close();
    if (exited === null) {
      try {
        execFileSync("taskkill", ["/PID", String(app.pid), "/T", "/F"], { stdio: "ignore" });
      } catch {
        /* ya terminó */
      }
    }
    for (let i = 0; i < 40 && (await portOpen(DEV_PORT)); i++) await sleep(250);
    try {
      for (const line of git(repo, "worktree", "list", "--porcelain").split("\n")) {
        const w = line.startsWith("worktree ") ? line.slice(9) : null;
        if (w && w.replace(/\\/g, "/") !== repo.replace(/\\/g, "/")) git(repo, "worktree", "remove", "--force", w);
      }
    } catch {
      /* se borra con la carpeta */
    }
    if (failed || KEEP) {
      log(`se conserva ${tmp}`);
    } else {
      for (let i = 0; i < 20; i++) {
        try {
          rmSync(tmp, { recursive: true, force: true });
          break;
        } catch {
          await sleep(500);
        }
      }
    }
  }
  if (failed) {
    console.error(`\nFALLÓ: ${failed.message}\nCaptura: ${join(tmp, "fallo.png")}\nRegistro de la app: ${appLog}`);
    process.exit(1);
  }
  log("PASÓ: proyectos registrados sin duplicados, tarea creada, intento desde la tarea, aprobación, diff, check vigente, intento y tarea cerrados, roadmap exportado y conflicto respetado.");
}

main().catch((e) => {
  console.error(`\nFALLÓ: ${e.message}`);
  process.exit(1);
});
