import assert from "node:assert/strict";
import { test } from "node:test";
import { describeRunning, describeTools, lineStats, quickReplies, turnChanges } from "./turns.ts";
import type { Item } from "./store.ts";

const it = (p: Partial<Item>): Item => ({ id: Math.random().toString(36), kind: "tool", status: "completed", text: "", ...p });

test("describeTools resume la racha en lenguaje normal", () => {
  const items = [
    it({ tool: "Read", path: "C:/r/ui/a.ts" }),
    it({ tool: "Read", path: "C:/r/ui/b.ts" }),
    it({ kind: "fileChange", tool: "Write", path: "scripts/winshot.ps1", text: "scripts/winshot.ps1" }),
    it({ kind: "fileChange", tool: "Edit", path: "scripts/e2e/flow.mjs", text: "scripts/e2e/flow.mjs" }),
    it({ kind: "command", tool: "Bash", command: "pnpm e2e" }),
    it({ tool: "TodoWrite" }),
  ];
  assert.equal(describeTools(items), "Leyó 2 archivos, creó winshot.ps1, editó flow.mjs, ejecutó un comando");
  assert.equal(describeTools([it({ tool: "Read", path: "x/revision.png" })]), "Leyó revision.png");
  assert.equal(
    describeTools([it({ kind: "command", command: "a", exitCode: 1 }), it({ kind: "command", command: "b" }), it({ tool: "mcp__figma__get_screenshot" })]),
    "Ejecutó 2 comandos, usó figma, 1 con error",
  );
  assert.equal(describeTools([it({ tool: "TodoWrite" })]), "Actualizó su lista de tareas");
});

test("describeRunning prefiere la descripción de la herramienta", () => {
  assert.equal(describeRunning(it({ kind: "command", tool: "Bash", command: "grep -n x", title: "Busca dónde se guardan" })), "Busca dónde se guardan");
  assert.equal(describeRunning(it({ tool: "Read", path: "a/b/c.tsx" })), "Leyendo c.tsx");
  assert.equal(describeRunning(it({ kind: "command", command: "pnpm test\nmás" })), "Ejecutando pnpm test");
});

test("turnChanges junta por archivo y lineStats suma", () => {
  const items = [
    it({ kind: "fileChange", tool: "Edit", path: "a.ts", added: 3, removed: 1 }),
    it({ kind: "fileChange", tool: "Edit", path: "a.ts", added: 2, removed: 2 }),
    it({ kind: "fileChange", tool: "Write", path: "b.ts", added: 10, removed: 0 }),
    it({ kind: "fileChange", tool: "Edit", path: "c.ts", added: 9, removed: 9, status: "failed" }),
    it({ tool: "Read", path: "d.ts" }),
  ];
  assert.deepEqual(turnChanges(items), [
    { path: "a.ts", added: 5, removed: 3 },
    { path: "b.ts", added: 10, removed: 0 },
  ]);
  assert.deepEqual(lineStats(items.slice(0, 3)), { added: 15, removed: 3 });
});

test("quickReplies sale de la pregunta final", () => {
  assert.deepEqual(quickReplies("Hecho.\n\n¿Lo pruebas con Google en tu Rascal antes de que haga merge del PR #5?"), ["Sí", "No"]);
  assert.deepEqual(quickReplies("Listo.\n\n¿Prefieres **oscuro** o claro?"), ["Prefieres oscuro", "Claro"]);
  assert.deepEqual(quickReplies("¿Uso pnpm, npm o yarn?"), ["Uso pnpm", "Npm", "Yarn"]);
  assert.deepEqual(quickReplies("Terminé los cambios."), []);
  assert.deepEqual(quickReplies("¿Seguro? Lo dejé así."), []);
});
