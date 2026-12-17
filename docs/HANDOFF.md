# Handoff · estado de Rascal

Última actualización: 2026-12-17. Léelo antes de seguir: dice dónde quedó el trabajo, qué está verificado y por dónde continuar.

## Dónde estamos

Spikes 1–5 de [ADR-007](product/ADR-007.md) hechos, más la capa de intentos.

| Pieza | Estado | Dónde |
|---|---|---|
| Shell Tauri, paneles, terminal PTY, scrollback | ✅ | [SPIKE-01](spikes/SPIKE-01.md), [SPIKE-02](spikes/SPIKE-02.md) |
| Servicios con Job Objects | ✅ | [SPIKE-03](spikes/SPIKE-03.md) |
| Codex `app-server` desde Rust, panel de agente | ✅ | [SPIKE-04](spikes/SPIKE-04.md) |
| Claude Code `-p` stream-json desde Rust | ✅ | [SPIKE-05](spikes/SPIKE-05.md) |
| Contrato `AgentSession` común; Codex y Claude en el panel, agente elegido por intento | ✅ | [MEJORAS §1 · Implementación](product/MEJORAS-2026-12.md), `adapter.rs` |
| Contención común (Job, rastreo de escapados, registro, cierre confirmado) | ✅ | `crates/rascal-core/src/contained.rs` |
| Capa de intentos: worktree por intento, bloqueo en SQLite, reconcile al arrancar, reanudar tras reiniciar, revisión con huella | ✅ | [SPEC-003 §Implementación](product/SPEC-003.md), `attempt.rs`, `git.rs` |
| Selector de intentos en el panel (`attempt_select`, `agent_start` con `attempt`) | ✅ | [SPEC-003 §Selector](product/SPEC-003.md) |
| Visor de diff por archivo (CodeMirror 6 + `@codemirror/merge`, unificado y lado a lado) | ✅ | [SPEC-003 §Visor de diff](product/SPEC-003.md), `ui/src/agent/DiffViewer.tsx` |
| Check obligatorio y cierre con evidencia (estados `checking`/`closed`, SQLite v2) | ✅ | [SPEC-004 §Implementación](product/SPEC-004.md), `check.rs`, `checks.rs`, `CheckBar.tsx` |
| Investigación de mejoras y propuesta de diseño/visualización | 📄 propuesta | [MEJORAS-2026-12](product/MEJORAS-2026-12.md), [DISENO-Y-VISUALIZACION](product/DISENO-Y-VISUALIZACION.md) |

Verificación al cerrar: `cargo test -p rascal-core` → 59 tests OK; clippy del núcleo sin avisos; `cargo check -p rascal-app` sin avisos nuevos; `pnpm typecheck` limpio; selector, visor de diff, check y Claude en el panel probados en la app con `ui-lab` (SPEC-003, SPEC-004, MEJORAS §1).

El test `pty::tests::powershell_tab_accepts_prediction_or_completes` dependía del tiempo: con la máquina cargada, la predicción no llegaba a pintarse antes de Tab. Ahora espera a verla.

## Foco: Claude Code

Desde el 2026-12-17 la suscripción en uso es **Claude Code (plan Pro)**. Claude es el agente por defecto al crear intentos. Codex sigue soportado detrás del mismo contrato, pero queda en pausa: no se le dedica trabajo nuevo hasta que el usuario lo pida.

Claude Code: la CLI tiene su propia sesión (`claude auth status`). Estaba iniciada el 17/12. `RASCAL_CLAUDE_MODEL` fija el modelo para Rascal (las pruebas usan `haiku`).

<details><summary>Codex (en pausa)</summary>

`~/.codex/config.toml` tiene `model = "gpt-6.1-sol"`, que la cuenta de ChatGPT no admite: todo turno falla. Para probar, lanzar Rascal con `RASCAL_CODEX_MODEL=gpt-6-luna`, o cambiar el modelo en ese archivo (afecta también a Codex fuera de Rascal). Un hilo creado con el modelo no disponible lo conserva al reanudarlo: usar **Nueva conversación**.

Pendientes de Codex: comprobar el modelo al abrir la sesión (el modelo efectivo sale en `model` de la respuesta de `thread/start`; `model/list` da los disponibles), y `canResume` solo tras el primer turno (SPEC-003, hallazgo 4).

</details>

## Siguiente trabajo, en orden

1. **Perfil de Claude por proyecto** (SPIKE-05, hallazgo 3). Hoy corren los hooks `SessionStart` y las skills de la configuración del usuario dentro de cada intento. Probar `--restricted`/`--setting-sources` y elegir por proyecto: aislado o con la configuración del usuario. Ofrecer `acceptEdits` como modo opcional (ediciones sin preguntar, comandos sí).
2. **Claude: comprobar `claude auth status` también al mostrar el panel**, no solo al abrir, y ofrecer el comando de login. Y mostrar coste y uso por turno (`result.total_cost_usd`, ventana de 5 h y semanal de `rate_limit_event`).
3. **Check del proyecto desde la UI** (hoy solo en `projects.json`) y el flujo automatizado de navegador con proveedor simulado que pide SPEC-004.
4. Después, según [DISENO-Y-VISUALIZACION §Orden propuesto](product/DISENO-Y-VISUALIZACION.md): spike 6 ampliado (Chromium con perfil persistente, captura y extracción de estilos), `DESIGN.md` de Rascal, trazas OTel al lanzar servicios.

## Cómo probar en la app sin tocar repos reales

Lo que se hizo para la capa de intentos (ver SPEC-003):

1. Respaldar `%APPDATA%\dev.rascal.app\projects.json` y añadir un proyecto `ui-lab` apuntando a un repo descartable en `%USERPROFILE%\.rascal-lab\`.
2. `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333 pnpm tauri dev` y conducir la ventana por CDP (`window.__TAURI_INTERNALS__.invoke(...)`, `Page.captureScreenshot`).
3. Al terminar: restaurar `projects.json`, cerrar la app y el vite del puerto 1420, borrar `rascal.sqlite*`, `attempts\` y los worktrees de laboratorio.

Ojo: editar archivos de `src-tauri` o `crates/rascal-core` con `tauri dev` en marcha recompila y reinicia la app (sirve para probar la recuperación tras una caída).

## Datos y rutas

| Qué | Dónde |
|---|---|
| Proyectos (con `services` y `check`) | `%APPDATA%\dev.rascal.app\projects.json` |
| Base de intentos, checks y cierres | `%APPDATA%\dev.rascal.app\rascal.sqlite` (esquema v2) |
| Registros de procesos por intento | `%APPDATA%\dev.rascal.app\attempts\<id>.json` |
| Worktrees | `%USERPROFILE%\.rascal\worktrees\<proyecto>\<intento>` (rama `rascal/<intento>`) |
| Laboratorios de spikes | `%USERPROFILE%\.rascal-lab\` |
| Ejemplos reales | `cargo run -p rascal-core --example codex_spike` · `--example claude_spike` |
