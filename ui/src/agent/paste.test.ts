// pnpm test:ui — Node ejecuta el TypeScript sin compilar.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PASTE_MAX_CHARS, PASTE_MAX_LINES, isLongPaste, lineCount, normalizePaste, pastedBlock, previewLines } from "./paste.ts";

const lines = (n: number) => Array.from({ length: n }, (_, i) => `línea ${i + 1}`).join("\n");

test("un pegado corto se queda en el texto; uno largo se adjunta", () => {
  assert.equal(isLongPaste(lines(PASTE_MAX_LINES)), false);
  assert.equal(isLongPaste(lines(PASTE_MAX_LINES + 1)), true);
  assert.equal(isLongPaste("x".repeat(PASTE_MAX_CHARS)), false);
  assert.equal(isLongPaste("x".repeat(PASTE_MAX_CHARS + 1)), true);
  // Saltos de Windows y líneas vacías al final no cuentan de más.
  assert.equal(isLongPaste(lines(PASTE_MAX_LINES).replace(/\n/g, "\r\n") + "\r\n\r\n"), false);
});

test("normaliza saltos y cuenta líneas", () => {
  assert.equal(normalizePaste("a\r\nb\rc\n\n"), "a\nb\nc");
  assert.equal(lineCount(""), 0);
  assert.equal(lineCount("a\nb"), 2);
});

test("el bloque conserva el texto y su valla no choca con comillas del propio texto", () => {
  assert.equal(pastedBlock("hola"), "Texto pegado (1 línea):\n```\nhola\n```");
  const md = "antes\n```js\nconst a = 1;\n```\ndespués";
  const block = pastedBlock(md);
  assert.ok(block.startsWith("Texto pegado (5 líneas):\n````\n"));
  assert.ok(block.endsWith("\n````"));
  assert.ok(block.includes(md));
});

test("vista previa con las primeras líneas y cuántas faltan", () => {
  assert.deepEqual(previewLines(lines(3), 12), { head: lines(3), rest: 0 });
  const p = previewLines(lines(40), 12);
  assert.equal(p.head, lines(12));
  assert.equal(p.rest, 28);
});
