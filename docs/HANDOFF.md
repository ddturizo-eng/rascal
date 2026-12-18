# Handoff · estado de Rascal

Última actualización: 2026-12-18. Léelo antes de seguir: dice dónde quedó el trabajo, qué está verificado y por dónde continuar.

## Dónde estamos

Spikes 1–5 de [ADR-007](product/ADR-007.md) hechos, más la capa de intentos.

| Pieza | Estado | Dónde |
|---|---|---|
| Shell Tauri, paneles, terminal PTY, scrollback | ✅ | [SPIKE-01](spikes/SPIKE-01.md), [SPIKE-02](spikes/SPIKE-02.md) |
| Servicios con Job Objects | ✅ | [SPIKE-03](spikes/SPIKE-03.md) |
| Codex `app-server` desde Rust, panel de agente | ✅ | [SPIKE-04](spikes/SPIKE-04.md) |
| Claude Code `-p` stream-json desde Rust | ✅ | [SPIKE-05](spikes/SPIKE-05.md) |
| Contrato `AgentSession` común; Codex y Claude en el panel, agente elegido por intento | ✅ | [MEJORAS §1 · Implementación](product/MEJORAS-2026-12.md), `adapter.rs` |
| Perfil de Claude por proyecto (aislado por defecto o con la configuración del usuario) y modo `default`/`acceptEdits`, desde el panel | ✅ | [SPIKE-05 · Perfil por proyecto](spikes/SPIKE-05.md) |
| Cuenta y uso de Claude en el panel: aviso sin sesión, límites de 5 h y semanal, contexto y coste por turno | ✅ | [SPIKE-05 · Cuenta y uso](spikes/SPIKE-05.md) |
| Editor del check del proyecto en la barra Check (validado en Rust) | ✅ | [SPEC-004 · Editor](product/SPEC-004.md) |
| Prueba de extremo a extremo `pnpm e2e`: app real por CDP con Claude simulado y datos aislados | ✅ | [SPEC-004 · Flujo de navegador](product/SPEC-004.md), `scripts/e2e/` |
| Contención común (Job, rastreo de escapados, registro, cierre confirmado) | ✅ | `crates/rascal-core/src/contained.rs` |
| Capa de intentos: worktree por intento, bloqueo en SQLite, reconcile al arrancar, reanudar tras reiniciar, revisión con huella | ✅ | [SPEC-003 §Implementación](product/SPEC-003.md), `attempt.rs`, `git.rs` |
| Selector de intentos en el panel (`attempt_select`, `agent_start` con `attempt`) | ✅ | [SPEC-003 §Selector](product/SPEC-003.md) |
| Visor de diff por archivo (CodeMirror 6 + `@codemirror/merge`, unificado y lado a lado) | ✅ | [SPEC-003 §Visor de diff](product/SPEC-003.md), `ui/src/agent/DiffViewer.tsx` |
| Check obligatorio y cierre con evidencia (estados `checking`/`closed`, SQLite v2) | ✅ | [SPEC-004 §Implementación](product/SPEC-004.md), `check.rs`, `checks.rs`, `CheckBar.tsx` |
| Integración: commit de lo aprobado en la rama del intento y merge con un clic en la rama actual, sin tocar nada si hay conflicto o cambios locales (SQLite v4) | ✅ | [SPEC-004 §Integración](product/SPEC-004.md), `git.rs`, `attempt_integrate` |
| Avisos de escritorio (`tauri-plugin-notification` 2.3.3): aprobación pendiente, turno terminado o fallido, proceso del agente cerrado solo, check terminado. Solo con la ventana en segundo plano; se apagan en el menú de apariencia (`settings.json`) | ✅ | `src-tauri/src/notify.rs` |
| Abrir en VS Code el proyecto (barra superior) o el worktree del intento (fila del intento). Lanza `Code.exe` sin `cmd.exe` y fuera de los Job Objects; `RASCAL_EDITOR` elige otro editor | ✅ | `crates/rascal-core/src/editor.rs`, `open_in_editor` |
| Spike 7: RAM en reposo en release, 185 MB privados sin shells frente a 207 MB de Electron con la misma UI; el perfil de `pwsh` ya no retrasa el arranque | ✅ | [SPIKE-07](spikes/SPIKE-07.md), `scripts/bench/` |
| Registro de proyectos desde la app (raíz Git validada, sin duplicados por rutas equivalentes, ni worktrees), selector en la barra con la rama actual | ✅ | [SPEC-001 §Implementación](product/SPEC-001.md), `project.rs`, `ProjectSwitcher.tsx` |
| Tareas con clave estable y criterio, estado derivado de sus intentos, un solo cierre por tarea, roadmap `docs/rascal-tasks.md` con escritura segura y conflictos (SQLite v3), panel Tareas | ✅ | [SPEC-001 §Implementación](product/SPEC-001.md), `task.rs`, `tasks.rs`, `TasksPanel.tsx` |
| Investigación de mejoras y propuesta de diseño/visualización | 📄 propuesta | [MEJORAS-2026-12](product/MEJORAS-2026-12.md), [DISENO-Y-VISUALIZACION](product/DISENO-Y-VISUALIZACION.md) |

