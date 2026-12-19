// pnpm test:ui — Node ejecuta el TypeScript sin compilar.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CATALOG_TTL_MS, effortAllowed, modelEntries, parseCachedCatalog, validateSelection, type ModelChoice } from "./models.ts";

const catalog: ModelChoice[] = [
  { value: "default", label: "Default (recommended)", description: "", resolved: "claude-opus-5-5", effortLevels: ["low", "medium", "high", "xhigh", "max"] },
  { value: "opus", label: "Opus 5.5", description: "", resolved: "claude-opus-5-5", effortLevels: ["low", "medium", "high", "xhigh", "max"] },
  { value: "claude-opus-4-6", label: "Opus 4.6", description: "", overflow: true, effortLevels: ["low", "medium", "high", "max"] },
  { value: "claude-haiku-4-5-20251001", label: "Haiku 4.5", description: "", overflow: true, effortLevels: [] },
];

test("catálogo vacío o con error: alias de reserva sin verificar y sin bloquear el envío", () => {
  for (const empty of [undefined, []]) {
    const { source, entries } = modelEntries(undefined, empty, "default");
    assert.equal(source, "fallback");
    assert.ok(entries.some((e) => e.value === "opus"));
    assert.ok(entries.every((e) => !e.verified));
    assert.equal(validateSelection(entries, source, "opus", "high"), null);
  }
});

test("la sesión manda sobre el catálogo; alias y versiones fijas se distinguen", () => {
  const { source, entries } = modelEntries([catalog[1]], catalog, "opus");
  assert.equal(source, "session");
  assert.equal(entries.length, 1);
  const all = modelEntries(undefined, catalog, "default").entries;
  assert.equal(all.find((e) => e.value === "opus")?.kind, "alias");
  assert.equal(all.find((e) => e.value === "claude-opus-4-6")?.kind, "pinned");
});

test("modelo no ofrecido por la cuenta: aparece marcado y bloquea el envío", () => {
  const { source, entries } = modelEntries(undefined, catalog, "claude-opus-3");
  const m = entries.find((e) => e.value === "claude-opus-3");
  assert.equal(m?.unavailable, true);
  assert.match(validateSelection(entries, source, "claude-opus-3", "default") ?? "", /no ofrece/);
});

test("cambiar de modelo invalida un esfuerzo que no admite", () => {
  const opus46 = catalog[2];
  const haiku45 = catalog[3];
  assert.equal(effortAllowed(opus46, "xhigh"), false);
  assert.equal(effortAllowed(opus46, "max"), true);
  assert.equal(effortAllowed(haiku45, "low"), false);
  assert.equal(effortAllowed(haiku45, "default"), true);
  const { source, entries } = modelEntries(undefined, catalog, "claude-haiku-4-5-20251001");
  assert.match(validateSelection(entries, source, "claude-haiku-4-5-20251001", "high") ?? "", /no admite/);
  // Sin datos de esfuerzo (lista antigua) se suponen todos los niveles.
  assert.equal(effortAllowed({ value: "x", label: "", description: "" }, "max"), true);
});

test("persistencia del catálogo: caduca, y lo ilegible o vacío se ignora", () => {
  const now = 10 * CATALOG_TTL_MS;
  const ok = JSON.stringify({ v: 1, models: catalog, version: "2.1.353", at: now - 1000 });
  assert.equal(parseCachedCatalog(ok, now)?.models.length, 4);
  assert.equal(parseCachedCatalog(JSON.stringify({ v: 1, models: catalog, version: null, at: now - CATALOG_TTL_MS - 1 }), now), null);
  assert.equal(parseCachedCatalog(JSON.stringify({ v: 1, models: [], version: null, at: now }), now), null);
  assert.equal(parseCachedCatalog("{roto", now), null);
  assert.equal(parseCachedCatalog(JSON.stringify([{ value: "default", label: "Por defecto (simulado)" }]), now), null);
});
