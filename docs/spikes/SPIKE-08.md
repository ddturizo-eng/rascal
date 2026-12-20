# SPIKE-08 · OpenCode como agente de un intento

Fecha: 2026-12-20. OpenCode 2.0.1 en Windows 11.

## Objetivo

Fase 1 de la propuesta «el mejor resultado con el menor gasto de tokens»: poder hacer un
intento con un modelo barato o gratuito (DeepSeek, Qwen, GLM…) a través de OpenCode, elegido
desde Rascal, con el mismo ciclo que Claude: worktree, permisos, check y revisión.

Queda fuera, a propósito: un orquestador LLM, varios ejecutores en paralelo y un validador LLM.
El orquestador es Rascal (código, 0 tokens) y el validador es el check del proyecto. La fase 2
(escalar a Claude cuando el check falla dos veces) solo si esta rinde en tareas reales.

## Protocolo elegido: ACP por stdio

`opencode acp` habla el Agent Client Protocol: JSON-RPC 2.0, un mensaje por línea. Es el mismo
transporte que el App Server de Codex, así que el adaptador reutiliza `codex::AppServer`
(proceso contenido en su Job, lector, respuestas y solicitudes del servidor).

Descartado: el servicio de fondo (`opencode serve`, HTTP en `127.0.0.1`). Es compartido entre
sesiones y vive fuera del Job de Rascal.

| Qué | Cómo (verificado con la 2.0.1) |
|---|---|
| Arranque | `initialize` (`protocolVersion: 1`, sin capacidades `fs` ni `terminal`) |
| Sesión | `session/new {cwd, mcpServers: []}` → `sessionId` y `configOptions` |
| Reanudar | `session/resume {sessionId, cwd, mcpServers}`: no repite el historial y conserva el modelo. Un id desconocido da `-32602` |
| Modelo, esfuerzo, modo | `session/set_config_option {configId: "model" \| "effort" \| "mode"}`. Esfuerzo: `low`, `high`, `max`, `default`. Modo: `build`, `plan` |
| Turno | `session/prompt` responde **al terminar** el turno (`stopReason`, `usage`). Rascal lo espera en un hilo |
| Eventos | `session/update`: `agent_message_chunk` (con `messageId`), `tool_call` y `tool_call_update` (`kind`: `edit`, `execute`, `read`…; `rawInput`, `content`, `rawOutput.metadata.exit`), `plan`, `usage_update` (`used`, `size`, `cost`) |
| Permisos | solicitud `session/request_permission` con opciones `allow_once`, `allow_always`, `reject_once` |
| Cancelar | notificación `session/cancel`: el prompt responde `stopReason: "cancelled"` y OpenCode corta el comando |
| Catálogo | `opencode models`: `proveedor/modelo`, uno por línea (533 con los proveedores del usuario). No abre sesión ni gasta tokens |

## Hallazgos

1. **Sin configuración, OpenCode no pide permiso para nada**: edita y ejecuta directamente.
   Rascal lanza `opencode acp` con `OPENCODE_CONFIG_CONTENT`, que manda sobre `opencode.json`,
   con todo en `ask` (`edit`, `bash`, `webfetch`, `external_directory`). Leer el worktree no
   pregunta. Rascal responde según el modo del intento (`auto_allows`), en caliente:
   - **Manual**: pregunta todo.
   - **Editar sin preguntar** (por defecto): aprueba solo las ediciones dentro del worktree.
   - **Plan**: el agente `plan` de OpenCode, con `set_config_option mode`.
   - **Acceso completo**: aprueba todo, tras confirmarlo.

   El `kind` que llega en `session/request_permission` es `edit` (con `rawInput.path`),
   `execute`, `fetch`, y `read` para archivos fuera del worktree. «Automático» es de Claude Code
   y no se ofrece.
2. **Contención**: `opencode acp` lanza su propio `opencode serve --stdio --port 0` como hijo, y
   los comandos cuelgan de este (`bash.exe -c …`). Todo queda en el Job del intento. Comprobado
   con la cadena de padres de un `ping` lanzado por el agente.
3. **Cancelar con un comando vivo** (`ping -n 30`): tras `session/cancel` el Job vuelve a su
   estado de antes del turno en menos de 3 s → `CancelOutcome::Interrupted`, la sesión sigue.
4. **Coste base**: unos 15,5k tokens de contexto por turno, casi todos leídos de caché
   (`cachedReadTokens: 15360`). Con `opencode/deepseek-v4.1-flash-free` el coste fue 0.
5. **Orden de eventos**: el lector puede entregar una actualización del agente mientras el
   mensaje del usuario ya está en la cola local. `next_event` encola todo detrás de lo local.
   Lo comprueba la e2e.
6. OpenCode carga los servidores MCP y plugins de su propia configuración. El MCP de tareas de
   Rascal es solo de Claude por ahora.

## Implementación

- `crates/rascal-core/src/opencode.rs`: `OpenCodeAgent` (contrato `AgentSession`),
  `OpenCodeOptions` (`model`, `effort`), `opencode_models`, `find_opencode` (`RASCAL_OPENCODE`,
  `~/.opencode/bin/opencode.exe` o el PATH).
- `AgentKind::OpenCode` (`"opencode"`), `OpenSpec.opencode`, clave `opencode` en `projects.json`.
- Comandos: `opencode_catalog`, `opencode_set_model`, `opencode_set_effort` (en caliente con la
  sesión abierta, y guardados en el proyecto).
- UI: OpenCode en el selector de agente del compositor; `OpenCodePickers` con el modelo
  (búsqueda, recientes arriba, sin embeddings, voz ni imagen, etiqueta «gratis») y el
  esfuerzo. Catálogo guardado 24 h. `PickerMenu` admite una caja de búsqueda opcional.

## Verificación

- `cargo run -p rascal-core --example opencode_spike [modelo]`: OpenCode real, un turno con una
  edición y un comando aprobado, reanudar y cancelar con un comando vivo. Cierre confirmado.
- `cargo test -p rascal-core`: 89 pruebas OK (traducción de herramientas, permisos y catálogo).
- `pnpm test:ui`: 29 pruebas OK (`opencode.test.ts`: filtro, gratuitos, búsqueda, recientes, tope).
- `pnpm e2e`: el paso «OpenCode: elegir modelo con búsqueda, intento nuevo, edición, permiso y
  respuesta» usa `scripts/e2e/fake-opencode.mjs` (ACP simulado, sin tokens).

## Siguiente

- Usarlo en tareas reales y medir: ¿cuántas pasan el check sin ayuda y con qué modelo?
- Fase 2, solo si rinde: cuando el check falla dos veces en un intento de OpenCode, ofrecer
  seguir en Claude en el mismo worktree con la salida del check.
