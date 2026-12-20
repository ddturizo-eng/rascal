// CLI de Claude Code simulada para las pruebas de extremo a extremo (SPEC-004).
//
// Habla el mismo stream-json que `claude -p --input-format stream-json` con
// `--permission-prompt-tool stdio`, con un guion fijo: a cada mensaje responde pidiendo
// permiso para escribir `saludo.txt` en su carpeta de trabajo. Si se aprueba, lo escribe.
// No usa red ni cuenta. `auth status` responde con una sesión iniciada.
//
// Con el mensaje `/tareas` usa las herramientas MCP que Rascal sirve por el canal de control
// (`mcp_message`), como la CLI real: lista, crea dos tareas, bloquea una y prepara un intento
// de la otra.
import { createInterface } from "node:readline";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { randomUUID } from "node:crypto";

const argv = process.argv.slice(2);
if (argv[0] === "auth" && argv[1] === "status") {
  process.stdout.write(JSON.stringify({ loggedIn: true, authMethod: "fake", subscriptionType: "pro" }) + "\n");
  process.exit(0);
}

const resume = argv.includes("--resume") ? argv[argv.indexOf("--resume") + 1] : null;
const session = resume ?? randomUUID();
const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
const ok = (id, response) => send({ type: "control_response", response: { subtype: "success", request_id: id, response } });
const FILE = join(process.cwd(), "saludo.txt");
const CONTENT = "hola desde el agente simulado\n";
let turn = 0;
let pending = null;

// MCP del anfitrión: declarado con --mcp-config (archivo) y sdkMcpServers en initialize.
const arg = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null);
const mcpConfig = arg("--mcp-config");
const allowed = arg("--allowedTools");
const systemExtra = arg("--append-system-prompt");
const waiting = new Map();
let nextMcp = 1;
let mcpTools = [];
const mcp = (method, params) =>
  new Promise((resolve, reject) => {
    const request_id = `mcp${nextMcp}`;
    const id = nextMcp++;
    waiting.set(request_id, (r) => (r.subtype === "success" ? resolve(r.response?.mcp_response) : reject(new Error(r.error))));
    send({ type: "control_request", request_id, request: { subtype: "mcp_message", server_name: "rascal", message: { jsonrpc: "2.0", id, method, params } } });
  });
async function connectMcp() {
  await mcp("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "fake-claude" } });
  send({ type: "control_request", request_id: "mcpnote", request: { subtype: "mcp_message", server_name: "rascal", message: { jsonrpc: "2.0", method: "notifications/initialized" } } });
  mcpTools = ((await mcp("tools/list", {}))?.result?.tools ?? []).map((t) => t.name);
}
let step = 0;
async function useTool(name, input) {
  const tu = `mcpcall${++step}`;
  send({ type: "assistant", message: { id: `msgmcp${step}`, content: [{ type: "tool_use", id: tu, name: `mcp__rascal__${name}`, input }] } });
  const r = await mcp("tools/call", { name, arguments: input });
  const text = (r?.result?.content ?? []).map((c) => c.text).join("\n");
  send({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: tu, content: text, is_error: !!r?.result?.isError }] } });
  if (r?.result?.isError) throw new Error(`${name}: ${text}`);
  return text;
}
async function manageTasks() {
  const before = await useTool("tasks_list", { all: true });
  const a = (await useTool("task_create", { title: "Exportar CSV", acceptance: "el test de exportación CSV pasa" })).match(/Creada (\S+):/)[1];
  const b = (await useTool("task_create", { title: "Migrar la base de datos", acceptance: "las migraciones corren sin errores" })).match(/Creada (\S+):/)[1];
  await useTool("task_set_state", { key: b, state: "blocked", note: "falta acceso a la base de staging" });
  const started = await useTool("task_start", { key: a });
  const lines = [
    `Herramientas: ${mcpTools.join(", ")}.`,
    `Antes había: ${before.split("\n")[0]}`,
    `Creé ${a} y ${b}; ${b} queda bloqueada.`,
    started,
    `Permisos: ${allowed}. Contexto: ${systemExtra?.includes("Rascal") ? "sí" : "no"}.`,
  ];
  send({ type: "assistant", message: { id: `msgmcpend${turn}`, content: [{ type: "text", text: lines.join("\n\n") }] } });
  result("Tareas gestionadas.");
}

