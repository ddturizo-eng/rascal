import assert from "node:assert/strict";
import { test } from "node:test";
import { oklch, palette } from "./palette.ts";

const fill = (colors: [number, number, number, number][], counts: number[]) =>
  colors.flatMap((c, i) => Array.from({ length: counts[i] }, () => c)).flat();

test("palette ordena por presencia y junta tonos casi iguales", () => {
  const px = fill(
    [
      [16, 16, 18, 255],
      [17, 17, 19, 255],
      [240, 90, 40, 255],
      [250, 250, 250, 255],
      [0, 0, 255, 0],
    ],
    [500, 300, 200, 100, 900],
  );
  const p = palette(px);
  assert.equal(p.length, 3);
  assert.match(p[0], /^#1[01]1[01]1[23]$/);
  assert.equal(p[1], "#f05a28");
  assert.equal(p[2], "#fafafa");
});

test("palette sin píxeles opacos devuelve vacía", () => {
  assert.deepEqual(palette([0, 0, 0, 0]), []);
});

test("oklch de colores de referencia", () => {
  assert.equal(oklch("#ffffff"), "oklch(100.0% 0.000 0.0)");
  assert.equal(oklch("#000000"), "oklch(0.0% 0.000 0.0)");
  // Rojo sRGB puro: L 62,8 %, C 0,258, H 29,2.
  assert.equal(oklch("#ff0000"), "oklch(62.8% 0.258 29.2)");
});
