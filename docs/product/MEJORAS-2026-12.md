# Investigación de mejoras · diciembre 2026

Fecha: 2026-12-16 · Contexto: spikes 1–5 hechos. Ver [ADR-007](ADR-007.md) y [VISION.md](VISION.md).

Este documento reúne lo que cambió en el ecosistema y lo traduce a propuestas para Rascal. Ninguna propuesta está aceptada: cada una necesita su ADR o su spike. Las fuentes son de terceros y algunas son blogs de proveedores; se indica cuándo una afirmación no está confirmada.

## Resumen

| # | Propuesta | Valor | Coste | Cuándo |
|---|---|---|---|---|
| 1 | Contrato `AgentAdapter` común para Codex y Claude, con forma compatible con ACP | Alto | Bajo | Ahora, tras el spike 5 |
| 2 | Capa de intentos: worktree, bloqueo y `reconcile` al arrancar | Alto | Medio | Siguiente bloque |
| 3 | Política de permisos para Claude en Windows, sin sandbox del SO | Alto (seguridad) | Bajo | Con el adaptador de Claude |
| 4 | Aislar la configuración del usuario al lanzar agentes (hooks, plugins, MCP) | Medio | Bajo | Con el adaptador de Claude |
| 5 | Puerta de calidad antes de cerrar un turno (hook `Stop` / checks obligatorios) | Alto | Medio | Con el Quality Engine |
| 6 | Avisos al teléfono con ntfy por Tailscale (solo avisos, sin aprobar) | Medio | Bajo | Tras el MVP |
| 7 | Spike 6 revisado: Playwright CLI para agentes y diffs visuales aparte | Medio | Medio | Spike 6 |
| 8 | Telemetría: OpenTelemetry de Claude/Codex hacia un colector local | Medio | Medio | Posterior |
| 9 | Varios agentes con el mismo prompt y comparación de resultados | Medio | Alto | Posterior, sobre la capa de intentos |

## 1. Contrato `AgentAdapter` común, con forma compatible con ACP

**Qué hay.** El Agent Client Protocol (ACP), impulsado por Zed, estandariza la conversación entre un cliente (editor) y un agente por stdio. Ya existen adaptadores para Claude (`claude-agent-acp`, sobre el Agent SDK) y para Codex (`codex-acp`, sobre `codex-rs`), además de puentes comunitarios que exponen ambos tras un mismo endpoint. Una guía de terceros habla de más de 25 agentes compatibles en marzo de 2026. No encontré anuncio de soporte nativo de Anthropic ni de OpenAI. La guía del AI SDK de Vercel recomienda adaptadores directos para Claude Code y Codex y reserva ACP para agentes sin adaptador propio.

**Propuesta.**
- Mantener los adaptadores directos (`codex.rs`, `claude.rs`). Dan control fino de aprobaciones y de la detención confirmada, que es el núcleo de Rascal. Un adaptador ACP intermedio añade un proceso Node más fuera de nuestro control.
- Extraer ahora un trait común con los conceptos que ACP ya nombra: abrir o reanudar sesión, enviar prompt, solicitud de permiso, cancelar y cerrar. Ya hay dos implementaciones reales (Codex y Claude), y la contención es común desde el spike 5 (`contained.rs`).
- Si se añaden OpenCode, Gemini u otros más adelante, un tercer adaptador "ACP genérico" cubriría a todos los que hablen el protocolo, sin escribir uno por proveedor.

**Implementación (2026-12-17).** `crates/rascal-core/src/adapter.rs`.

