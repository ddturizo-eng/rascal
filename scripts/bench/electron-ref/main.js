// Referencia Electron del spike 7: la misma interfaz compilada (`dist/`) en una ventana del
// mismo tamaño que la de Rascal, sin núcleo nativo. Las llamadas a Tauri no existen aquí, así
// que la UI dibuja sus paneles vacíos y las terminales sin shell: es una cota baja de lo que
// costaría Rascal en Electron.
const { app, BrowserWindow } = require("electron");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const DIST = path.resolve(__dirname, "..", "..", "..", "dist");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };

app.whenReady().then(() => {
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url, "http://x").pathname);
    let file = path.join(DIST, rel === "/" ? "index.html" : rel);
    if (!file.startsWith(DIST) || !fs.existsSync(file)) file = path.join(DIST, "index.html");
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  server.listen(0, "127.0.0.1", () => {
    const win = new BrowserWindow({ width: 1440, height: 900, backgroundColor: "#111114" });
    win.loadURL(`http://127.0.0.1:${server.address().port}/`);
    // REF_SHOT=<archivo.png>: captura a los 10 s, para comprobar que la UI se dibujó.
    if (process.env.REF_SHOT) setTimeout(() => win.webContents.capturePage().then((img) => fs.writeFileSync(process.env.REF_SHOT, img.toPNG())), 10_000);
  });
});
app.on("window-all-closed", () => app.quit());
