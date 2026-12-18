// Editor simulado para `pnpm e2e`: anota en E2E_EDITOR_LOG cada carpeta que Rascal pide abrir.
import { appendFileSync } from "node:fs";

const log = process.env.E2E_EDITOR_LOG;
if (log) appendFileSync(log, JSON.stringify(process.argv.slice(2)) + "\n");