- **Contrato.** El trait `AgentSession` tiene estas operaciones: `send`, `decide`, `cancel`, `next_event`, `shutdown` y `session_ref`. Los eventos son normalizados (`AgentEvent`): elemento, delta, aprobación, aprobación resuelta, turno iniciado o terminado, uso, referencia de sesión, aviso y cierre. Hay dos implementaciones, `CodexAgent` y `ClaudeAgent`, y `adapter::open(kind, OpenSpec)` comprueba la cuenta antes de abrir. La traducción de los mensajes de Codex que vivía en `src-tauri/src/agent.rs` pasó al adaptador. El panel ya no sabe qué agente hay detrás.
- **Agente por intento.** Se elige en **Nuevo intento** y queda en `attempts.agent`, porque la referencia de sesión es propia de cada CLI. Reanudar usa siempre el agente del intento. Codex guarda el id del hilo al abrir; Claude anuncia el id de sesión en el primer turno (`system/init`) y entonces se guarda.
- **Claude en Windows.** Arranca en modo `default` y comprueba `claude auth status` antes de abrir; si no hay sesión, pide `claude auth login`. Al abrir, la sesión avisa que no hay sandbox. Las tarjetas de aprobación de comandos llevan el aviso propio de Claude. Las ediciones de archivos también piden permiso (spike 5, hallazgo 7). Las demás herramientas se muestran como "tool".
- **Cancelar.** En Codex se mantiene el camino de antes: `turn/interrupt`, cierre confirmado y reanudación. En Claude se envía `interrupt`, y se da por cancelado sin reiniciar solo si el Job vuelve en 3 s a los procesos que tenía al empezar el turno y no hay escapados vivos. Claude Code mantiene un `bash.exe` persistente (con su `conhost.exe`) en el Job entre comandos; por eso no sirve "solo la CLI". Si no se cumple, se usa el camino de Codex.

**Verificado en la app** (`ui-lab`, Claude con `haiku`, Codex con `gpt-6-luna`):

- Claude: un `Write` aprobado creó el archivo.
- Claude: un `Bash` rechazado no tuvo efecto y llevó el aviso de sin sandbox.
- Claude: con `node long.cjs` aprobado, Cancelar cortó el turno en ~1 s, mató el `node` y su hijo desacoplado, y la sesión siguió respondiendo.
- Tras un reinicio de Rascal a mitad de sesión, `reconcile` liberó el intento y **Reanudar** conservó el contexto.
- La primera cancelación, sin shell persistente previo en la foto, usó el respaldo (cerrar y reanudar), y también conservó el contexto.
- Codex: abrir y un turno funcionan igual que antes.
- Tests: 5 nuevos en `adapter::tests`.

## 2. Capa de intentos (worktree por intento)

**Qué hay.** Las herramientas parecidas convergen en el mismo patrón: un worktree y una rama por tarea o sesión. Es el caso de Orca, Emdash, Superset/Paradev, Parallel Code, Agent Orchestrator y Code Bar. Lo que no anuncian es la detención confirmada, el registro de procesos escapados ni la evidencia obligatoria antes de cerrar. Esa es la diferencia de Rascal y conviene no diluirla.

**Propuesta.** Cerrar los pendientes del spike 4 en una sola capa:
- Un worktree por intento, con el registro (`ledger`) junto al intento.
- El bloqueo persistido del worktree se mantiene mientras la detención no esté confirmada.
- `ledger::reconcile` de todos los intentos al arrancar.
- Guardar el id de hilo (Codex) o de sesión (Claude) para reanudar tras reiniciar Rascal.

## 3. Permisos de Claude en Windows: no hay sandbox del sistema

**Qué hay.** La documentación oficial dice que el sandbox de Claude Code funciona en macOS, Linux y WSL2, no en Windows nativo. Sin sandbox disponible, los comandos corren sin aislamiento, salvo que `sandbox.failIfUnavailable` haga fallar el arranque. El Sandbox Runtime (`srt`) de código abierto publicó una alfa para Windows en octubre de 2026, según un artículo de terceros. Una prueba del 3 de diciembre con Claude Code 2.1.334 seguía sin sandbox en Windows nativo.

Es distinto de Codex, que en Windows usa MXC y deja dentro del Job los comandos sin permisos ampliados (spike 4, hallazgo 2). OpenAI explicó por qué descartó AppContainer: aísla bien, pero solo para una clase de cargas mucho más estrecha que la de un agente que trabaja como un desarrollador. En Rust existen `rappct` y `landstrip` (AppContainer/LPAC), pero con limitaciones conocidas en PowerShell y en la red.

**Propuesta.**
- En v0.1, Claude en Windows con `--permission-mode default`: cada uso de Bash o PowerShell pasa por Rascal, y la tarjeta de aprobación avisa que el comando correrá **sin sandbox**. No ofrecer `acceptEdits`, `auto` ni `bypassPermissions` en Windows.
- Evaluar `--restricted`, que según `claude --help` limita las herramientas de archivos a las carpetas de trabajo y rechaza `bypassPermissions`.
- Seguir el Job y el rastreo de descendientes como única red de procesos. En el spike 5, los comandos de Claude quedaron dentro del Job y `interrupt` los terminó (SPIKE-05, hallazgos 5 y 6).
- Revisar `srt` para Windows cuando salga de alfa. No construir un sandbox propio con AppContainer.

