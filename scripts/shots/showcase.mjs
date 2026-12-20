// Capturas del README con agentes reales.
//
//   pnpm shots            (deja las PNG en docs/screenshots/raw y las WebP en docs/screenshots)
//
// Crea el «Recetario» (scripts/shots/demo.mjs) en %USERPROFILE%\.rascal-lab\showcase-<fecha>,
// abre Rascal con datos y worktrees propios de esa carpeta y lo recorre por CDP como una persona:
// Claude explica el proyecto y crea una tarea con sus herramientas, trabaja otra con aprobaciones,
// se revisa el diff, pasa el check, se aprueba e integra; OpenCode hace la tercera con el modelo
// sugerido, y Design abre la web en la Preview. Usa tu Claude Code y tu OpenCode (gasta algo de
// cuota) y no toca tus datos de Rascal. Las respuestas cambian en cada ejecución.
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { HELPERS, Page, ROOT, debugAppRunning, git, portOpen, sleep } from "../e2e/harness.mjs";
import { writeDemo } from "./demo.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CDP_PORT = 9335;
const PROJECT = "recetario";
const WIDTH = 1600;
const HEIGHT = 1000;
const TURN_TIMEOUT = 10 * 60_000;
// Modelo de OpenCode para su captura (`proveedor/modelo`, p. ej. openai/gpt-5.4-mini); sin él, uno gratuito.
const WANT_MODEL = process.env.RASCAL_SHOTS_OPENCODE_MODEL || null;
const OUT = join(ROOT, "docs", "screenshots");
const RAW = join(OUT, "raw");
// Una parte concreta: `pnpm shots -- --solo opencode,design` (para repetir una captura).
const ONLY = (() => {
  const i = process.argv.indexOf("--solo");
  return i > 0 ? new Set(process.argv[i + 1].split(",")) : null;
})();

