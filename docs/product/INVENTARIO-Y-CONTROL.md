# Inventario real de Rascal y vía para que Claude maneje la herramienta

Fecha: 2026-12-19. Escrito a partir del código y de las pruebas, no de la visión. Cada pieza dice cómo está comprobada. Sirve para elegir mejoras que diferencien a Rascal de usar Claude Code solo.

## 1. Qué hay y qué funciona de verdad

Leyenda de la columna **Prueba**: *e2e* = lo recorre `pnpm e2e` con la app real y un Claude simulado; *real* = probado a mano con Claude real o en el piloto ABIS; *unit* = tests de Rust o `pnpm test:ui`; *a mano* = visto en la app, sin prueba automática.

### Proyectos y espacio de trabajo

| Pieza | Qué hace hoy | Prueba |
|---|---|---|
| Registro de proyectos | Alta desde la barra: valida que sea la raíz de un repo con commits, rechaza duplicados por rutas equivalentes y worktrees. Selector con la rama actual. Baja. | e2e, unit |
| Terminales | PTY reales (ConPTY). El shell sobrevive a recargar la ventana: búfer circular y reconexión sin huecos. Shell por proyecto. | unit, a mano |
| Servicios | Dev servers y APIs del proyecto en Job Objects: arrancar, parar (confirma que no queda ningún proceso), logs, límite de vida opcional. Si Rascal cae, Windows los mata. | unit, e2e (ajustes), real (ABIS) |
| Dock | Paneles acoplables con dockview: arrastrar, colapsar a rail, enfoque, flotante, espacios guardados, layout persistido con recuperación si se corrompe. | a mano |
| Abrir en VS Code | Proyecto o worktree del intento, sin `cmd.exe`. | e2e (editor simulado) |
| Avisos de escritorio | Aprobación pendiente, turno terminado o fallido, check terminado. Solo con la ventana en segundo plano. | e2e (registro de avisos) |

### Tareas, intentos y cierre (el núcleo diferencial que ya existe)

| Pieza | Qué hace hoy | Prueba |
|---|---|---|
| Tareas | Clave estable (`RAS-3`), título, criterio de aceptación. El estado **se deriva** de los intentos, no se edita a mano. | e2e, unit |
| Roadmap | `docs/rascal-tasks.md` exportado con escritura segura. Si alguien lo edita fuera, Rascal detecta el conflicto, bloquea agentes y no pisa nada. | e2e |
| Intentos | Un worktree y una rama `rascal/<intento>` por intento, bloqueo en SQLite, reconciliación al arrancar, reanudar la sesión tras reiniciar. | unit, e2e, real |
| Revisión | Diff por archivo (unificado o lado a lado) con huella: lo aprobado es exactamente lo revisado. | e2e, real |
| Check obligatorio | Un comando por proyecto (tests, build). Corre en el worktree dentro de un Job Object. Sin check vigente no se puede aprobar. | e2e, real |
| Cierre e integración | Al aprobar, commit de lo revisado en la rama del intento. «Integrar» hace merge en la rama actual; si hay conflicto o cambios locales, no toca nada. | e2e, real |

### Agente (Claude Code)

| Pieza | Qué hace hoy | Prueba |
|---|---|---|
| Sesión | `claude -p` con stream-json en los dos sentidos, contenida en un Job Object con rastreo de procesos escapados. | unit, real |
| Permisos | Cada permiso que pide Claude llega al panel (aprobar o rechazar). Modos: Manual, Editar sin preguntar, Plan, Automático, Acceso completo con confirmación. | e2e, real |
| Modelo y esfuerzo | Catálogo de la cuenta sin gastar uso, cambio en caliente, validación antes de enviar, esfuerzo compatible con el modelo. | e2e, unit, a mano |
| Compositor | Empezar escribiendo (crea el intento), adjuntar archivos o los cambios, cola mientras trabaja, atajos. | e2e (parcial), a mano |
| Cuenta y uso | Límites de 5 h y semanal, contexto y coste por turno. | real |
| Perfil aislado | Por defecto, solo la configuración del proyecto (`--setting-sources project,local`) y **sin MCP** (`--strict-mcp-config`). | unit |
| Respuestas | Markdown GFM sin HTML crudo; los enlaces no navegan. | e2e |