## 4. Aislar la configuración del usuario al lanzar agentes

**Qué se vio en el spike 5.** Lanzado desde Rascal, `claude -p` cargó seis hooks `SessionStart` y todos los comandos/skills de los plugins del usuario. También heredaba unas 35 variables `CLAUDE_*`/`ANTHROPIC_*` de la sesión que lo lanzó, incluida `ANTHROPIC_BASE_URL`. Codex tenía el mismo problema con los MCP de plugins (spike 4, hallazgo 7).

**Propuesta.**
- Ya hecho en `claude.rs`: quitar todas las `CLAUDE*`/`ANTHROPIC*` y usar `--strict-mcp-config`.
- Decidir por proyecto qué configuración carga el agente. Hay tres opciones: perfil limpio (`--setting-sources project,local` o `--safe-mode`), perfil del usuario o perfil del proyecto. Por defecto, perfil limpio más lo que el repo traiga en `.claude/`, para que el agente trabaje igual que el humano en ese proyecto, pero sin hooks personales que ensucien los eventos.

## 5. Puerta de calidad antes de cerrar un turno

**Qué hay.** Los hooks de Claude Code incluyen `Stop`, que se dispara cuando Claude termina de responder. `Stop` puede bloquear: con código de salida 2, el agente no se detiene y sigue la conversación. `PermissionRequest` puede devolver `allow`/`deny` con `updatedInput`. Las `Notification` solo producen efectos secundarios.

**Propuesta.** Conectar `required_checks` de la tarea (Blueprint §5.1) con un hook `Stop` que Rascal inyecta en el worktree del intento. Si los checks fallan, el hook devuelve el resultado al agente para que corrija, con un límite de reintentos. Es el "ciclo de reparación" de Blueprint §8.4 sin automatismos externos. Codex no tiene equivalente directo: allí Rascal ejecuta los checks y abre otro turno.

## 6. Avisos al teléfono con ntfy y Tailscale

**Qué hay.** ntfy es un servicio de notificaciones push autoalojable con app para Android/iOS. Hay guías para servirlo solo dentro de la red Tailscale. En Android no necesita Firebase; en iOS, el push instantáneo pasa por un relé externo. Conviene cerrar los temas con usuarios y ACL. No encontré un flujo de aprobación remota ya hecho: habría que construir la respuesta.

**Propuesta.** Como primer paso del Mobile Companion (VISION §K), publicar en ntfy, desde el nodo Linux, los eventos que ya define Blueprint §4.4: terminado, bloqueado, aprobación pendiente, test fallido. Solo avisos, sin contenido sensible (id de tarea y estado). Las aprobaciones remotas siguen en la API `axum` sobre Tailscale de ADR-007, con su propia autenticación.

## 7. Spike 6 revisado: navegador para QA

**Qué hay.** Microsoft publica `@playwright/cli` y lo recomienda para agentes de código por gastar menos tokens que Playwright MCP. Las cifras varían según la fuente. `agent-browser` (Rust, CDP) incluye comparación de capturas con una carpeta base. Varias fuentes recuerdan que estos controladores informan que la acción se ejecutó, no que la app esté bien: el veredicto necesita aserciones de Playwright Test u otra herramienta.

**Propuesta.** Dividir el spike 6:
1. Rascal lanza Playwright con perfil persistente para referencias, como ya estaba previsto.
2. El agente usa `@playwright/cli` dentro del worktree para comprobar su propio trabajo.
3. La evidencia que cierra una tarea sale de tests de Playwright y capturas guardadas como artefactos, nunca de lo que diga el agente (principio 5 del Blueprint).

## 8. Telemetría

**Qué hay.** Las convenciones GenAI de OpenTelemetry definen spans de agente y de framework, todavía en estado *Development*; las versiones nuevas se activan con `OTEL_SEMCONV_STABILITY_OPT_IN=gen_ai_latest_experimental`. Claude Code documenta su exportación de métricas y eventos por OpenTelemetry (página *Monitoring*). No confirmé si emite spans con estas convenciones.

**Propuesta.** No instrumentar a mano lo que los agentes ya exportan. Apuntar la telemetría de cada intento a un colector OTLP local que Rascal levanta bajo demanda, y etiquetarla con `task_id`/`attempt_id` para tener coste, tokens y tiempos por tarea. Mientras tanto, guardar `total_cost_usd` y `duration_ms` del mensaje `result` de Claude, y `account/rateLimits/updated` de Codex.