const t0 = Date.now();
const log = (msg) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s] ${msg}`);

async function main() {
  let devPort = 1420;
  let sideBySide = false;
  if (await portOpen(devPort)) {
    devPort = 1421;
    sideBySide = true;
    if (await portOpen(devPort)) throw new Error("los puertos 1420 y 1421 están ocupados: cierra un `pnpm tauri dev`");
  }
  if (await portOpen(CDP_PORT)) throw new Error(`el puerto ${CDP_PORT} está ocupado`);
  if (!sideBySide && debugAppRunning()) sideBySide = true;

  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "");
  const lab = join(homedir(), ".rascal-lab", `showcase-${stamp}`);
  const data = join(lab, "data");
  const worktrees = join(lab, "worktrees");
  const repo = join(lab, "recetario");
  for (const d of [data, worktrees, RAW]) mkdirSync(d, { recursive: true });
  writeDemo(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "Recetario");
  git(repo, "config", "user.email", "recetario@localhost");
  git(repo, "config", "commit.gpgsign", "false");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "Recetario: lista de recetas con búsqueda");
  writeFileSync(
    join(data, "projects.json"),
    JSON.stringify([{ id: PROJECT, name: "Recetario", root: repo, shell: null, services: [], check: { program: "node", args: ["--test"], timeoutSecs: 120 } }], null, 2),
  );
  writeFileSync(join(data, "settings.json"), JSON.stringify({ notifications: false }));
  log(`laboratorio: ${lab}`);

  const appLog = join(lab, "app.log");
  const env = {
    ...process.env,
    RASCAL_DATA_DIR: data,
    RASCAL_WORKTREES: worktrees,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP_PORT}`,
    WEBVIEW2_USER_DATA_FOLDER: join(lab, "webview2"),
    RASCAL_DEV_PORT: String(devPort),
    ...(sideBySide ? { CARGO_TARGET_DIR: join(ROOT, "target", "e2e") } : {}),
  };
  const devCmd = sideBySide ? `pnpm tauri dev --config "{\\"build\\":{\\"devUrl\\":\\"http://127.0.0.1:${devPort}\\"}}"` : "pnpm tauri dev";
  log("lanzando Rascal…");
  const app = spawn(devCmd, { cwd: ROOT, env, stdio: ["ignore", openSync(appLog, "w"), openSync(appLog, "a")], shell: true, windowsHide: true });
  let exited = null;
  app.on("exit", (c) => (exited = c));
  let web = null;
  let page = null;
  const shots = [];

  try {
    for (const end = Date.now() + 15 * 60_000; !page; ) {
      if (exited !== null) throw new Error(`la app terminó (código ${exited}); ver ${appLog}`);
      if (Date.now() > end) throw new Error(`la app no arrancó; ver ${appLog}`);
      page = await Page.connect(CDP_PORT, devPort).catch(() => null);
      if (!page) await sleep(2000);
    }
    const until = async (what, expr, timeout = 60_000) => {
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
        await sleep(400);
      }
    };
    const size = () => page.call("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false });
    const shot = async (name, what) => {
      await sleep(600);
      await page.shot(join(RAW, `${name}.png`));
      shots.push(name);
      log(`captura ${name}: ${what}`);
    };
    const want = (part) => !ONLY || ONLY.has(part);
    const js = JSON.stringify;

    await until("página cargada", "document.readyState === 'complete' && !!document.querySelector('.agent')", 120_000);
    await page.eval(`localStorage.setItem("rascal.agent.project", ${js(PROJECT)}), localStorage.setItem("rascal.agent.kind", "claude"), location.reload(), true`);
    await sleep(1500);
    await until("panel recargado", "document.readyState === 'complete' && !!document.querySelector('.ag-head')", 60_000);
    await page.eval(HELPERS);
    await size();
    await until("proyecto en la barra", "document.querySelector('.pj-btn .pj-name')?.textContent === 'Recetario'");

    /** Un turno del agente: aprueba lo que pida (la primera tarjeta, capturada si se pide) hasta que queda Lista. */
    const turn = async (what, { approvalShot } = {}) => {
      // Empieza cuando el agente trabaja (o pide permiso): «Lista» y «Sin sesión» son el antes.
      await until(`${what}: empieza`, "__e2e.state() === 'Trabajando' || !!document.querySelector('.ag-approval')", 180_000);
      const end = Date.now() + TURN_TIMEOUT;
      let approvals = 0;
      for (;;) {
        if (Date.now() > end) throw new Error(`${what}: el turno no terminó en ${TURN_TIMEOUT / 60000} min`);
        const card = await page.eval("!!document.querySelector('.ag-approval')");
        if (card) {
          if (approvalShot && approvals === 0) await shot(approvalShot, "el agente pide permiso");
          await page.eval("__e2e.click('Permitir una vez', document.querySelector('.ag-approval')), true").catch(() => {});
          approvals++;
          await sleep(800);
          continue;
        }
        const state = await page.eval("__e2e.state()");
        if (state === "Lista") break;
        if (state === "Error" || state === "Bloqueada" || state === "Sin sesión") throw new Error(`${what}: la sesión quedó en «${state}»`);
        await sleep(1000);
      }
      log(`${what}: turno terminado (${approvals} aprobaciones)`);
      await page.eval("document.querySelector('.ag-list') && (document.querySelector('.ag-list').scrollTop = 1e9), true");
    };
    const send = async (text) => {
      await page.eval(`__e2e.type(document.querySelector('.ag-compose textarea'), ${js(text)}), true`);
      await sleep(150);
      await page.eval("__e2e.click('Enviar'), true");
    };
    const openTasks = () =>
      page.eval(`(() => {
        if (!document.querySelector('.tasks')) [...document.querySelectorAll('.row.link')].find((e) => e.querySelector('.nav-label')?.textContent === 'Tareas')?.click();
        return true;
      })()`);
    const createTask = async (title, criterion) => {
      await openTasks();
      await until("panel de tareas", "!!document.querySelector('.tasks .ag-head')");
      await page.eval("__e2e.click('Tarea', document.querySelector('.tasks')), true");
      await until("formulario de tarea", "!!document.querySelector('.tk-form')");
      await page.eval(`(() => { const f = document.querySelector('.tk-form'); __e2e.type(f.querySelector('input'), ${js(title)}); __e2e.type(f.querySelector('textarea'), ${js(criterion)}); return true; })()`);
      await sleep(150);
      await page.eval("__e2e.click('Crear', document.querySelector('.tk-form')), true");
      await until("tarea creada", "!document.querySelector('.tk-form')");
    };
    const startTask = async (key) => {
      await until(`${key} en Tareas`, `!!__e2e.task(${js(key)})`, 30_000);
      await page.eval(`__e2e.task(${js(key)}).querySelector('.tk-row').click(), true`);
      await until(`detalle de ${key}`, `!!__e2e.btn('Empezar', __e2e.task(${js(key)}))`);
      await page.eval(`__e2e.click('Empezar', __e2e.task(${js(key)})), true`);
      await until("petición propuesta", `(document.querySelector('.ag-compose textarea')?.value ?? '').includes(${js(key)})`);
    };
    const closeSession = async () => {
      if (await page.eval("!!__e2e.btn('Cerrar la sesión') && !__e2e.btn('Cerrar la sesión').disabled")) {
        await page.eval("__e2e.click('Cerrar la sesión'), true");
        await until("sesión cerrada", "__e2e.state() === 'Sin sesión'", 60_000);
      }
    };

    await createTask("Búsqueda que ignore las tildes", "filtrar(RECETAS, \"cafe\") encuentra «Café de olla» y `node --test` pasa con una prueba nueva para las tildes.");
    await createTask("Ordenar por tiempo de preparación", "Hay una función ordenarPorMinutos(recetas) que no modifica la lista original, con su prueba; `node --test` pasa.");

    if (want("build")) {
      // 1. Claude lee el proyecto y crea una tarea con las herramientas de Rascal.
      await send(
        "Explícame en pocas líneas cómo está organizado este proyecto y qué harías primero para mejorarlo. Después crea con tus herramientas de Rascal una tarea «Modo oscuro» con un criterio de aceptación que se pueda comprobar. No cambies archivos.",
      );
      await turn("Claude explica el proyecto");
      await until("tarea creada por Claude", "document.querySelectorAll('.tk-item').length >= 3", 30_000).catch(() => log("Claude no creó la tarea; sigo"));
      await page.eval("__e2e.click(__e2e.btn('Actualizar las tareas') ? 'Actualizar las tareas' : 'Build'), true").catch(() => {});
      await shot("01-build", "Build: Claude explica el proyecto y crea una tarea");
      await closeSession();
    }

    if (want("claude")) {
      // 2. Claude trabaja REC-1 en su intento; en modo Manual pide permiso para editar.
      await startTask("REC-1");
      await shot("02-tarea-a-peticion", "Empezar una tarea propone la petición en Sesión");
      await page.eval("__e2e.click('Enviar'), true");
      await turn("Claude trabaja REC-1", { approvalShot: "03-aprobacion" });
      await shot("04-conversacion", "La conversación: acciones agrupadas, cambios y respuesta");
      await closeSession();

      // 3. Review: diff, check y aprobar.
      await page.eval("__e2e.click('Review'), true");
      await until("panel Revisión", "!!document.querySelector('.rv .rv-file')", 30_000);
      await page.eval("document.querySelector('.rv .rv-file')?.click(), true");
      await until("diff", "!!document.querySelector('.rv .cm-editor')", 30_000);
      // En Review, Sesión queda como pestaña detrás con su propio check: se usa el del panel Revisión,
      // que no rotula «pasó»: con el check vigente y en verde se habilita «Aprobar y cerrar».
      const badge = "document.querySelector('.ag-check-badge')?.textContent ?? ''";
      const approvable = "(() => { const b = __e2e.btn('Aprobar y cerrar', document.querySelector('.rv')); return !!b && !b.disabled; })()";
      await until("check en Revisión", "!!__e2e.btn('Ejecutar check', document.querySelector('.rv'))", 30_000);
      await page.eval("__e2e.click('Ejecutar check', document.querySelector('.rv')), true");
      const passed = await until("check que pasa", approvable, 180_000).catch(() => false);
      await shot("05-revision", `Review: diff y check (${passed ? "pasó" : "sin pasar"})`);
      if (passed) {
        await page.eval("window.confirm = () => true, __e2e.click('Aprobar y cerrar', __e2e.btn('Aprobar y cerrar', document.querySelector('.rv')) ? document.querySelector('.rv') : document), true");
        await until("aprobado y cerrado: botón de integrar", "!!__e2e.btn('Integrar en main')", 60_000);
        await page.eval("window.confirm = () => true, __e2e.click('Integrar en main', __e2e.btn('Integrar en main', document.querySelector('.rv')) ? document.querySelector('.rv') : document), true");
        await until("integrado", "(document.querySelector('.ag-integrate-done')?.textContent ?? '').includes('Integrado en main')", 60_000);
        await shot("06-integrado", "Aprobado, cerrado e integrado en main con un clic");
      }
      await page.eval("__e2e.click('Build'), true");
    }

    if (want("opencode")) {
      // 4. REC-2 con OpenCode: selector común con la recomendación para la tarea.
      await openTasks();
      await startTask("REC-2");
      await page.eval("__e2e.openMenu('Modelo'), true");
      await until("menú de modelos", "!!document.querySelector('[role=\"menu\"][aria-label=\"Modelo\"]')");
      // Con cientos de modelos el menú sin filtrar solo pinta los primeros: se busca «free», que
      // además enseña la búsqueda y las marcas de gratis. `opencode models` tarda unos segundos.
      await until("catálogo de OpenCode", "!!document.querySelector('[role=\"menu\"][aria-label=\"Modelo\"] [data-value^=\"opencode:\"]')", 90_000).catch(() => {});
      await page.eval(`__e2e.type(document.querySelector('[role="menu"][aria-label="Modelo"] input'), ${js(WANT_MODEL ? WANT_MODEL.split("/").pop() : "free")}), true`);
      await until(
        "modelos gratuitos",
        "[...document.querySelectorAll('[role=\"menu\"][aria-label=\"Modelo\"] [role=\"menuitemradio\"]')].some((i) => /^(rec:)?opencode:.+free/.test(i.dataset.value))",
        30_000,
      ).catch(() => log("sin modelos gratuitos de OpenCode en el catálogo"));
      await page.eval("document.querySelector('[role=\"menu\"][aria-label=\"Modelo\"]').scrollTop = 0, true");
      await sleep(800);
      await shot("07-modelos", "Un selector para Claude Code y OpenCode, con la recomendación para la tarea");
      const options = await page.eval("[...document.querySelector('[role=\"menu\"][aria-label=\"Modelo\"]').querySelectorAll('[role=\"menuitemradio\"]')].map((i) => ({ value: i.dataset.value, disabled: i.getAttribute('aria-disabled') === 'true' }))");
      await page.eval("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), document.querySelector('button[data-picker=\"Modelo\"]').getAttribute('aria-expanded') === 'true' && document.querySelector('button[data-picker=\"Modelo\"]').click(), true");
      // Un modelo gratuito: no depende de credenciales de un proveedor de pago en tu OpenCode.
      // Primero los de OpenCode Zen (`opencode/…-free`), que no piden credenciales de otro proveedor.
      const free = options.filter((o) => !o.disabled && /^(rec:)?opencode:.+free/.test(o.value));
      const pick = WANT_MODEL ? options.find((o) => !o.disabled && o.value.endsWith(`opencode:${WANT_MODEL}`)) : free.find((o) => /opencode:opencode\/deepseek/.test(o.value)) ?? free.find((o) => /opencode:opencode\//.test(o.value)) ?? free[0];
      if (!pick) {
        log("sin modelos de OpenCode: se salta");
      } else {
        await page.eval(`__e2e.choose('Modelo', ${js(pick.value)})`);
        await until("OpenCode elegido", "document.querySelector('.ag-provider')?.textContent === 'OpenCode'", 30_000);
        log(`OpenCode con ${pick.value}`);
        await page.eval("__e2e.click('Enviar'), true");
        try {
          await turn("OpenCode trabaja REC-2");
          await shot("08-opencode", "OpenCode en su propio intento, con modo de permisos y modelo");
        } catch (e) {
          log(`OpenCode no terminó: ${e.message}`);
          await shot("08-opencode", "OpenCode (turno sin terminar)");
        }
        await closeSession().catch(() => {});
      }
    }

    if (want("design")) {
      // 5. Design: la web del Recetario en la Preview, a ancho móvil.
      const port = 5180;
      if (await portOpen(port)) throw new Error(`el puerto ${port} está ocupado`);
      web = spawn(process.execPath, ["server.mjs"], { cwd: repo, env: { ...process.env, PORT: String(port) }, stdio: "ignore", windowsHide: true });
      for (let i = 0; i < 40 && !(await portOpen(port)); i++) await sleep(250);
      await page.eval("__e2e.click('Design'), true");
      await until("Preview", "!!document.querySelector(\".dz-url[aria-label='Dirección de la app']\")", 30_000);
      await page.eval(`(() => { const i = document.querySelector(".dz-url[aria-label='Dirección de la app']"); __e2e.type(i, "http://127.0.0.1:${port}/"); i.form.requestSubmit(); return true; })()`);
      await sleep(2500);
      await page.eval("document.querySelector('.dz-bar .seg button[aria-label^=\\'Móvil\\']')?.click(), true");
      await sleep(1500);
      // Las vistas nativas de Design no salen en la captura del documento: ventana entera.
      await page.call("Emulation.clearDeviceMetricsOverride");
      await sleep(1000);
      execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(ROOT, "scripts", "e2e", "winshot.ps1"), join(RAW, "09-design.png")], { stdio: "pipe" });
      shots.push("09-design");
      log("captura 09-design: Design con la Preview del Recetario");
      await size();
      await page.eval("__e2e.click('Build'), true");
    }
  } catch (e) {
    if (page) await page.shot(join(RAW, "fallo.png")).catch(() => {});
    throw new Error(`${e.message}\nCaptura del fallo: ${join(RAW, "fallo.png")}\nRegistro de la app: ${appLog}`);
  } finally {
    page?.close();
    web?.kill();
    if (exited === null) {
      try {
        execFileSync("taskkill", ["/PID", String(app.pid), "/T", "/F"], { stdio: "ignore" });
      } catch {
        /* ya terminó */
      }
    }
  }

  // WebP para el README: más ligeras que PNG con la misma nitidez.
  // Todas las de raw (también las de pasadas anteriores con --solo), menos la del fallo.
  for (const name of readdirSync(RAW).filter((f) => f.endsWith(".png") && f !== "fallo.png").map((f) => f.slice(0, -4))) {
    const png = join(RAW, `${name}.png`);
    const webp = join(OUT, `${name}.webp`);
    try {
      execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", png, "-c:v", "libwebp", "-quality", "88", webp], { stdio: "inherit" });
    } catch (e) {
      throw new Error(`no se pudo convertir ${name} a WebP: hace falta ffmpeg en el PATH (winget install Gyan.FFmpeg). ${e.message}`);
    }
  }
  log(`listo: ${shots.length} capturas en ${OUT} (laboratorio en ${lab})`);
  if (!existsSync(OUT) || !readdirSync(OUT).some((f) => f.endsWith(".webp"))) throw new Error("no se escribió ninguna WebP");
}

main().catch((e) => {
  console.error(`\nFALLÓ: ${e.message}`);
  process.exit(1);
});
