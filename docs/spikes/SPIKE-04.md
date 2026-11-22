# Spike 4 — `codex app-server` desde Rust

Fecha: 2026-11-21 · Sigue a [Spike 3](SPIKE-03.md) · ADR relacionado: [ADR-007](../product/ADR-007.md) (punto 4 de la semana 1) · Antecedentes: S1 y S2 en [REGISTRO.md](../product/REGISTRO.md)

## Objetivo

Controlar `codex app-server` desde el núcleo Rust con un turno, una aprobación y una cancelación. El servidor corre dentro de un Job Object, como los servicios del spike 3. S1 y S2 lo probaron con prototipos en Node; aquí se repite con el código que usará Rascal.

## Qué se construyó

| Pieza | Implementación |
| --- | --- |
| Lanzamiento en Job | `job::spawn_contained` (extraído del supervisor del spike 3): crea el proceso suspendido, lo asigna al Job y lo reanuda. `process.rs` ahora lo usa |
| Cliente | `crates/rascal-core/src/codex.rs`: `AppServer` habla JSON-RPC por stdio, con un mensaje JSON por línea. Asocia respuestas por `id` con timeout de 20 s. Las notificaciones, solicitudes del servidor, stderr y cierre llegan en orden por un canal |
| Lanzamiento | Usa el `codex.exe` nativo que instala npm (sin `codex.cmd` ni Node intermedios), o `RASCAL_CODEX`. Opciones `-c`: `model_provider="openai"`, `mcp_servers={}` y `windows.sandbox="mxc"`. Quita `OPENAI_API_KEY`, `CODEX_API_KEY` y `OPENAI_BASE_URL` para usar la cuenta de ChatGPT |
| Protocolo | `initialize` + `initialized`, `account/read`, `windowsSandbox/readiness`, `thread/start` (`on-request`, revisor `user`, `workspace-write`; efímero o guardado), `thread/resume`, `turn/start` (escritura solo en el worktree, sin red) y `turn/interrupt` |
| Aprobaciones | `ApprovalRequest` interpreta `item/commandExecution/requestApproval` y `item/fileChange/requestApproval`. `decide` solo envía decisiones que el servidor ofrece en `availableDecisions` |
| Rastreo fuera del Job | Un hilo revisa el árbol de descendientes del servidor cada 200 ms, usando PID padre y hora de creación. Registra los procesos que no están en el Job. Ver hallazgo 1 |
| Cierre | `shutdown(grace)` cierra stdin, espera al servidor y termina lo que quede en el Job. Después termina uno a uno los descendientes rastreados fuera del Job. `confirmed` solo es `true` si el Job llegó a 0 procesos y ningún rastreado sigue vivo |
| Registro en disco | `ledger.rs`: con `AppServerSpec::ledger`, el servidor escribe un JSON (servidor + rastreados, PID y hora de creación) al arrancar y cada vez que cambia el rastreo. `shutdown` lo borra solo si `confirmed`; si no, lo deja con los supervivientes. `ledger::reconcile` lo lee tras reiniciar, termina lo que siga vivo (y sus descendientes) y lo borra si no queda nada. Mientras el archivo exista, el intento cuenta como no confirmado |
| Prueba real | `cargo run -p rascal-core --example codex_spike [escenario…]`. Cada escenario usa un App Server nuevo y un repo Git descartable en `%USERPROFILE%\.rascal-lab\s4-<id>-<escenario>`, con log JSONL de todos los mensajes |

## Resultados

Codex CLI 0.171.0, cuenta ChatGPT (plan Plus), sandbox MXC y `model_reasoning_effort="low"`.

| Verificación | Estado |
| --- | --- |
| `cargo test -p rascal-core`: 29 tests (6 del cliente con un servidor falso en Node, 2 nuevos de `job` y 3 del registro), 3 corridas sin fallos | ✅ |
| Test: respuestas asociadas por `id`, errores JSON-RPC, notificaciones en orden | ✅ |
| Test: aprobación de ida y vuelta; `decide` rechaza una decisión que no se ofreció | ✅ |
| Test: el servidor sale y deja un nieto; `shutdown` lo termina y confirma | ✅ |
| Test: un servidor que ignora el cierre de stdin se termina con el Job | ✅ |
| Test: si la conexión se cierra, las solicitudes pendientes fallan sin bloquearse | ✅ |
| **turn**: Codex editó `hello.txt` en el worktree; estado `completed`; grupo vacío al cerrar | ✅ |
| **decline**: pidió permiso para escribir fuera del worktree; se respondió `cancel`; `outside.txt` intacto; turno `interrupted` | ✅ (ver hallazgo 3) |
| **accept**: `accept` una sola vez → `outside.txt` cambió; turno `completed` | ✅ |
| **accept**, segundo turno del mismo hilo: la misma acción volvió a pedir permiso; rechazada; archivo intacto | ✅ |
| **cancel-pending**: `turn/interrupt` con la solicitud sin responder → `interrupted`, archivo intacto, grupo vacío | ✅ |
| **cancel-sandboxed**: `node long.cjs` y su hijo, en el sandbox, quedaron en el Job. Tras `interrupt` seguían vivos; el cierre los terminó y no apareció el marcador final | ✅ |
| **cancel-approved**: con permisos ampliados aprobados una vez, los procesos **quedaron fuera del Job**. El rastreo los encontró y el cierre los terminó (3 procesos): 0 vivos y sin marcador final | ✅ con rastreo · ❌ solo con el Job |
| **reconcile**: con el comando aprobado vivo, otra lectura del registro (como tras reiniciar) encontró los 2 escapados anotados y los terminó; 0 vivos, cierre confirmado y registro borrado | ✅ |
| Caída simulada (`exit` sin cerrar) con el comando aprobado vivo, antes y después de `interrupt` | ✅ murieron en ≤ 1 s |

