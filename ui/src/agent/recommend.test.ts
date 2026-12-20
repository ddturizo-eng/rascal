import { test } from "node:test";
import assert from "node:assert/strict";
import { classify, recommend } from "./recommend.ts";

const AVAILABLE = {
  claude: ["default", "opus", "sonnet", "haiku"],
  opencode: [
    "deepseek/deepseek-v4-pro",
    "deepseek/deepseek-flash",
    "opencode-go/deepseek-v4-pro",
    "opencode-go/kimi-k3.1-pro",
    "openrouter/moonshotai/kimi-k3.1-pro",
    "nvidia/moonshotai/kimi-k3.1-pro",
    "opencode/deepseek-v4.1-flash-free",
    "openai/gpt-6.3-astra",
  ],
};

test("clasifica por palabras, sin tildes", () => {
  assert.equal(classify("Diseña la arquitectura del módulo de pagos")?.kind, "plan");
  assert.equal(classify("El botón del modal no se ve bien en móvil, ajusta el CSS")?.kind, "ui");
  assert.equal(classify("Arregla el error al guardar: lanza una excepción")?.kind, "bug");
  assert.equal(classify("Configura GitHub Actions para correr cargo test")?.kind, "terminal");
  assert.equal(classify("Escribe pruebas unitarias para el agregado Order")?.kind, "tests");
  assert.equal(classify("Renombra la función y actualiza los comentarios")?.kind, "mechanical");
  assert.equal(classify("hola, ¿qué tal?"), null);
});

test("recomienda solo lo disponible, con el proveedor preferido", () => {
  const r = recommend("Arregla el bug del login: no funciona", AVAILABLE)!;
  assert.equal(r.kind, "bug");
  assert.deepEqual(
    r.picks.map((p) => [p.agent, p.value]),
    [
      ["opencode", "opencode-go/kimi-k3.1-pro"],
      ["claude", "sonnet"],
    ],
  );
  assert.ok(r.sources.length > 0 && r.picks[0].why.length > 20);
});

test("el gratuito primero en cambios mecánicos", () => {
  const r = recommend("Renombra la variable y formatea el archivo", AVAILABLE)!;
  assert.equal(r.picks[0].value, "opencode/deepseek-v4.1-flash-free");
  assert.equal(r.picks[1].value, "deepseek/deepseek-flash");
});

test("en un intento abierto, solo los modelos de su agente", () => {
  const r = recommend("Escribe tests para el carrito de compras", AVAILABLE, ["claude"]);
  assert.equal(r, null);
  const ui = recommend("Rediseña la pantalla de inicio con Tailwind", AVAILABLE, ["claude"])!;
  assert.deepEqual(ui.picks.map((p) => p.value), ["opus", "sonnet"]);
});

test("sin texto suficiente o sin candidatos disponibles, nada", () => {
  assert.equal(recommend("css", AVAILABLE), null);
  assert.equal(recommend("Arregla el bug del login", { claude: [], opencode: [] }), null);
});

test("un seguimiento sin tipo no recomienda: el panel recurre al texto de la tarea", () => {
  assert.equal(recommend("sigue con lo de antes, por favor", AVAILABLE), null);
  const fromTask = recommend("sigue con lo de antes, por favor", AVAILABLE) ?? recommend("Arreglar la exportación CSV\nno lanza error y el archivo sale completo", AVAILABLE);
  assert.equal(fromTask?.kind, "bug");
});
