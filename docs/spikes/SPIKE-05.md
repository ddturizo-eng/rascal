# Spike 5 — `claude -p` con stream-json desde Rust

Fecha: 2026-12-16 · Sigue a [Spike 4](SPIKE-04.md) · ADR relacionado: [ADR-007](../product/ADR-007.md) (punto 5 de la semana 1) · Mejoras relacionadas: [MEJORAS-2026-12](../product/MEJORAS-2026-12.md)

**Estado: completado.** Los cinco escenarios pasan con la CLI real. Al principio la CLI no tenía sesión (hallazgo 1); se repitió tras `claude auth login`.

## Objetivo

Controlar Claude Code desde el núcleo Rust con un turno, una aprobación, un rechazo, una cancelación y una reanudación. El proceso corre contenido igual que el App Server de Codex.

## Qué se construyó

| Pieza | Implementación |
| --- | --- |
| Contención común | `crates/rascal-core/src/contained.rs`: Job Object, rastreo de descendientes fuera del Job, registro en disco y `shutdown` confirmado, extraídos de `codex.rs` sin cambiar su comportamiento. `codex::Shutdown` sigue existiendo (reexportado) |
| Cliente | `crates/rascal-core/src/claude.rs`: `ClaudeSession` escribe por stdin mensajes `user` y `control_request`, y recibe por stdout los mensajes de la conversación y el protocolo de control. Asocia las respuestas de control por `request_id` (timeout de 60 s) |
| Lanzamiento | `claude.exe` nativo de `%USERPROFILE%\.local\bin`, `RASCAL_CLAUDE` o `claude` del PATH. Argumentos: `-p --input-format stream-json --output-format stream-json --verbose --permission-prompt-tool stdio --permission-mode default --strict-mcp-config`, más `--model` y `--resume` opcionales |
| Entorno | Quita **todas** las variables `CLAUDE*` y `ANTHROPIC*`. Ver hallazgo 2 |
| Protocolo | `initialize`, `interrupt` y `set_permission_mode` como `control_request`. Las solicitudes `can_use_tool` de la CLI se responden con `allow` (con `updatedInput`) o `deny` (con `message` e `interrupt` opcional). Las solicitudes que Rascal no atiende se responden con error. `TurnResult` resume `result`, e `init_session_id` lee el id de sesión de `system/init` |
| Prueba real | `cargo run -p rascal-core --example claude_spike [turn deny accept cancel resume]`. Repo descartable en `%USERPROFILE%\.rascal-lab\s5-<id>-<escenario>`, log JSONL por escenario. Modelo `haiku` o `RASCAL_CLAUDE_MODEL`, con `--effort low` |

El formato del protocolo de control se comparó con el SDK oficial de Python (`_internal/query.py`, `transport/subprocess_cli.py`). El SDK usa `--permission-prompt-tool=stdio`. La CLI 2.1.317 también acepta `--permission-prompts host`, pero Rascal usa la opción del SDK.

## Resultados

Claude Code 2.1.317, cuenta claude.ai (plan Pro), modelo `haiku` y `--effort low`.

| Verificación | Estado |
| --- | --- |
| `cargo test -p rascal-core`: 38 tests (los 29 anteriores sin cambios + 9 de Claude) | ✅ |
| Test: `initialize`, turno, id de sesión en `system/init`, línea no JSON ignorada | ✅ |
| Test: error de control (`Unsupported control request subtype`) llega como `Err` | ✅ |
| Test: `allow` y `deny` con `interrupt` llegan a la CLI con la forma del SDK | ✅ |
| Test: `interrupt` termina el turno con `result` de error | ✅ |
| Test: `shutdown` termina un nieto que dejó la CLI y confirma | ✅ |
| Test: si la conexión se cierra, las solicitudes de control pendientes fallan sin bloquearse | ✅ |
| Sonda manual con la CLI real: `initialize` respondió (comandos, skills) y llegaron `system/init` y `result`. La sesión siguió abierta entre turnos | ✅ |
| Sonda manual antes de iniciar sesión: el turno falló con `Failed to authenticate: OAuth session expired and could not be refreshed` (`is_error: true`, coste 0) | ⚠️ hallazgo 1 |
| **turn**: Read sin pedir permiso; Write pidió permiso aun dentro del repo; permitido → `hello.txt` = `hola rascal`; cierre confirmado | ✅ |
| **deny**: Bash `node touch-outside.cjs` → `deny` con mensaje; `outside.txt` intacto; `result` con 1 en `permission_denials`; el modelo recibe el mensaje como salida del comando | ✅ |
| **accept**: `allow` una vez → `outside.txt` cambió. Segundo turno, misma sesión: volvió a pedir permiso; denegado; archivo intacto | ✅ |
| **cancel** (3 corridas): `node long.cjs` y su hijo **dentro del Job** (`claude.exe → bash.exe ×3 → node.exe → node.exe`). `interrupt` → `result` `error_during_execution` en ~60 ms, y a los 2 s los dos `node` ya estaban muertos. Sin `finished.txt`, cierre confirmado, Job vacío sin terminarlo | ✅ |
| **resume**: la sesión 1 aprende `WOMBAT` y se cierra; otra CLI con `--resume <id>` responde `WOMBAT` con el mismo `session_id` | ✅ |

