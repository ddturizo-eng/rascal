// CLI de Claude Code simulada para las pruebas de extremo a extremo (SPEC-004).
//
// Habla el mismo stream-json que `claude -p --input-format stream-json` con
// `--permission-prompt-tool stdio`, con un guion fijo: a cada mensaje responde pidiendo
// permiso para escribir `saludo.txt` en su carpeta de trabajo. Si se aprueba, lo escribe.
// No usa red ni cuenta. `auth status` responde con una sesión iniciada.
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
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

const result = (text, isError = false) =>
  send({
    type: "result",
    subtype: isError ? "error_during_execution" : "success",
    is_error: isError,
    result: text,
    session_id: session,
    total_cost_usd: 0.0012,
    duration_ms: 42,
    usage: { input_tokens: 10, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0, output_tokens: 20 },
    modelUsage: { "fake-model": { contextWindow: 200000 } },
    permission_denials: [],
  });

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.type === "control_request") {
    const sub = m.request.subtype;
    if (sub === "initialize") ok(m.request_id, { commands: [] });
    else if (sub === "interrupt") {
      ok(m.request_id, {});
      pending = null;
      result("interrumpido", true);
    } else send({ type: "control_response", response: { subtype: "error", request_id: m.request_id, error: "Unsupported: " + sub } });
    return;
  }
  if (m.type === "user") {
    turn += 1;
    send({ type: "system", subtype: "init", session_id: session, tools: ["Write"], permissionMode: "default" });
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