## Panel de agente en la app

`src-tauri/src/agent.rs` y `ui/src/agent/` llevan el cliente a la app: una sesión de Codex por proyecto, en el panel **Sesión** (actividad Build, o *Agentes* en la navegación).

| Pieza | Implementación |
| --- | --- |
| Sesión | `agent_start` reconcilia el registro del proyecto, lanza el App Server en la carpeta del proyecto, comprueba la cuenta `chatgpt` y el sandbox, y abre un hilo. El registro va en `<datos de la app>/agents/<proyecto>.json` |
| Vista | Un hilo traduce los mensajes del servidor a `SessionView`: mensajes, comandos con su salida, cambios de archivos, avisos, solicitudes de aprobación y uso de la ventana de 5 h. La vista vive en Rust; al recargar la ventana, la UI la pide entera (`agent_list`) y sigue con los eventos (`rev` descarta los repetidos) |
| Aprobaciones | Tarjeta con el motivo, el comando y la carpeta. Solo muestra los botones que el servidor ofrece (`accept`, `decline`, `cancel`). Un comando que pide permiso correrá fuera del sandbox: la tarjeta lo avisa y explica que Rascal lo rastrea aparte |
| Cancelar | `agent_cancel` pide `turn/interrupt`, cierra el servidor y confirma la detención. Solo si se confirma, abre otro App Server que reanuda el mismo hilo con `thread/resume`: Codex conserva el contexto. Los comandos en curso quedan como *detenido* (o *detención sin confirmar*) |
| Conversación | El hilo se crea guardado (`ephemeral: false`). Al cerrar la sesión, el panel ofrece **Reanudar** (mismo hilo) o **Nueva** (hilo nuevo y vista vacía). Si `thread/resume` falla, abre un hilo nuevo y lo avisa |
| Bloqueo | Si la detención no se confirma, el registro queda y el proyecto pasa a **Bloqueada**: `agent_start` vuelve a reconciliar antes de abrir otra sesión. Al arrancar, Rascal reconcilia todos los registros que dejó la ejecución anterior |
| Cierre de la app | `RunEvent::Exit` cierra cada sesión confirmando |

Prueba en la app (WebView2 con CDP, proyecto descartable en `%USERPROFILE%\.rascal-lab\ui-lab`):

| Verificación | Estado |
| --- | --- |
| Abrir sesión: cuenta ChatGPT, sandbox listo, estado *Lista* | ✅ |
| Turno: Codex editó `hello.txt`; mensajes y comandos con código de salida en el panel | ✅ |
| Aprobación fuera del sandbox: tarjeta con aviso, *Permitir una vez*, `long.cjs` arrancó; el registro en disco anotó los 4 procesos fuera del Job | ✅ |
| Cancelar con el comando aprobado vivo: los dos `node` murieron, comando *detenido*, conversación reanudada | ✅ |
| Contexto tras cancelar: Codex aprendió una palabra, se canceló un comando aprobado y, en el hilo reanudado, respondió la palabra (también en el escenario `resume` del ejemplo) | ✅ |
| Cerrar y elegir **Nueva**: Codex ya no conoce la palabra (`NONE`) | ✅ |
| Recompilar y reiniciar la app con una sesión abierta: al arrancar no quedó ningún registro pendiente | ✅ |
| Recargar la ventana: la conversación y el estado se recuperan | ✅ |
| Cerrar la sesión con el botón: estado *Cerrada*, registro borrado | ✅ |

Limitaciones del panel:

- Los hilos guardados quedan en `~/.codex/sessions` como cualquier conversación de Codex, así que pueden aparecer en el historial de las otras apps de Codex. Rascal no los archiva ni los borra.
- Codex trabaja en la carpeta del proyecto, no en un worktree aislado. Los worktrees por intento llegan con la capa de intentos.
- La vista de la conversación y el id del hilo se pierden al cerrar Rascal (viven en memoria). El hilo sigue en disco; falta guardar el id para reanudarlo tras reiniciar.
- Las solicitudes del servidor que Rascal no conoce (por ejemplo, `item/permissions/requestApproval`) se responden con `cancel` y se avisan en el panel.