Los turnos tardaron de 1 a 3 s y el coste informado fue de 0,003–0,007 USD por turno. Con suscripción, ese coste es solo una referencia: no se factura. `rate_limit_event` informa la ventana de 5 h (`rateLimitType: five_hour`) y si hay consumo extra (`overageStatus`).

## Hallazgos

1. **La CLI tiene credenciales propias.** La app de escritorio de Claude autentica a sus sesiones a través del host. Lanzada aparte, la CLI usa sus propias credenciales (`~/.claude`), que estaban caducadas. Rascal debe comprobar la sesión antes de abrir un intento: `claude auth status` devuelve JSON con `loggedIn` y `authMethod`. En `system/init`, `apiKeySource: "none"` indica que no se usó clave de API.
2. **Herencia de variables.** Una sesión de Claude Code exporta unas 35 variables `CLAUDE_*`/`ANTHROPIC_*` a sus hijos, entre ellas `ANTHROPIC_BASE_URL`, `CLAUDECODE` y tokens de mensajería. Si Rascal corre dentro de una de ellas (como en este spike), el agente heredaría la sesión del host. El SDK oficial solo quita `CLAUDECODE`; Rascal quita todas.
3. **Se carga la configuración del usuario.** Con `--strict-mcp-config` no arrancó ningún MCP (`mcp_servers: []`), pero corrieron seis hooks `SessionStart` de los plugins del usuario y `initialize` listó todas sus skills. Hay que decidir el perfil por proyecto (ver MEJORAS §4).
4. **No hay sandbox del sistema en Windows nativo.** Según la documentación oficial, el sandbox de Claude Code no funciona en Windows nativo y los comandos corren sin aislamiento. La contención es el Job, el rastreo y la aprobación de cada comando en Rascal (ver MEJORAS §3).
5. **Los comandos de Claude quedan en el Job.** Claude lanza Bash a través de Git Bash (`claude.exe → bash.exe → bash.exe → bash.exe → comando`) como hijos normales, y todos heredaron el Job. No apareció el escape que sí tuvo Codex con permisos ampliados (spike 4, hallazgo 1). En una de tres corridas, el rastreo vio un descendiente fuera del Job de forma transitoria (la carrera ya conocida entre el árbol y la lista del Job); al cerrar no quedaba ninguno.
6. **`interrupt` sí detiene los comandos.** A diferencia de `turn/interrupt` de Codex (spike 4, hallazgo 4), la CLI mató el árbol del comando en curso. Aun así, Rascal sigue exigiendo `shutdown` confirmado antes de liberar el worktree: es una observación, no una garantía documentada.
7. **En modo `default`, editar archivos también pide permiso**, incluso dentro de la carpeta de trabajo. Leer no lo pide. `acceptEdits` permitiría las ediciones sin preguntar y mantendría la pregunta para los comandos.
8. **`initialize` no es estable entre corridas**: listó 158 comandos en una y 200 en otras. Son las skills y los comandos del usuario cargados (hallazgo 3), y no hay que depender de esa lista.

## Decisión propuesta

- Adoptar `claude.rs` como adaptador de Claude: un proceso por intento, contenido con `Contained`, permisos por `--permission-prompt-tool stdio` y `--strict-mcp-config`.
- En Windows, modo `default` (o `acceptEdits` si el usuario lo elige por proyecto), y nunca `bypassPermissions`. La tarjeta de aprobación avisa que el comando corre sin sandbox.
- Antes de abrir un intento, comprobar `claude auth status` y mostrar "inicia sesión" en lugar de un error de turno.

