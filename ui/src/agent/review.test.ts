import { test } from "node:test";
import assert from "node:assert/strict";
import { changeRequest, diffStats, type ReviewComment } from "./review.ts";

const DIFF = [
  "diff --git a/src/a.rs b/src/a.rs",
  "index 1..2 100644",
  "--- a/src/a.rs",
  "+++ b/src/a.rs",
  "@@ -1,3 +1,4 @@",
  " fn a() {}",
  "-let x = 1;",
  "+let x = 2;",
  "+let y = 3;",
  "--- no es cabecera dentro del hunk",
  "diff --git a/nuevo.txt b/nuevo.txt",
  "new file mode 100644",
  "--- /dev/null",
  "+++ b/nuevo.txt",
  "@@ -0,0 +1,2 @@",
  "+hola",
  "+adiós",
  "diff --git a/viejo.md b/viejo.md",
  "deleted file mode 100644",
  "--- a/viejo.md",
  "+++ /dev/null",
  "@@ -1 +0,0 @@",
  "-chao",
  'diff --git "a/con espacio \\303\\261.txt" "b/con espacio \\303\\261.txt"',
  '--- "a/con espacio.txt"',
  '+++ "b/con espacio.txt"',
  "@@ -1 +1 @@\r",
  "-a\r",
  "+b\r",
].join("\n");

test("diffStats cuenta por archivo: modificado, nuevo, borrado y con comillas", () => {
  const s = diffStats(DIFF);
  assert.deepEqual(s["src/a.rs"], { add: 2, del: 2 });
  assert.deepEqual(s["nuevo.txt"], { add: 2, del: 0 });
  assert.deepEqual(s["viejo.md"], { add: 0, del: 1 });
  assert.deepEqual(s["con espacio.txt"], { add: 1, del: 1 });
});

test("diffStats cuenta los archivos sin seguimiento por su bloque", () => {
  const diff = `${DIFF}\n\n+++ notas.txt (archivo nuevo)\nuno\n\ndos\n\n\n+++ img.png (archivo nuevo)\n[binario · SHA-256 abc]\n\n+++ vacío.txt (archivo nuevo)\n`;
  const s = diffStats(diff, ["notas.txt", "img.png", "vacío.txt", "no-está.txt"]);
  assert.deepEqual(s["notas.txt"], { add: 3, del: 0 }); // «uno», «» y «dos»
  assert.equal(s["img.png"], undefined);
  assert.deepEqual(s["vacío.txt"], { add: 0, del: 0 });
  assert.deepEqual(s["src/a.rs"], { add: 2, del: 2 });
});

test("diffStats sin diff no inventa archivos", () => {
  assert.deepEqual(diffStats(""), {});
  assert.deepEqual(diffStats("Binary files a/x.png and b/x.png differ"), {});
});

test("changeRequest ordena, cita la línea y añade el comentario general", () => {
  const comments: ReviewComment[] = [
    { id: "2", path: "src/b.rs", line: 40, code: "  let `x` = 1;", text: "Usa una constante" },
    { id: "1", path: "src/a.rs", line: null, code: "", text: "Falta\nuna prueba" },
    { id: "3", path: "src/a.rs", line: 7, code: "fn a() {}", text: "  " },
  ];
  const text = changeRequest(comments, "Sin tocar la API pública.");
  assert.equal(
    text,
    [
      "Revisé los cambios del intento y pido estos ajustes:",
      "1. `src/a.rs (archivo)`: Falta una prueba\n2. `src/b.rs:40`: Usa una constante\n   Línea: `let 'x' = 1;`",
      "Además: Sin tocar la API pública.",
      "Cuando termines, resume qué cambiaste en cada punto.",
    ].join("\n\n"),
  );
});

test("changeRequest con solo el comentario general", () => {
  assert.equal(
    changeRequest([], "Renombra el módulo."),
    "Revisé los cambios del intento y pido estos ajustes:\n\nRenombra el módulo.\n\nCuando termines, resume qué cambiaste en cada punto.",
  );
});
