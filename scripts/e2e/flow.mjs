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

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const CDP_PORT = 9334;
const DEV_PORT = 1420;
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
};
true`;

async function main() {
  if (await portOpen(DEV_PORT)) throw new Error(`el puerto ${DEV_PORT} está ocupado: cierra el \`pnpm tauri dev\` que esté corriendo`);
  if (await portOpen(CDP_PORT)) throw new Error(`el puerto ${CDP_PORT} está ocupado`);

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
    RASCAL_NOTIFY_LOG: notifyLog,
    RASCAL_EDITOR: join(HERE, "fake-editor.cmd"),
    E2E_EDITOR_LOG: editorLog,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP_PORT}`,
  };
  log("lanzando `pnpm tauri dev` (la primera vez compila)…");
  const app = spawn("pnpm tauri dev", { cwd: ROOT, env, stdio: ["ignore", out, out], shell: true, windowsHide: true });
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
      await until("sesión lista", "__e2e.state() === 'Lista' && document.querySelector('.ag-provider').textContent === 'Claude'");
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
      await page.eval("__e2e.click('Abrir el intento en VS Code'), true");
      await opened(worktree);
      await page.eval("__e2e.click('Abrir el proyecto en VS Code'), true");
      await opened(repo);
    });

    await step("cerrar la sesión", async () => {
      await page.eval("__e2e.click('Cerrar la sesión'), true");
      await until("intento en revisión", "document.querySelector('.ag-attempt-state')?.textContent === 'en revisión' && !document.querySelector('.ag-compose textarea:not([disabled])')");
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
      const expect = ["checkFailed", "approval", "turnDone", "checkPassed"];
      if (JSON.stringify(kinds) !== JSON.stringify(expect)) throw new Error(`avisos ${JSON.stringify(kinds)}, se esperaban ${JSON.stringify(expect)}`);
      if (avisos[1].body !== "Claude pide cambiar un archivo: saludo.txt") throw new Error("texto de la aprobación: " + avisos[1].body);
      if (avisos.some((a) => a.shown)) throw new Error("con los avisos apagados se mostró uno");
      // La preferencia se lee de settings.json y el interruptor del menú la cambia y la guarda.
      if ((await page.eval("window.__TAURI_INTERNALS__.invoke('notifications_get')")) !== false) throw new Error("no se leyó la preferencia guardada");
      await page.eval("window.__TAURI_INTERNALS__.invoke('notifications_set', { enabled: true })");
      const saved = JSON.parse(readFileSync(join(data, "settings.json"), "utf8"));
      await page.eval("window.__TAURI_INTERNALS__.invoke('notifications_set', { enabled: false })");
      if (saved.notifications !== true) throw new Error("notifications_set no guardó: " + JSON.stringify(saved));
      if (!avisos.every((a) => a.title === "Rascal · E2E" && a.project === PROJECT)) throw new Error("título o proyecto: " + JSON.stringify(avisos[0]));
      if (!avisos[3].body.includes(`${TASK}-1`)) throw new Error("el aviso del check no nombra el intento: " + avisos[3].body);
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
      await until("de vuelta en E2E", `document.querySelector('.pj-btn .pj-name')?.textContent === 'E2E' && __e2e.taskState(${JSON.stringify(TASK)}) === 'Cerrada'`);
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
