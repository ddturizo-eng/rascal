import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Tauri espera un puerto fijo y no debe limpiar la consola (ver tauri.conf.json).
export default defineConfig({
  root: "ui",
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: {
    // `RASCAL_DEV_PORT` solo lo usa la prueba e2e para correr junto a otro `pnpm tauri dev`.
    port: Number((globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.RASCAL_DEV_PORT) || 1420,
    strictPort: true,
    host: "127.0.0.1",
    fs: { allow: [".."] },
    watch: { ignored: ["**/src-tauri/**", "**/crates/**", "**/target/**"] },
  },
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    target: "es2022",
  },
});