### Lo que no funciona o falta

- **Una sesión de agente por proyecto.** No hay dos agentes a la vez en el mismo repo, aunque cada intento tenga su worktree (PILOTO-ABIS, hallazgo 2).
- **Claude no ve Rascal.** No puede leer tareas, lanzar el check, mirar logs de servicios ni crear tareas: solo ve archivos y shell del worktree. Las solicitudes de MCP y de hooks que manda la CLI se responden con error (`claude.rs`, «solicitud de control que Rascal no atiende»).
- **Nada se registra como acción repetible.** Lo que haces en terminales, servicios o paneles no queda en ningún sitio aprovechable. Lo que hace Claude solo se ve en la conversación.
- **MCP del usuario apagado** en el perfil aislado. El chip «Sin MCP» solo informa.
- **Codex en pausa:** soportado pero con su modelo roto en la cuenta.
- **Design:** marcadores hasta el spike 6.
- **Cola y adjuntos:** sin prueba automática del envío desde la cola. Los adjuntos son rutas, no contenido.

## 2. Comprobado: Claude puede usar herramientas de Rascal y Rascal puede ver lo que hace Claude

Prueba del 2026-12-19 con Claude Code 2.1.353 y `--model haiku` (un turno). Guion de la prueba: un proceso que hace de Rascal.

1. Se lanza `claude -p` con `--mcp-config '{"mcpServers":{"rascal":{"type":"sdk","name":"rascal"}}}'` además de `--strict-mcp-config`.
2. En `initialize` se manda `sdkMcpServers: ["rascal"]` y `hooks: {PostToolUse: [...], UserPromptSubmit: [...]}`.
3. La CLI habla MCP **a través del canal de control**: `control_request` con `subtype: "mcp_message"` (`initialize`, `tools/list`, `tools/call`) y Rascal responde con `mcp_response`. En `system/init` aparece `mcp_servers: [{name: "rascal", status: "connected", source: "sdk"}]`.
4. Claude llamó a `mcp__rascal__list_tasks`, recibió la lista que devolvió el anfitrión y respondió con el número correcto.
5. Cada uso de herramienta llegó como `hook_callback` (`PostToolUse`, con `tool_name` y `tool_input`), igual que cada mensaje del usuario (`UserPromptSubmit`).

Consecuencias:

- **No hace falta un servidor MCP aparte**, ni puertos, ni procesos: las herramientas viven dentro de Rascal y responden con su estado real (SQLite, Job Objects, PTY).
- **Es compatible con el perfil aislado:** `--strict-mcp-config` sigue bloqueando los MCP del usuario. Solo entra el de Rascal.
- **Los permisos siguen pasando por Rascal:** una herramienta de Rascal que no esté en `--allowedTools` pide permiso por el mismo camino que `Bash` o `Edit` (el panel ya lo resuelve).
- **Los hooks dan el registro de acciones de Claude** sin leer la conversación: herramienta, entrada, resultado y momento.

Pendiente de comprobar: que el hook `Stop` pueda bloquear el final del turno (para la puerta de calidad, punto 3.3).

## 3. Mejoras que serían diferenciales, en orden

El criterio para llamarlas diferenciales: Claude Code solo no puede hacerlas, porque no tiene el estado que tiene Rascal (tareas, intentos, checks, servicios, terminales, aprobaciones).

### 3.1 Bus de órdenes único (habilitador)

Cada acción de Rascal se declara una vez como orden tipada: nombre, parámetros, si solo lee o cambia algo, y si exige confirmación humana. La UI, la paleta de órdenes, el MCP de Rascal y el grabador usan ese mismo registro. Hoy esas acciones son ~50 comandos Tauri sueltos (`lib.rs`). Sin este paso, cada vía (UI, Claude, grabación) se escribe tres veces y se desincroniza.

