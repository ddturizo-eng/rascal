# Spike 3 — Servicios supervisados con Job Objects

Fecha: 2026-11-21 · Sigue a [Spike 2](SPIKE-02.md) · ADR relacionado: [ADR-007](../product/ADR-007.md) · Antecedente: S2 en [REGISTRO.md](../product/REGISTRO.md)

## Objetivo

Proceso supervisado con Job Object, logs, timeout y cancelación desde la UI (punto 3 de la semana 1 en ADR-007). Caso real: los servicios de Averyn que hoy arranca `arrancar-averyn.bat` en ventanas sueltas.

## Qué se construyó

| Pieza | Implementación |
| --- | --- |
| Job Object | `crates/rascal-core/src/job.rs` — `windows-sys` 0.61. Job con `KILL_ON_JOB_CLOSE`, `terminate`, `active_processes`, `pids` |
| Supervisor | `crates/rascal-core/src/process.rs` — el proceso se crea con `CREATE_SUSPENDED \| CREATE_NO_WINDOW`, se asigna al Job y solo entonces se reanuda (Toolhelp + `ResumeThread`). Así ningún descendiente queda fuera del grupo |
| Estados | `running → ready` (si el puerto acepta conexiones) `→ stopping → stopped{confirmed}`; también `exited{code}`, `timedOut{confirmed}` y `failed{error}`. `confirmed` = el Job llegó a 0 procesos en menos de 5 s |
| Logs | stdout y stderr por líneas, sin ANSI, 5000 líneas por ejecución, con hora. Mensajes propios (`$ comando`, “puerto listo”, “deteniendo…”) como `system` |
| Puertos | Antes de arrancar, si el puerto ya escucha, falla con “el puerto N ya está en uso”, igual que el `.bat` |
| Huérfanos | Si el proceso principal sale y deja descendientes, se termina el grupo |
| Configuración | Campo `services` de cada proyecto en `%APPDATA%\dev.rascal.app\projects.json`: `name`, `program`, `args`, `cwd` (relativa a la raíz), `env`, `timeoutSecs`, `port`. La UI solo nombra el servicio; el comando se lee del archivo en Rust |
| Tauri | `services_subscribe` (canal de eventos, se reemplaza al recargar), `services_list`, `service_logs`, `service_start`, `service_stop`. Al cerrar la app, `stop_all` |
| UI | Panel **Servicios** (pestaña junto a las terminales y enlace en la navegación): lista por proyecto con estado, botón iniciar o detener y log del servicio elegido con desplazamiento automático |

Servicios configurados: Rascal (Typecheck, Tests núcleo) y Averyn (Face :8001, Huella :8003, NativeService :8765, Core :3001 y Web :3000, con los mismos comandos del `.bat`). Las comprobaciones de Docker del `.bat` no se trasladaron: Rascal no toca Docker.

## Resultados

| Verificación | Estado |
| --- | --- |
| `cargo test -p rascal-core`: 18 tests, 7 del supervisor, 5 corridas seguidas sin fallos | ✅ |
| Test: stdout, stderr, código de salida y ANSI eliminado | ✅ |
| Test: detener mata hijo y nieto (`cmd` → `ping`); los PIDs del Job ya no existen | ✅ |
| Test: timeout de 1 s → `timedOut{confirmed: true}` | ✅ |
| Test: el proceso principal sale y deja un nieto; el nieto se termina | ✅ |
| Test: soltar el Job sin detener (simula caída de Rascal) mata el grupo | ✅ |
| Test: puerto ocupado falla; un servicio que abre su puerto pasa a `ready` | ✅ |
| App: Typecheck desde el panel, log completo y “salió con código 0” | ✅ (CDP + captura) |
| App: Averyn Web con :3000 ocupado → “el puerto 3000 ya está en uso”, sin lanzar nada | ✅ |
| App: recargar la ventana conserva estado y logs | ✅ |
| App: detener Tests núcleo a mitad de compilación → “grupo de procesos quedó vacío” | ✅ |
| App: cerrar Rascal con un servicio en marcha → 0 procesos `cargo`/`rustc` de esa ejecución | ✅ |
| App: `taskkill /F` a Rascal con un servicio en marcha (4 procesos) → 0 tras 3 s | ✅ |

## Hallazgos

1. **Asignar al Job después de `spawn` deja una carrera.** El hijo puede lanzar procesos antes de entrar al Job. Crear suspendido, asignar y reanudar lo evita sin escribir `CreateProcessW` a mano.
2. **`KILL_ON_JOB_CLOSE` cubre la caída de Rascal** sin código extra: Windows cierra el handle al morir el proceso.
3. **Vite no siempre detecta los archivos escritos desde scripts** (con el `pnpm tauri dev` del usuario, `app.css` siguió en caché hasta tocarlo). No es de Rascal, pero conviene saberlo al probar.
4. No se probaron los servicios reales de Averyn: estaban corriendo (los puertos estaban ocupados) y no se tocaron.

## Limitaciones conocidas

- Detener es inmediato (`TerminateJobObject`), sin Ctrl+C previo. Para servicios que necesitan cerrar con calma (bases de datos, watchers que escriben archivos) falta un apagado ordenado con espera.
- “Listo” solo mira si el puerto acepta conexiones; no hay healthcheck HTTP (el `.bat` usa `/health/ready` en Face).
- Los logs viven en memoria; se pierden al cerrar la app.
- En Unix se usa `kill` al PID principal, sin grupo de procesos. Falta antes del nodo Linux.
- Las terminales (PTY) no están en Job Objects: con `taskkill /F` a Rascal podrían quedar shells. No apareció ninguno en la prueba, pero no está garantizado.

## Pendiente para próximos spikes

- Spike 4: `codex app-server` desde Rust, dentro de un Job Object con este supervisor. Hecho: [SPIKE-04](SPIKE-04.md).
- Antes de arrancar Averyn entero desde Rascal: apagado ordenado, healthcheck HTTP y orden de arranque.
