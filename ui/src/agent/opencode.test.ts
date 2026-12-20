import { test } from "node:test";
import assert from "node:assert/strict";
import { isForCode, isFree, matches, openCodeEntries, pushRecent, SHOW_MAX, splitModel } from "./opencode.ts";

const CATALOG = [
  "deepseek/deepseek-v4-pro",
  "deepseek/deepseek-flash",
  "google/gemini-2.5-flash-preview-tts",
  "google/gemini-embedding-001",
  "google/lyria-3-pro-preview",
  "google/gemini-3.1-pro-preview",
  "opencode/deepseek-v4.1-flash-free",
  "openrouter/qwen/qwen3-coder",
  "openrouter/z-ai/glm-5.3:free",
  "nvidia/qwen/qwen-image",
];

test("fuera los modelos que no escriben código", () => {
  assert.deepEqual(
    CATALOG.filter(isForCode),
    ["deepseek/deepseek-v4-pro", "deepseek/deepseek-flash", "google/gemini-3.1-pro-preview", "opencode/deepseek-v4.1-flash-free", "openrouter/qwen/qwen3-coder", "openrouter/z-ai/glm-5.3:free"],
  );
});

test("gratuitos por su nombre", () => {
  assert.equal(isFree("opencode/deepseek-v4.1-flash-free"), true);
  assert.equal(isFree("openrouter/z-ai/glm-5.3:free"), true);
  assert.equal(isFree("deepseek/deepseek-flash"), false);
});

test("proveedor y nombre; el nombre puede llevar barras", () => {
  assert.deepEqual(splitModel("openrouter/qwen/qwen3-coder"), { provider: "openrouter", name: "qwen/qwen3-coder" });
});

test("búsqueda por palabras en cualquier orden", () => {
  assert.equal(matches("openrouter/qwen/qwen3-coder", "coder qwen"), true);
  assert.equal(matches("openrouter/qwen/qwen3-coder", "deepseek"), false);
});

test("recientes arriba, sin repetir, y buscando salen también los ocultos", () => {
  const { entries } = openCodeEntries(CATALOG, "", ["openrouter/qwen/qwen3-coder", "ya/no-existe"]);
  assert.equal(entries[0].value, "openrouter/qwen/qwen3-coder");
  assert.equal(entries[0].group, "Recientes");
  assert.equal(entries.filter((e) => e.value === "openrouter/qwen/qwen3-coder").length, 1);
  assert.ok(!entries.some((e) => e.value.includes("tts")));
  assert.deepEqual(
    openCodeEntries(CATALOG, "tts", []).entries.map((e) => e.value),
    ["google/gemini-2.5-flash-preview-tts"],
  );
});

test("con cientos de modelos se muestra un tope y se cuenta el resto", () => {
  const many = Array.from({ length: 500 }, (_, i) => `p/m-${i}`);
  const { entries, hidden } = openCodeEntries(many, "", []);
  assert.equal(entries.length, SHOW_MAX);
  assert.equal(hidden, 500 - SHOW_MAX);
});

test("recientes: el último primero, sin duplicados y con tope", () => {
  assert.deepEqual(pushRecent(["a", "b", "c"], "b"), ["b", "a", "c"]);
  assert.equal(pushRecent(["a", "b", "c", "d", "e", "f"], "g").length, 6);
});