## Hallazgos

1. **Un comando con permisos ampliados aprobado escapa del Job.** La cadena aparente es `codex.exe → pwsh.exe → node.exe → node.exe`. Ni `pwsh` ni sus hijos pertenecen al Job y sobreviven a `TerminateJobObject`: sin el rastreo seguían vivos 30 s después del cierre. Pasó igual dentro y fuera del paquete MSIX (proceso lanzado por WMI). No es el alias de `WindowsApps`: lanzado por Rascal, ese `pwsh` sí queda en el Job (test en `job.rs`). Es probable que lo cree `codex-windows-sandbox-service.exe` asignando `codex.exe` como padre, pero no se confirmó. **Esto contradice lo que S2 registró** para el comando aprobado. S2 lanzaba el servidor desde Node y asignaba el Job después; quizá el mecanismo cambió o la prueba de S2 midió otra cosa.
2. **Los comandos dentro del sandbox sí quedan en el Job.** MXC los lanza como `codex.exe → powershell.exe → …`, todos dentro del grupo.
3. **`decline` no siempre se ofrece.** `availableDecisions` traía `accept`, `acceptWithExecpolicyAmendment` (un objeto) y `cancel`. Rascal solo envía lo ofrecido, así que el rechazo fue `cancel`, que además termina el turno. S1 ya vio que el servidor acepta `decline` aunque no lo ofrezca. Rascal no se apoya en eso.
4. **`turn/interrupt` no detiene los comandos.** Devolvió `interrupted` en menos de 1 s con los procesos vivos, como en S1. Rascal debe cerrar el servidor y confirmar antes de liberar el worktree.
5. **Con cierre ordenado, los procesos escapados sobreviven; en una caída, no.** Tras cerrar stdin y terminar el Job, siguieron vivos. Cuando el proceso dueño salía de golpe, murieron en menos de 1 s. No se sabe por qué; no hay que contar con ello.
6. **El paquete MSIX virtualiza `%LOCALAPPDATA%`.** Esta sesión corre dentro del paquete de Claude Desktop. Lo que escribe en `%LOCALAPPDATA%` va a `…\Packages\Claude_…\LocalCache\Local`, pero el sandbox de Codex corre fuera del paquete y ve la ruta real. Con el repo ahí, Codex no pudo escribir y el primer comando empezó en `C:\Windows\system32`. Rascal no está empaquetado y no debería verse afectado, pero los worktrees y datos que Codex toque no deben vivir en `%LOCALAPPDATA%` si Rascal llega a empaquetarse como MSIX.
7. **`mcp_servers={}` no desactiva los MCP de plugins.** Arrancaron `codex_apps`, `capcut`, `node_repl` y `cua_repl` (los dos últimos fallaron). Son ruido en los eventos y tiempo de arranque.
8. Los turnos tardaron entre 8 y 20 s y la cuenta fue `chatgpt` en todos. `account/rateLimits/updated` informa el uso de la ventana de 5 h (12 % al empezar).

## Limitaciones conocidas

- El rastreo usa PID padre, sondeado cada 200 ms. Un intermediario que muera antes del sondeo deja a sus hijos sin rastro. Los procesos escapados tampoco mueren con `KILL_ON_JOB_CLOSE`. Esa caída simulada pasó, pero no está garantizado.
- El registro se escribe cuando cambia el rastreo, cada 200 ms como mucho. Un proceso que escape justo antes de una caída puede no quedar anotado.
- `reconcile` termina también el servidor y todo su árbol si siguen vivos. Tras un reinicio real el servidor ya murió con el Job, así que solo quedan los escapados.
- Falta quién llama a `reconcile` al arrancar Rascal y el bloqueo del worktree: los dará la capa de intentos.
- Solo se probaron aprobaciones de comandos. Faltan `item/fileChange/requestApproval` y la solicitud de ampliar permisos (`item/permissions/requestApproval`).
- En Unix, `shutdown` solo termina el servidor.

## Decisión propuesta

- Mantener un App Server y un Job por intento, con el rastreo de descendientes como segunda red. `confirmed` exige el Job vacío y ningún rastreado vivo.
- Hasta entender el hallazgo 1, tratar la aprobación de permisos ampliados como riesgo. Opciones: deshabilitarla en v0.1 (solo sandbox + rechazo), o permitirla con rastreo y bloquear el worktree si no se confirma la detención.

## Pendiente

- Confirmar quién crea el proceso aprobado (ETW o Process Monitor) y si una opción de Codex lo mantiene en el Job.
- Guardar el id del hilo y la conversación para reanudarlos tras reiniciar Rascal (`thread/turns/list` para recuperar el historial).
- Llevar el bloqueo del registro a los worktrees cuando exista la capa de intentos.