Verificación al cerrar: `cargo test -p rascal-core` → 77 tests OK; clippy del núcleo sin avisos; `cargo check -p rascal-app` sin avisos nuevos; `pnpm typecheck` limpio; `pnpm e2e` pasa (tarea, roadmap y conflicto, avisos, VS Code con editor simulado y registro de proyectos); selector, visor de diff, check y Claude en el panel probados en la app con `ui-lab` (SPEC-003, SPEC-004, MEJORAS §1).

El test `pty::tests::powershell_tab_accepts_prediction_or_completes` dependía del tiempo: con la máquina cargada, la predicción no llegaba a pintarse antes de Tab. Ahora espera a verla.

## Foco: Claude Code

Desde el 2026-12-17 la suscripción en uso es **Claude Code (plan Pro)**. Claude es el agente por defecto al crear intentos. Codex sigue soportado detrás del mismo contrato, pero queda en pausa: no se le dedica trabajo nuevo hasta que el usuario lo pida.

Claude Code: la CLI tiene su propia sesión (`claude auth status`). Estaba iniciada el 17/12. `RASCAL_CLAUDE_MODEL` fija el modelo para Rascal (las pruebas usan `haiku`).

<details><summary>Codex (en pausa)</summary>

`~/.codex/config.toml` tiene `model = "gpt-6.1-sol"`, que la cuenta de ChatGPT no admite: todo turno falla. Para probar, lanzar Rascal con `RASCAL_CODEX_MODEL=gpt-6-luna`, o cambiar el modelo en ese archivo (afecta también a Codex fuera de Rascal). Un hilo creado con el modelo no disponible lo conserva al reanudarlo: usar **Nueva conversación**.

Pendientes de Codex: comprobar el modelo al abrir la sesión (el modelo efectivo sale en `model` de la respuesta de `thread/start`; `model/list` da los disponibles), y `canResume` solo tras el primer turno (SPEC-003, hallazgo 4).

</details>

## Siguiente trabajo, en orden

Primero se cierra la **Fase 1 · MVP local usable** de [PRODUCT_BLUEPRINT §14](product/PRODUCT_BLUEPRINT.md). Lo de diseño (spike 6, `DESIGN.md`, OTel) es de las fases 2 y 3 y va después.

1. Segundo agente en uso real o revisión cruzada (Codex está en pausa; decidir con el usuario).
2. Caso de aceptación integral: hecho en un clon de ABIS-UPC en lugar de Averyn ([PILOTO-ABIS](product/PILOTO-ABIS.md)). Ciclo completo con Claude real, servicios y check. Lo aprobado ya se integra (commit al aprobar y merge con un clic, SPEC-004 §Integración) y el Markdown del agente se muestra con formato. Falta **dos agentes a la vez** (hoy una sesión por proyecto) y proponer la petición desde la tarea.
3. Pasada de diseño y usabilidad (ver abajo), pedida por el usuario el 2026-12-18.
4. Después, según [DISENO-Y-VISUALIZACION §Orden propuesto](product/DISENO-Y-VISUALIZACION.md): spike 6 ampliado, `DESIGN.md` de Rascal, trazas OTel.

