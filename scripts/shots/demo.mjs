// Repositorio de demostración para las capturas: «Recetario», una web pequeña sin dependencias
// con pruebas de `node --test`. Lo bastante real para que un agente lo lea, lo cambie y el check
// diga algo; lo bastante pequeño para que cada turno sea corto.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const FILES = {
  "package.json": `{
  "name": "recetario",
  "private": true,
  "type": "module",
  "scripts": { "start": "node server.mjs", "test": "node --test" }
}
`,
  "README.md": `# Recetario

Recetas caseras con búsqueda. Sin dependencias: \`node server.mjs\` y abre http://127.0.0.1:5180.

- \`recetas.js\`: los datos y la lógica (filtrar, ordenar).
- \`app.js\`: pinta las tarjetas y conecta la búsqueda.
- \`recetas.test.mjs\`: pruebas con \`node --test\`.
`,
  "recetas.js": `/** Recetas de ejemplo: nombre, minutos de preparación y etiquetas. */
export const RECETAS = [
  { nombre: "Arepa de huevo", minutos: 35, etiquetas: ["costeña", "frito"] },
  { nombre: "Café de olla", minutos: 15, etiquetas: ["bebida", "canela"] },
  { nombre: "Ajiaco santafereño", minutos: 90, etiquetas: ["sopa", "pollo"] },
  { nombre: "Patacones con hogao", minutos: 25, etiquetas: ["frito", "plátano"] },
  { nombre: "Ceviche de camarón", minutos: 30, etiquetas: ["mar", "frío"] },
  { nombre: "Arroz con coco", minutos: 45, etiquetas: ["costeña", "acompañante"] },
  { nombre: "Limonada de panela", minutos: 10, etiquetas: ["bebida", "frío"] },
  { nombre: "Bollo de mazorca", minutos: 60, etiquetas: ["maíz", "costeña"] },
];

/** Recetas cuyo nombre contiene el texto, sin distinguir mayúsculas. */
export function filtrar(recetas, texto) {
  const q = texto.trim().toLowerCase();
  if (!q) return recetas;
  return recetas.filter((r) => r.nombre.toLowerCase().includes(q));
}
`,
  "recetas.test.mjs": `import { test } from "node:test";
import assert from "node:assert/strict";
import { RECETAS, filtrar } from "./recetas.js";

test("sin texto devuelve todas", () => {
  assert.equal(filtrar(RECETAS, "").length, RECETAS.length);
});

test("busca por parte del nombre", () => {
  assert.deepEqual(filtrar(RECETAS, "arepa").map((r) => r.nombre), ["Arepa de huevo"]);
});

test("no distingue mayúsculas", () => {
  assert.equal(filtrar(RECETAS, "CEVICHE").length, 1);
});
`,
  "index.html": `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Recetario</title>
  <link rel="stylesheet" href="estilo.css">
</head>
<body>
  <header>
    <h1>Recetario</h1>
    <p>Recetas caseras, del fogón a la mesa.</p>
    <input id="buscar" type="search" placeholder="Buscar receta…" aria-label="Buscar receta">
  </header>
  <main id="lista" aria-live="polite"></main>
  <script type="module" src="app.js"></script>
</body>
</html>
`,
  "estilo.css": `:root { color-scheme: light; --tinta: #2b1d14; --papel: #fbf6ee; --acento: #c2502b; }
* { box-sizing: border-box; }
body { margin: 0; font: 16px/1.5 system-ui, sans-serif; color: var(--tinta); background: var(--papel); }
header { padding: 40px 24px 24px; background: #f3e3cc; }
h1 { margin: 0; font-size: 2rem; }
header p { margin: 4px 0 16px; color: #6b5242; }
input { width: 100%; max-width: 420px; padding: 10px 14px; border: 1px solid #d9c3a5; border-radius: 10px; font: inherit; background: #fff; }
main { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 16px; padding: 24px; }
.receta { padding: 16px; border-radius: 12px; background: #fff; box-shadow: 0 1px 3px rgb(0 0 0 / .08); }
.receta h2 { margin: 0 0 4px; font-size: 1.1rem; }
.receta .min { color: var(--acento); font-weight: 600; }
.etiqueta { display: inline-block; margin: 8px 6px 0 0; padding: 2px 8px; border-radius: 999px; background: #f3e3cc; font-size: .8rem; }
`,
  "app.js": `import { RECETAS, filtrar } from "./recetas.js";

const lista = document.getElementById("lista");
const buscar = document.getElementById("buscar");

function pintar(recetas) {
  lista.innerHTML = recetas
    .map((r) => \`<article class="receta"><h2>\${r.nombre}</h2><span class="min">\${r.minutos} min</span><div>\${r.etiquetas.map((e) => \`<span class="etiqueta">\${e}</span>\`).join("")}</div></article>\`)
    .join("");
}

buscar.addEventListener("input", () => pintar(filtrar(RECETAS, buscar.value)));
pintar(RECETAS);
`,
  "server.mjs": `// Servidor estático mínimo para ver el Recetario: node server.mjs
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";

const TIPOS = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const port = Number(process.env.PORT ?? 5180);
createServer(async (req, res) => {
  const ruta = req.url === "/" ? "index.html" : req.url.slice(1).split("?")[0];
  try {
    const cuerpo = await readFile(join(import.meta.dirname, ruta));
    res.writeHead(200, { "content-type": \`\${TIPOS[extname(ruta)] ?? "text/plain"}; charset=utf-8\` }).end(cuerpo);
  } catch {
    res.writeHead(404).end("no encontrado");
  }
}).listen(port, "127.0.0.1", () => console.log(\`Recetario en http://127.0.0.1:\${port}\`));
`,
};

/** Escribe el Recetario en `dir` (vacía o nueva). */
export function writeDemo(dir) {
  mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(FILES)) writeFileSync(join(dir, name), body);
}