/** `/revision`: crea una tarea, la «termina» y la pasa a revisión con la evidencia, como al
 *  cumplir su criterio. */
async function reviewTurn() {
  const k = (await useTool("task_create", { title: "Documentar la API", acceptance: "docs/api.md describe los tres endpoints" })).match(/Creada (\S+):/)[1];
  const r = await useTool("task_set_state", { key: k, state: "review", note: "docs/api.md cubre GET /tareas, POST /tareas y PATCH /tareas/:id" });
  send({ type: "assistant", message: { id: `msgrev${turn}`, content: [{ type: "text", text: `Hecho: ${r}` }] } });
  result("Revisión pedida.");
}

// `/largo`: un comando de shell muy largo (no cabe en el resumen) y después una respuesta
// que llega en muchos mensajes espaciados, para probar el comando completo y «Ir al final».
const LONG_COMMAND =
  "node scripts/build.mjs --target x86_64-pc-windows-msvc --profile release --features telemetry,updater,notifications --out-dir target/e2e-artefactos --manifest docs/rascal-tasks.md --verbose --no-cache";
async function longTurn() {
  const tu = `bash${turn}`;
  send({ type: "assistant", message: { id: `msglong${turn}`, content: [{ type: "tool_use", id: tu, name: "Bash", input: { command: LONG_COMMAND } }] } });
  send({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: tu, content: "compilado en 3,2 s", is_error: false }] } });
  for (let i = 1; i <= 40; i++) {
    await new Promise((r) => setTimeout(r, 150));
    send({ type: "assistant", message: { id: `msglong${turn}-${i}`, content: [{ type: "text", text: `Párrafo ${i} de una respuesta larga que llega poco a poco.` }] } });
  }
  send({ type: "assistant", message: { id: `msglong${turn}-fin`, content: [{ type: "text", text: "Fin del texto largo." }] } });
  result("Texto largo.");
}

/** PNG de 320×200 (cabecera naranja, cuerpo oscuro): lo que devolvería Read al leer una captura. */
function pngB64() {
  const w = 320, h = 200;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const o = y * (w * 3 + 1) + 1 + x * 3;
      const c = y < 50 ? [240, 90, 40] : [16, 16, 18];
      raw[o] = c[0], raw[o + 1] = c[1], raw[o + 2] = c[2];
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0), ihdr.writeUInt32BE(h, 4), (ihdr[8] = 8), (ihdr[9] = 2);
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]).toString("base64");
}
const PNG_B64 = pngB64();

/** Turno a la manera de Claude: lista de tareas, una captura leída, dos ediciones, un comando
 *  que tarda (con su descripción) y una pregunta final. */