## Pendientes de diseño y usabilidad

Dos pasadas hechas (ver `docs/design/CRITICA-01.md`): navegación útil, sin panel Detalle (migración de layouts guardados y reequilibrio de anchos una vez), Review = Sesión + Tareas, botones que no se cortan, rechazos sin estado «Error», vocabulario de estados alineado, rutas relativas, «Nuevo intento» igual en Sesión y Tareas, panel **Ajustes** (engranaje: avisos, shell y servicios del proyecto) y gris terciario a 50 % por contraste. Queda:

- El logotipo (mapache) ya está en la barra, el icono de la app y el favicon (ver `docs/brand/DESIGN_DIRECTION.md`); falta un SVG limpio.
- Design sigue con marcadores hasta el spike 6.
- Variables de entorno de los servicios: se conservan, pero solo se editan en `projects.json`.
- Contraste sobre fondos de imagen con paneles muy transparentes: depende de la imagen.

## Cómo probar en la app sin tocar repos reales

**RAM:** `pnpm tauri build --no-bundle` y `node scripts/bench/ram.mjs <etiqueta> target/release/rascal-app.exe` con `RASCAL_DATA_DIR`, `RASCAL_WORKTREES` y `WEBVIEW2_USER_DATA_FOLDER` en una carpeta temporal (ver SPIKE-07).

**Editor:** `RASCAL_EDITOR=<ejecutable>` sustituye a VS Code; `pnpm e2e` usa `scripts/e2e/fake-editor.cmd`, que anota las carpetas en `E2E_EDITOR_LOG`.

**Avisos:** `RASCAL_NOTIFY_LOG=<archivo>` anota cada aviso (mostrado o no) en JSON por línea. `pnpm e2e` arranca con los avisos apagados en su `settings.json`, así que no salen en tu escritorio, y comprueba el registro. Con `pnpm tauri dev`, Windows atribuye el aviso a PowerShell; con la app instalada, a Rascal.

**Automático:** `pnpm e2e` (con `--keep`, una captura por paso en la carpeta temporal) recorre tarea, intento, aprobación, diff, check, cierre y roadmap con un Claude simulado y datos en una carpeta temporal (SPEC-004). Necesita libres los puertos 1420 y 9334. Las variables `RASCAL_DATA_DIR`, `RASCAL_WORKTREES` y `RASCAL_CLAUDE` sirven también para probar a mano sin tocar `%APPDATA%`.

**A mano.** Lo que se hizo para la capa de intentos (ver SPEC-003):

1. Respaldar `%APPDATA%\dev.rascal.app\projects.json` y añadir un proyecto `ui-lab` apuntando a un repo descartable en `%USERPROFILE%\.rascal-lab\`.
2. `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333 pnpm tauri dev` y conducir la ventana por CDP (`window.__TAURI_INTERNALS__.invoke(...)`, `Page.captureScreenshot`).
3. Al terminar: restaurar `projects.json`, cerrar la app y el vite del puerto 1420, borrar `rascal.sqlite*`, `attempts\` y los worktrees de laboratorio.

Ojo: editar archivos de `src-tauri` o `crates/rascal-core` con `tauri dev` en marcha recompila y reinicia la app (sirve para probar la recuperación tras una caída).

## Datos y rutas

| Qué | Dónde |
|---|---|
| Proyectos (con `services`, `check` y `claude`); se añaden y quitan desde la barra superior | `%APPDATA%\dev.rascal.app\projects.json` |
| Base de intentos, checks, cierres, tareas y exportaciones | `%APPDATA%\dev.rascal.app\rascal.sqlite` (esquema v3) |
| Roadmap exportado | `<raíz del proyecto>\docs\rascal-tasks.md` (solo si el proyecto tiene tareas) |
| Registros de procesos por intento | `%APPDATA%\dev.rascal.app\attempts\<id>.json` |
| Worktrees | `%USERPROFILE%\.rascal\worktrees\<proyecto>\<intento>` (rama `rascal/<intento>`) |
| Laboratorios de spikes | `%USERPROFILE%\.rascal-lab\` |
| Ejemplos reales | `cargo run -p rascal-core --example codex_spike` · `--example claude_spike` |