## Pendiente

- ~~Probar `--restricted` y `acceptEdits`, y decidir el perfil de configuración por proyecto (hallazgo 3).~~ Hecho el 2026-12-17: ver "Perfil por proyecto" abajo.
- ~~Probar la reanudación cuando la sesión original tenía un turno interrumpido.~~ Hecho el 2026-12-17 en el panel: tras cancelar (cierre y `--resume`) y tras una caída de Rascal, la conversación conservó el contexto.
- ~~Llevar `ClaudeSession` al panel de agente junto a Codex, con un contrato común (MEJORAS §1).~~ Hecho: ver [MEJORAS §1 · Implementación](../product/MEJORAS-2026-12.md).

## Perfil por proyecto (2026-12-17)

Prueba con la CLI 2.1.317, `haiku`, una carpeta con `CLAUDE.md` y `--strict-mcp-config`. La configuración del usuario tenía cuatro plugins con hooks y skills.

| Opción | Plugins del usuario | Hooks | Skills | `CLAUDE.md` del proyecto | Bash |
|---|---|---|---|---|---|
| sin opción | cargados | `SessionStart` y `UserPromptSubmit` | 160 | sí | sí |
| `--setting-sources project,local` | no | ninguno | 18 (integradas) | sí | sí |
| `--safe-mode` | cargados | ninguno | 18 | (lo leyó con Read) | sí |
| `--restricted` | — | — | — | — | **no**: quita Bash y las herramientas que ejecutan código |

**Decisión.**
- **Perfil aislado (por defecto)**: `--setting-sources project,local`. Ignora `~/.claude/settings.json` (plugins, hooks y permisos del usuario) y deja la configuración del repositorio y la sesión de claude.ai.
- **Perfil con tu configuración**: no pasa la opción.
- `--restricted` no sirve para un agente de código, porque quita Bash.
- `--safe-mode` está pensado para diagnosticar y deja cargados los plugins.
- El modo de permisos es `default` o `acceptEdits`, por proyecto.
- Se guarda en `claude` de `projects.json` y se cambia desde el panel; vale desde la próxima sesión.

**Verificado en la app.**
- Aislado con `acceptEdits`: la edición entró sin preguntar, el comando pidió permiso y la transcripción no tiene ningún hook.
- Con tu configuración y `default`: la edición pidió permiso y la transcripción muestra los hooks del usuario.
- Guardar desde el panel conserva las claves de `projects.json` que Rascal no conoce.

## Cuenta y uso en el panel (2026-12-17)

Qué da la CLI 2.1.317:

- `claude auth status`: `loggedIn`, `authMethod` (`claude.ai`), `subscriptionType` (`pro`), además del correo y la organización.
- `rate_limit_event` llega en cada turno. Trae `rate_limit_info.unifiedWindows.five_hour` y `seven_day`, cada uno con `utilization` (0–1) y `resetsAt` (segundos Unix).
- `result` trae `total_cost_usd`, `usage` con `iterations` (una por llamada al modelo) y `modelUsage[modelo].contextWindow`. Con suscripción `total_cost_usd` es precio de lista (`costBasis: "list"`): no se cobra.

Qué hace Rascal:

- **Cuenta.** El comando `agent_account` devuelve solo `loggedIn`, el método y el plan; el correo y la organización no salen del núcleo. El panel lo consulta al montarse y cada vez que la ventana recupera el foco. Si no hay sesión, muestra un aviso bajo la cabecera con `claude auth login`, un botón para copiarlo y otro para volver a comprobar. El plan aparece en el título del nombre del agente.
- **Límites.** La cabecera muestra "5 h N %" y "sem N %". El título dice cuándo se reinicia cada ventana, y desde el 80 % se ven en ámbar.
- **Turno.** "ctx N %" es el contexto de la última llamada del turno: entrada + caché leída + caché creada, sobre `contextWindow`. El título da los tokens, la salida, la duración, el coste del turno y el de la sesión, aclarando que es precio de lista.

**Verificado en la app.**
- Con la cuenta real: plan `pro`, sin aviso, "5 h 39 % · sem 28 % · ctx 2 %" y las horas de reinicio.
- Con `RASCAL_CLAUDE` apuntando a una CLI falsa que responde `loggedIn: false`: aviso visible, y al abrir la sesión, el error "no tiene sesión iniciada".