async function captureTurn() {
  const todos = (s1, s2, s3) => [
    { content: "Mirar la captura", status: s1, activeForm: "Mirando la captura" },
    { content: "Ajustar los estilos", status: s2, activeForm: "Ajustando los estilos" },
    { content: "Pasar las pruebas", status: s3, activeForm: "Pasando las pruebas" },
  ];
  const tool = (id, name, input, content) => {
    send({ type: "assistant", message: { id: `m${id}${turn}`, content: [{ type: "tool_use", id: `${id}${turn}`, name, input }] } });
    if (content !== undefined) send({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: `${id}${turn}`, content, is_error: false }] } });
  };
  // Unos segundos sin nada, como mientras el modelo piensa: la UI dice «Pensando…».
  await new Promise((r) => setTimeout(r, 1500));
  tool("todo1", "TodoWrite", { todos: todos("in_progress", "pending", "pending") }, "ok");
  send({ type: "assistant", message: { id: `mt1${turn}`, content: [{ type: "text", text: "Miro la captura antes de tocar nada." }] } });
  tool("read", "Read", { file_path: join(dirname(FILE), "captura.png") }, [{ type: "image", source: { type: "base64", media_type: "image/png", data: PNG_B64 } }]);
  tool("todo2", "TodoWrite", { todos: todos("completed", "in_progress", "pending") }, "ok");
  tool("ed1", "Edit", { file_path: join(dirname(FILE), "ui", "app.css"), old_string: "a\nb", new_string: "a\nb\nc\nd" }, "ok");
  tool("ed2", "Write", { file_path: join(dirname(FILE), "ui", "nuevo.ts"), content: "uno\ndos\ntres\n" }, "ok");
  tool("todo3", "TodoWrite", { todos: todos("completed", "completed", "in_progress") }, "ok");
  // Un comando que tarda: la línea viva dice lo que hace y cuánto lleva.
  tool("cmd", "Bash", { command: "pnpm test", description: "Pasa las pruebas de la interfaz" });
  await new Promise((r) => setTimeout(r, 2500));
  send({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: `cmd${turn}`, content: "22 pruebas OK", is_error: false }] } });
  tool("todo4", "TodoWrite", { todos: todos("completed", "completed", "completed") }, "ok");
  // La respuesta final llega a trozos (--include-partial-messages) y luego entera.
  const final = "Listo: ajusté los estilos y las pruebas pasan.\n\n¿Lo pruebas primero o lo mergeo ya?";
  const ev = (event) => send({ type: "stream_event", event, session_id: session });
  ev({ type: "message_start", message: { id: `mt2${turn}` } });
  ev({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
  for (const piece of final.match(/.{1,6}/gs)) {
    ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: piece } });
    await new Promise((r) => setTimeout(r, 60));
  }
  // Como la CLI real: el mensaje completo llega antes del cierre del bloque.
  send({ type: "assistant", message: { id: `mt2${turn}`, content: [{ type: "text", text: final }] } });
  ev({ type: "content_block_stop", index: 0 });
  result("Listo.");
}