### 3.2 Rascal como herramienta de Claude (MCP en proceso)

**Hecho para tareas (2026-12-19):** `rascal_core::host` sirve el MCP y `src-tauri/src/task_tools.rs` las herramientas `tasks_list`, `task_get`, `task_create`, `task_update`, `task_set_state` y `task_start`. Probado con la CLI real (`--example claude_tools`) y en `pnpm e2e`. Queda el resto del lote (checks, servicios, terminales).

Primer lote, de menor a mayor riesgo:

| Herramienta | Clase |
|---|---|
| `tasks_list`, `task_get`, `attempt_status`, `check_status`, `service_list`, `service_logs`, `terminal_read` | Lectura: sin permiso |
| `task_create`, `task_update` (título, criterio) | Escritura reversible: permiso según el modo |
| `check_run`, `service_start`, `service_stop` | Ejecución: permiso según el modo |
| `notify_user` (pedir decisión o avisar) | Comunicación |

Fuera del alcance de Claude, siempre humanas: aprobar y cerrar, integrar en la rama, borrar proyectos, acceso completo. Así Claude puede preparar todo, pero lo que se queda en `main` lo decide el usuario.

Lo que se gana:

- Puedes decir «registra como tareas lo que falta de este archivo».
- Claude puede mirar el log del backend cuando un test de integración falla.
- Claude puede lanzar el check antes de decir «listo».

### 3.3 Puerta de calidad en el turno

Con el hook `Stop` (por comprobar), Rascal no deja cerrar un turno que tocó archivos sin un check vigente. En lugar de cerrarlo, le devuelve a Claude la salida del check. Es la MEJORAS §5. Hoy el check existe, pero depende de que el usuario lo lance.

### 3.4 Registrar acciones manuales y convertirlas en automatizaciones

Lo más diferencial y lo más trabajoso. Tres fuentes:

1. **Acciones en la UI:** salen del bus de órdenes (3.1). Por ejemplo, arrancar servicio X, correr check, abrir el worktree.
2. **Comandos en las terminales de Rascal:** el shell integration con marcas OSC 633 da comando, carpeta, código de salida y duración por comando. Rascal ya controla el arranque del shell (`shell.rs`), así que puede inyectarlo sin tocar el perfil del usuario.
3. **Acciones de Claude:** llegan por los hooks (sección 2).

Con eso, «Grabar» produce una **receta**: pasos parametrizados (`{rama}`, `{servicio}`) que se pueden:

- **Reproducir sin IA:** pasos deterministas, gratis y repetibles, por ejemplo «levantar entorno: db, backend, migraciones, seed».
- **Dar a Claude como skill del proyecto** (`.claude/skills/<receta>/SKILL.md`), para que la use o la adapte cuando haga falta juicio.
- **Disparar** al abrir un intento, al fallar el check o cuando un servicio cae.

Propuesta de valor: Rascal aprende de lo que haces a mano y lo convierte en algo que Claude o la máquina repiten. Claude Code solo no ve tus terminales ni tus clics.

### 3.5 Dos agentes por proyecto

Cada intento ya tiene su worktree. Falta que haya una sesión por intento, no por proyecto. Habilita la revisión cruzada (un agente implementa y otro revisa contra el criterio de la tarea) y el trabajo en paralelo sobre tareas distintas. Es el hallazgo crítico pendiente del piloto.

## 4. Orden recomendado

1. **Bus de órdenes:** solo las órdenes que necesita el primer lote MCP.
2. **MCP de Rascal en proceso**, con el lote de lectura y `task_create`/`check_run`. La e2e lo puede probar con el Claude simulado, porque `mcp_message` es solo JSON.
3. **Registro de acciones de Claude por hooks**, visible en el panel como línea de tiempo del intento.
4. **Puerta de calidad con `Stop`**, tras comprobar que bloquea.
5. **Grabación de terminales y UI, y recetas.**
6. **Sesión por intento:** dos agentes.

Los pasos 1–3 son poco código sobre lo que ya existe: el canal de control ya está y la contención y los permisos ya funcionan.
