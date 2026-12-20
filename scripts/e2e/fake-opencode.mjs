// OpenCode simulado para la e2e: `models` lista modelos y `acp` habla el Agent Client Protocol
// por stdio como OpenCode 2.0.1 (initialize, session/new|resume, set_config_option, prompt con
// una edición, un comando que pide permiso y la respuesta, cancel). No gasta tokens.
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const sub = process.argv[2];
if (sub === "models") {
  for (const m of ["deepseek/deepseek-v4-pro", "deepseek/deepseek-flash", "google/gemini-embedding-001", "opencode/deepseek-v4.1-flash-free", "openrouter/qwen/qwen3-coder", "openrouter/z-ai/glm-5.3:free"]) console.log(m);
  process.exit(0);
}
if (sub !== "acp") {
  console.error("subcomando no simulado: " + sub);
  process.exit(2);
}

const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
const update = (sessionId, u) => send({ method: "session/update", params: { sessionId, update: u } });
let session = null;
let model = "opencode-go/por-defecto";
let nextId = 1000;
const waiting = new Map();
let cancelled = false;

const ask = (method, params) =>
  new Promise((resolve) => {
    const id = nextId++;
    waiting.set(id, resolve);
    send({ id, method, params });
  });

async function prompt(id, text) {
  cancelled = false;
  const cwd = process.cwd();
  const msg = `msg_${randomUUID()}`;
  // Como el real con la configuración de Rascal (todo «ask»): la edición pide permiso (Rascal la
  // responde solo en «Editar sin preguntar») y el comando también.
  const opts = [{ optionId: "once", kind: "allow_once", name: "Allow once" }, { optionId: "always", kind: "allow_always", name: "Always allow" }, { optionId: "reject", kind: "reject_once", name: "Reject" }];
  update(session, { sessionUpdate: "tool_call", toolCallId: "call-w", title: "write", kind: "edit", status: "pending", locations: [], rawInput: {} });
  const w = await ask("session/request_permission", {
    sessionId: session,
    toolCall: { toolCallId: "call-w", title: join(cwd, "opencode.txt"), kind: "edit", status: "pending", rawInput: { path: join(cwd, "opencode.txt"), content: "hola desde OpenCode\n" } },
    options: opts,
  });
  if (w.result?.outcome?.optionId !== "once") {
    update(session, { sessionUpdate: "tool_call_update", toolCallId: "call-w", status: "failed", kind: "edit", title: "write" });
    return send({ id, result: { stopReason: cancelled ? "cancelled" : "end_turn" } });
  }
  writeFileSync(join(cwd, "opencode.txt"), "hola desde OpenCode\n");
  update(session, { sessionUpdate: "tool_call_update", toolCallId: "call-w", status: "completed", kind: "edit", title: "write", rawInput: { path: join(cwd, "opencode.txt"), content: "hola desde OpenCode\n" }, content: [{ type: "content", content: { type: "text", text: "Created file successfully" } }] });
  update(session, { sessionUpdate: "tool_call", toolCallId: "call-x", title: "shell", kind: "execute", status: "pending", locations: [{ path: cwd }], rawInput: { cwd } });
  const r = await ask("session/request_permission", {
    sessionId: session,
    toolCall: { toolCallId: "call-x", title: "git status --short", kind: "execute", status: "pending", rawInput: { command: "git status --short", cwd } },
    options: [{ optionId: "once", kind: "allow_once", name: "Allow once" }, { optionId: "always", kind: "allow_always", name: "Always allow" }, { optionId: "reject", kind: "reject_once", name: "Reject" }],
  });
  const allowed = r.result?.outcome?.optionId === "once";
  update(session, allowed
    ? { sessionUpdate: "tool_call_update", toolCallId: "call-x", status: "completed", kind: "execute", title: "git status --short", rawInput: { command: "git status --short", cwd }, content: [{ type: "content", content: { type: "text", text: "?? opencode.txt\n" } }], rawOutput: { metadata: { exit: 0 } } }
    : { sessionUpdate: "tool_call_update", toolCallId: "call-x", status: "failed", kind: "execute", title: "git status --short" });
  if (cancelled) return send({ id, result: { stopReason: "cancelled" } });
  const reply = `Hecho con ${model}: creé opencode.txt${allowed ? " y git status lo muestra" : ""}. Pediste: ${text.slice(0, 40)}`;
  for (const piece of reply.match(/.{1,12}/gs)) update(session, { sessionUpdate: "agent_message_chunk", messageId: msg, content: { type: "text", text: piece } });
  update(session, { sessionUpdate: "usage_update", used: 15500, size: 200000, cost: { amount: 0, currency: "USD" } });
  send({ id, result: { stopReason: "end_turn", usage: { inputTokens: 120, outputTokens: 30, totalTokens: 15500, cachedReadTokens: 15360 } } });
}

const config = () => [{ id: "model", name: "Model", category: "model", type: "select", currentValue: model, options: [{ value: model, name: model }] }];

createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === undefined && waiting.has(m.id)) {
    waiting.get(m.id)(m);
    waiting.delete(m.id);
    return;
  }
  const p = m.params ?? {};
  switch (m.method) {
    case "initialize":
      return send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } }, agentInfo: { name: "OpenCode simulado", version: "0.0.0" } } });
    case "session/new":
      session = `ses_${randomUUID().slice(0, 8)}`;
      return send({ id: m.id, result: { sessionId: session, configOptions: config() } });
    case "session/resume":
      session = p.sessionId;
      return send({ id: m.id, result: { configOptions: config() } });
    case "session/set_config_option":
      if (p.configId === "model") {
        if (!p.value.includes("/")) return send({ id: m.id, error: { code: -32602, message: "modelo desconocido" } });
        model = p.value;
      }
      return send({ id: m.id, result: { configOptions: config() } });
    case "session/prompt":
      return void prompt(m.id, p.prompt?.map((b) => b.text).join("") ?? "");
    case "session/cancel":
      cancelled = true;
      return;
    default:
      if (m.id !== undefined) send({ id: m.id, error: { code: -32601, message: "no simulado: " + m.method } });
  }
});