let bigContext = false;
const result = (text, isError = false) =>
  send({
    type: "result",
    subtype: isError ? "error_during_execution" : "success",
    is_error: isError,
    result: text,
    session_id: session,
    total_cost_usd: 0.0012,
    duration_ms: 42,
    usage: { input_tokens: 10, cache_read_input_tokens: bigContext ? 90000 : 1000, cache_creation_input_tokens: 0, output_tokens: 20 },
    modelUsage: { "fake-model": { contextWindow: 200000 } },
    permission_denials: [],
  });

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.type === "control_request") {
    const sub = m.request.subtype;
    if (sub === "initialize") {
      if (mcpConfig && m.request.sdkMcpServers?.includes("rascal")) setTimeout(() => connectMcp().catch((e) => process.stderr.write(String(e) + "\n")), 10);
      ok(m.request_id, {
        commands: [],
        models: [
          { value: "default", displayName: "Por defecto (simulado)", description: "Modelo simulado", resolvedModel: "claude-sim-1", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"] },
          { value: "sonnet", displayName: "Sonnet simulado", description: "Para tareas de rutina", resolvedModel: "claude-sim-sonnet", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high"] },
          { value: "claude-sim-legacy", displayName: "Simulado antiguo", description: "Sin esfuerzo", overflow: true },
        ],
      });
    }
    // Como la CLI real: acceso completo solo si se lanzó con --allow-dangerously-skip-permissions.
    else if (sub === "set_permission_mode" && (m.request.mode !== "bypassPermissions" || argv.includes("--allow-dangerously-skip-permissions"))) ok(m.request_id, {});
    else if (sub === "set_model" && ["default", "sonnet", "claude-sim-legacy"].includes(m.request.model)) ok(m.request_id, {});
    else if (sub === "apply_flag_settings" && [null, "low", "medium", "high", "xhigh", "max"].includes(m.request.settings?.effortLevel)) ok(m.request_id, {});
    else if (sub === "interrupt") {
      ok(m.request_id, {});
      pending = null;
      result("interrumpido", true);
    } else send({ type: "control_response", response: { subtype: "error", request_id: m.request_id, error: "Unsupported: " + sub } });
    return;
  }
  if (m.type === "control_response" && waiting.has(m.response.request_id)) {
    const done = waiting.get(m.response.request_id);
    waiting.delete(m.response.request_id);
    done(m.response);
    return;
  }
  if (m.type === "user") {
    turn += 1;
    send({ type: "system", subtype: "init", session_id: session, tools: ["Write", ...mcpTools.map((t) => `mcp__rascal__${t}`)], permissionMode: "default" });
    if (String(m.message?.content).trim() === "/largo") {
      void longTurn();
      return;
    }
    // `/grande`: un turno tras el que la conversación lleva 90k tokens de contexto.
    if (String(m.message?.content).trim() === "/grande") {
      bigContext = true;
      send({ type: "assistant", message: { id: `msgbig${turn}`, content: [{ type: "text", text: "Contexto cargado." }] } });
      result("Contexto cargado.");
      return;
    }
    // `/frio`: como la CLI, deja el transcript; su última llamada fue hace 2 h con 90k de contexto.
    if (String(m.message?.content).trim() === "/frio") {
      const dir = join(process.env.RASCAL_CLAUDE_PROJECTS, "e2e");
      mkdirSync(dir, { recursive: true });
      const usage = { input_tokens: 2, cache_creation_input_tokens: 1000, cache_read_input_tokens: 89000, output_tokens: 20 };
      const line = { type: "assistant", timestamp: new Date(Date.now() - 2 * 3600_000).toISOString(), message: { id: `msgfrio${turn}`, usage } };
      writeFileSync(join(dir, `${session}.jsonl`), JSON.stringify(line) + "\n");
      send({ type: "assistant", message: { id: `msgfrio${turn}`, content: [{ type: "text", text: "Conversación guardada." }] } });
      result("Conversación guardada.");
      return;
    }
    if (String(m.message?.content).trim() === "/revision") {
      reviewTurn().catch((e) => {
        send({ type: "assistant", message: { id: `msgreverr${turn}`, content: [{ type: "text", text: "Falló: " + e.message }] } });
        result(e.message, true);
      });
      return;
    }
    if (String(m.message?.content).trim() === "/captura") {
      void captureTurn();
      return;
    }
    if (String(m.message?.content).trim() === "/tareas") {
      manageTasks().catch((e) => {
        send({ type: "assistant", message: { id: `msgmcperr${turn}`, content: [{ type: "text", text: "Falló: " + e.message }] } });
        result(e.message, true);
      });
      return;
    }
    send({
      type: "rate_limit_event",
      rate_limit_info: { status: "allowed", unifiedWindows: { five_hour: { utilization: 0.1, resetsAt: 0 }, seven_day: { utilization: 0.05, resetsAt: 0 } } },
    });
    const tu = `tu${turn}`;
    const input = { file_path: FILE, content: CONTENT };
    send({ type: "assistant", message: { id: `msg${turn}a`, content: [{ type: "text", text: "Voy a crear saludo.txt." }, { type: "tool_use", id: tu, name: "Write", input }] } });
    pending = { id: `perm${turn}`, tu };
    send({ type: "control_request", request_id: pending.id, request: { subtype: "can_use_tool", tool_name: "Write", input, tool_use_id: tu } });
    return;
  }
  if (m.type === "control_response" && pending && m.response.request_id === pending.id) {
    const { tu } = pending;
    pending = null;
    const r = m.response.response ?? {};
    if (r.behavior === "allow") {
      const input = r.updatedInput ?? {};
      writeFileSync(input.file_path ?? FILE, input.content ?? CONTENT);
      send({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: tu, content: "File created", is_error: false }] } });
      send({ type: "assistant", message: { id: `msg${turn}b`, content: [{ type: "text", text: "Listo: creé saludo.txt.\n\n**Qué cambió:**\n- `saludo.txt` con un saludo\n- sin tocar nada más" }] } });
      result("Listo: creé saludo.txt.");
    } else {
      send({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: tu, content: r.message ?? "denegado", is_error: true }] } });
      if (r.interrupt) result("interrumpido", true);
      else result("No lo creé: se denegó el permiso.");
    }
  }
});
rl.on("close", () => process.exit(0));
