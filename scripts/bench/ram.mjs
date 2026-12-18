// Spike 7: RAM en reposo de un árbol de procesos en Windows.
//
//   node scripts/bench/ram.mjs <etiqueta> <ejecutable> [args…]
//
// Lanza el ejecutable, espera a que se asiente (RAM_SETTLE_S, 25 s por defecto), toma
// RAM_SAMPLES muestras (5, cada 2 s) de todo su árbol de procesos y lo termina. Por proceso
// lee, de Win32_PerfFormattedData_PerfProc_Process:
//   - working set privado: memoria física que solo usa ese proceso (la métrica principal;
//     es la "Memoria" del Administrador de tareas);
//   - working set total: incluye páginas compartidas, que se cuentan una vez por proceso;
//   - commit privado (PrivateBytes).
// Separa las shells (pwsh, OpenConsole, conhost) del resto: son las mismas en cualquier shell
// de escritorio y no deben pesar en la comparación con Electron. Imprime una tabla y una línea
// JSON con las medianas.
import { spawn, execFileSync } from "node:child_process";

const [label, exe, ...args] = process.argv.slice(2);
if (!label || !exe) {
  console.error("uso: node scripts/bench/ram.mjs <etiqueta> <ejecutable> [args…]");
  process.exit(2);
}
const SETTLE = Number(process.env.RAM_SETTLE_S ?? 25) * 1000;
const SAMPLES = Number(process.env.RAM_SAMPLES ?? 5);
const SHELLS = new Set(["pwsh.exe", "powershell.exe", "OpenConsole.exe", "conhost.exe", "cmd.exe"]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MB = (b) => b / 1024 / 1024;

function snapshot() {
  const ps = `
$procs = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name
$perf = Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Select-Object IDProcess, WorkingSetPrivate, WorkingSet, PrivateBytes
[pscustomobject]@{ procs = $procs; perf = $perf } | ConvertTo-Json -Depth 3 -Compress`;
  return JSON.parse(execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8", maxBuffer: 64 << 20 }));
}

function tree(snap, root) {
  const kids = new Map();
  for (const p of snap.procs) {
    if (!kids.has(p.ParentProcessId)) kids.set(p.ParentProcessId, []);
    kids.get(p.ParentProcessId).push(p);
  }
  const perf = new Map(snap.perf.map((p) => [p.IDProcess, p]));
  const out = [];
  const seen = new Set();
  const walk = (pid) => {
    for (const c of kids.get(pid) ?? []) {
      if (seen.has(c.ProcessId) || c.ProcessId === pid) continue;
      seen.add(c.ProcessId);
      out.push({ ...c, ...(perf.get(c.ProcessId) ?? {}) });
      walk(c.ProcessId);
    }
  };
  const self = snap.procs.find((p) => p.ProcessId === root);
  if (self) out.push({ ...self, ...(perf.get(root) ?? {}) }), seen.add(root);
  walk(root);
  return out;
}

function sum(list) {
  const r = { n: list.length, priv: 0, ws: 0, commit: 0 };
  for (const p of list) (r.priv += p.WorkingSetPrivate ?? 0), (r.ws += p.WorkingSet ?? 0), (r.commit += p.PrivateBytes ?? 0);
  return r;
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

const child = spawn(exe, args, { stdio: "ignore", env: process.env, windowsHide: false });
const t0 = Date.now();
await sleep(SETTLE);
const samples = [];
let last = [];
for (let i = 0; i < SAMPLES; i++) {
  last = tree(snapshot(), child.pid);
  const app = sum(last.filter((p) => !SHELLS.has(p.Name)));
  const shells = sum(last.filter((p) => SHELLS.has(p.Name)));
  samples.push({ app, shells });
  if (i < SAMPLES - 1) await sleep(2000);
}
try {
  execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
} catch {
  /* ya terminó */
}

const byName = new Map();
for (const p of last) {
  const e = byName.get(p.Name) ?? { n: 0, priv: 0, ws: 0 };
  e.n++, (e.priv += p.WorkingSetPrivate ?? 0), (e.ws += p.WorkingSet ?? 0);
  byName.set(p.Name, e);
}
console.log(`\n${label} — ${SETTLE / 1000} s de reposo, ${SAMPLES} muestras (última muestra por proceso, MB)`);
console.log("proceso".padEnd(26), "n".padStart(3), "privado".padStart(9), "total".padStart(9));
for (const [name, e] of [...byName].sort((a, b) => b[1].priv - a[1].priv)) {
  console.log(name.padEnd(26), String(e.n).padStart(3), MB(e.priv).toFixed(1).padStart(9), MB(e.ws).toFixed(1).padStart(9));
}
const med = (k, f) => MB(median(samples.map((s) => s[k][f])));
const result = {
  label,
  settleS: SETTLE / 1000,
  appProcs: samples.at(-1).app.n,
  appPrivateMB: +med("app", "priv").toFixed(1),
  appWorkingSetMB: +med("app", "ws").toFixed(1),
  appCommitMB: +med("app", "commit").toFixed(1),
  shellProcs: samples.at(-1).shells.n,
  shellPrivateMB: +med("shells", "priv").toFixed(1),
  elapsedS: Math.round((Date.now() - t0) / 1000),
};
console.log("mediana sin shells: privado", result.appPrivateMB, "MB · total", result.appWorkingSetMB, "MB · commit", result.appCommitMB, "MB");
console.log("shells:", result.shellProcs, "procesos ·", result.shellPrivateMB, "MB privados");
console.log("RESULT " + JSON.stringify(result));