## 9. Varios agentes con el mismo prompt

**Qué hay.** Orca ofrece mandar un mismo prompt a cinco agentes, cada uno en su worktree, y fusionar el mejor resultado.

**Propuesta.** Encaja con el modelo de intentos (varios intentos por tarea) y con la revisión por un agente distinto (Blueprint §5.4). Hacerlo solo cuando la capa de intentos y la puerta de calidad existan, porque comparar resultados sin evidencia determinista es elegir a ojo.

## Fuentes

- ACP: [Zed, ACP progress report](https://zed.dev/blog/acp-progress-report), [Codex en Zed](https://zed.dev/blog/codex-is-live-in-zed), [claude-agent-acp](https://docsearch.algolia.com/mcp/docs/repo/agentclientprotocol/claude-agent-acp), [codex-acp](https://docsearch.algolia.com/mcp/docs/repo/zed-industries/codex-acp), [AI SDK y ACP](https://ai-sdk.dev/providers/ai-sdk-harnesses/acp), [Vercel changelog](https://vercel.com/changelog/use-acp-compatible-harnesses-with-the-ai-sdk-harness-layer), [guía de terceros sobre ACP](https://www.morphllm.com/agent-client-protocol)
- Herramientas paralelas: [Orca](https://raw.githubusercontent.com/stablyai/orca/HEAD/README.md), [Emdash](https://github.com/michabbb/emdash), [Superset](https://raw.githubusercontent.com/superset-sh/superset/main/README.md), [Parallel Code](https://raw.githubusercontent.com/johannesjo/parallel-code/main/README.md), [Agent Orchestrator](https://github.com/Untrivial-ai/agent-orchestrator/wiki), [Code Bar](https://github.com/For-Tr/Code-Bar)
- Sandbox: [Claude Code sandboxing](https://code.claude.com/docs/en/sandboxing), [petición de sandbox nativo en Windows](https://github.com/anthropics/claude-code/issues/46740), [srt alfa para Windows](https://labmemo.com/claude-code-sandbox-runtime-srt-windows-alpha-2026-10/), [prueba en Windows nativo, dic. 2026](https://dev.classmethod.jp/en/articles/claude-code-strict-sandbox-native-windows/), [OpenAI, sandbox de Codex para Windows](https://openai.com/index/building-codex-windows-sandbox/), [rappct](https://docs.rs/crate/rappct/latest/source/CLAUDE.md), [landstrip](https://docs.rs/crate/landstrip/0.14.7/source/src/windows.rs)
- Hooks y SDK: [Hooks reference](https://code.claude.com/docs/en/hooks), [Agent SDK: aprobaciones](https://code.claude.com/docs/en/agent-sdk/user-input), [Monitoring](https://code.claude.com/docs/en/monitoring-usage), código del SDK Python (`_internal/query.py`, `transport/subprocess_cli.py`) en [claude-agent-sdk-python](https://github.com/anthropics/claude-agent-sdk-python)
- Notificaciones: [ntfy en el teléfono](https://docs.ntfy.sh/subscribe/phone), [configuración de ntfy](https://docs.ntfy.sh/config/), [Claude Code + Tailscale + ntfy](https://dev.to/felipeelias/perfect-claude-code-notifications-setup-with-tailscale-and-ntfy-1ii1), [Hermes sobre ntfy](https://hermes-agent.nousresearch.com/docs/user-guide/messaging/ntfy)
- Navegador y QA: [Playwright CLI](https://raw.githubusercontent.com/microsoft/playwright-cli/main/README.md), [CLI vs MCP](https://betterstack.com/community/guides/ai/playwright-cli-vs-mcp-browser/), [Argos sobre pruebas visuales](https://argos-ci.com/blog/playwright-mcp-visual-testing), [Chrome DevTools MCP vs agent-browser](https://alexandrubagu.github.io/blog/chrome-devtools-mcp-vs-agent-browser.html)
- Telemetría: [OTel GenAI agent spans](https://opentelemetry.io/docs/specs/semconv/gen-ai/gen-ai-agent-spans/index.md), [Datadog sobre OTel](https://docs.datadoghq.com/es/llm_observability/instrument/otel_instrumentation/)
