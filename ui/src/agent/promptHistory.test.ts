import { test } from "node:test";
import assert from "node:assert/strict";
import { NAV_START, arrowNavigates, pushHistory, stepHistory } from "./promptHistory.ts";

test("guarda la más reciente primero, sin repetir ni vacíos y con tope", () => {
  let h: string[] = [];
  h = pushHistory(h, "uno");
  h = pushHistory(h, "dos ");
  h = pushHistory(h, "   ");
  h = pushHistory(h, "uno");
  assert.deepEqual(h, ["uno", "dos"]);
  assert.equal(pushHistory(["a", "b", "c"], "d", 3).join(), "d,a,b");
});

test("↑ recorre hacia atrás, ↓ vuelve y recupera el borrador", () => {
  const h = ["tercero", "segundo", "primero"];
  let nav = NAV_START;
  let r = stepHistory(h, nav, "a medias", "up")!;
  assert.equal(r.text, "tercero");
  nav = r.nav;
  r = stepHistory(h, nav, r.text, "up")!;
  assert.equal(r.text, "segundo");
  nav = r.nav;
  r = stepHistory(h, nav, r.text, "up")!;
  nav = r.nav;
  assert.equal(r.text, "primero");
  assert.equal(stepHistory(h, nav, r.text, "up"), null);
  r = stepHistory(h, nav, r.text, "down")!;
  r = stepHistory(h, r.nav, r.text, "down")!;
  r = stepHistory(h, r.nav, r.text, "down")!;
  assert.equal(r.text, "a medias");
  assert.equal(stepHistory(h, r.nav, r.text, "down"), null);
  assert.equal(stepHistory([], NAV_START, "", "up"), null);
});

test("las flechas navegan solo desde la primera o la última línea", () => {
  const v = "línea 1\nlínea 2";
  assert.ok(arrowNavigates(v, 3, 3, "up"));
  assert.ok(!arrowNavigates(v, 10, 10, "up"));
  assert.ok(arrowNavigates(v, 10, 10, "down"));
  assert.ok(!arrowNavigates(v, 3, 3, "down"));
  assert.ok(!arrowNavigates(v, 0, 4, "up"));
  assert.ok(arrowNavigates("", 0, 0, "up"));
});
