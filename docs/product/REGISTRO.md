# Registro de decisiones y viabilidad

## Decisiones aceptadas

| Decisión | Referencia |
| --- | --- |
| Un agente integrado en v0.1. Codex primero por disponibilidad y costo | [ADR-001](ADR-001.md) |
| SQLite oficial y Markdown generado por proyecto | [ADR-002](ADR-002.md) |
| Worktree por tarea. Integración en el flujo habitual de Git | [ADR-003](ADR-003.md) |
| Solo modo protegido, con aprobación puntual en Rascal | [ADR-004](ADR-004.md) |
| Navegador y servicio local en Windows. Rascal gestiona agente, check y logs | [ADR-005](ADR-005.md) |
| Check obligatorio sobre los cambios revisados y aprobación humana | [ADR-006](ADR-006.md) |
| Averyn como piloto, con el mismo flujo para otros repositorios Git locales | [Brief](BRIEF.md) |
| Ahorrar al menos dos pasos manuales en dos de tres tareas | [Protocolo del piloto](#protocolo-del-piloto) |

## Propuestas y preguntas abiertas

- Elegir versión de Node.js LTS y driver SQLite, y confirmar el lanzador de procesos en Windows. React es una propuesta para la UI. Resolver con S2 y S4.
- Para Averyn, seleccionar el comando obligatorio ya disponible y confirmar qué preparación necesita en un worktree nuevo. Si un E2E necesita servicios, arrancarlos con el flujo habitual o escoger otro check representativo para el piloto.
- Fijar la ubicación y el formato del Markdown generado, los límites de logs y los valores por defecto de timeout durante la implementación. `docs/rascal-tasks.md` es el destino propuesto.
- Mantener una ejecución activa y no reanudar automáticamente tras reiniciar el servicio son decisiones de implementación propuestas para reducir el alcance.
- Evaluación posterior. El usuario prevé Claude Pro y OpenCode gratuito, Go o modelos económicos por API. Claude Agent SDK documenta autenticación por API y restricciones para ofrecer login o cuotas de claude.ai en productos de terceros sin aprobación previa. La posibilidad concreta de integrar Claude Pro para este uso personal queda **NO VERIFICADA**. OpenCode documenta un SDK, modelos gratuitos a través de OpenCode y el plan Go. Validar autenticación, permisos, eventos, cancelación y costo con la combinación concreta antes de elegir. Claude puede seguir en su herramienta oficial mientras se verifica. [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview) · [SDK de OpenCode](https://opencode.ai/docs/build/sdk/) · [Modelos de OpenCode](https://opencode.ai/docs/console/models/) · [OpenCode Go](https://opencode.ai/docs/console/go/)

## Pruebas de viabilidad

Las capacidades de las fuentes citadas están documentadas. Los resultados experimentales disponibles se detallan abajo. El resto de las capacidades sigue **NO VERIFICADO**. Registrar fecha, versión exacta de Windows, Git, Codex y runtime cuando aplique, configuración de permiso, pasos, resultado y evidencia sin secretos.

### S1 · Codex local con suscripción y aprobaciones

Prioridad inmediata mientras la suscripción esté activa. Con Git y Codex disponibles en Windows, usar la autenticación oficial y abrir App Server local. En un repo de prueba, completar un cambio inocuo y observar los eventos estructurados y el estado final. Solicitar una acción inocua sobre un archivo descartable fuera del worktree y repetir para rechazo y aprobación puntual. Cancelar una ejecución activa y otra en espera de permiso.

Éxito si la cuenta ejecuta el turno sin facturación API adicional, se observa estado final distinguible, el rechazo deja intacto el archivo, la aprobación actúa solo en su alcance, una operación nueva que lo requiera vuelve a pedir permiso y la cancelación detiene el trabajo. Ante fallo, mantener el modo bloqueado o usar ejecución externa y revisión local temporal. El fallback no valida el ciclo integrado. [App Server](https://learn.chatgpt.com/docs/app-server) · [Autenticación](https://learn.chatgpt.com/docs/auth)

### S2 · Procesos y recuperación en Windows

Lanzar un comando de prueba que emita stdout y stderr y cree un proceso hijo. Probar timeout, cancelación y caída del servicio. Repetir con rutas con espacios y el lanzador requerido por el check de Averyn. Validar que el reinicio conserva las asociaciones entre intentos, logs y worktree.

Éxito si no quedan procesos de prueba activos, se registra el estado correcto y los intentos interrumpidos no se duplican. Si falla la terminación ordinaria, probar contención con Job Objects. Bloquear nuevos intentos del worktree hasta confirmar la limpieza. [Procesos hijos de Node.js](https://nodejs.org/api/child_process.html) · [Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)

### S3 · Git, check y huella

Crear un worktree con cambios sin commit en el checkout principal. Probar un archivo nuevo, un borrado y un binario. Ejecutar el check elegido de Averyn en un worktree preparado. Cambiar un archivo revisable durante y después de la prueba. Repetir el flujo con otro repo de prueba.

Éxito si Git conserva el checkout principal, la revisión y huella incluyen todo cambio revisable y un cambio posterior invalida el resultado. Si el check de Averyn depende de pasos de preparación, documentarlos y repetir. Si queda un estado de Git sin representación fiable, bloquear el cierre de ese caso. [Git worktree](https://git-scm.com/docs/git-worktree)

### S4 · Frontera local y datos

Probar la interfaz autorizada y una página de otro origen contra el servicio. Verificar que esta última no pueda arrancar procesos ni suscribirse a eventos protegidos. Simular un reinicio al cerrar la tarea y antes de actualizar el Markdown. Confirmar que el runtime y el driver elegidos funcionan en Windows.

Éxito si el servicio solo escucha en loopback, rechaza acciones ajenas a su UI, guarda un solo cierre y reanuda la exportación pendiente sin sobrescribir cambios externos. Una prueba fallida de autorización bloquea el arranque de comandos hasta corregir la frontera local.

## Resultados observados en Windows

Prueba del 20 de noviembre de 2026 con Windows 11 build 26200.9974, Codex CLI 0.171.0, Node.js 24.21.0 y Git 2.51.2.windows.1. Se usaron repositorios y procesos de prueba. MXC se seleccionó para el proceso de prueba mediante una opción de arranque.

| Prueba | Resultado |
| --- | --- |
| S1 · Inicio y autenticación | App Server arrancó por stdio y devolvió cuenta `chatgpt`. El proceso se ejecutó sin las variables de clave de API de OpenAI y Codex. |
| S1 · Sandbox y ejecución | El sandbox predeterminado devolvió `updateRequired`. MXC devolvió `ready`. Codex editó el archivo previsto y emitió eventos estructurados y estado `completed`. |
| S1 · Aprobaciones | Se recibió `item/commandExecution/requestApproval` para un comando que modificaba un archivo desechable fuera del repo. El envío de `decline` dejó el archivo intacto. El envío de `accept` permitió el cambio. Un tercer turno volvió a solicitar permiso. Al cancelarlo mientras esperaba, terminó `interrupted` y el archivo quedó intacto. Una segunda prueba en el mismo hilo confirmó que la misma acción volvió a pedir permiso después de `accept`. Responder `cancel` dejó el archivo intacto y terminó el turno como `interrupted`. |
| S1 · Cancelación de un comando activo | En tres intentos, `turn/interrupt` devolvió un turno `interrupted` y el proceso Node de la prueba seguía vivo tras cinco segundos. En un intento se detuvo el PID de prueba directamente. En los otros dos, el proceso dejó de existir tras cerrar App Server y no produjo el marcador final. |
| S2 · Procesos propios | En la prueba de un comando iniciado por Node.js, se capturaron stdout y stderr y se detuvo el árbol de prueba completo. La prueba de App Server y la recuperación del bloqueo se detallan abajo. |
| S3 · Git | En un repo de prueba, crear un worktree preservó un cambio local del checkout principal. `git status` detectó el archivo nuevo, el borrado y el binario sin staging. Quedan el algoritmo de huella verificable y el check de Averyn. |
| S4 · SQLite | `node:sqlite` abrió una base en memoria y revirtió una transacción. Quedan la persistencia en disco, las pruebas de caída y la frontera HTTP local. |

**S1 sigue parcialmente verificado.** Separar el estado del turno de la confirmación de que el trabajo se detuvo. Para v0.1, probar un App Server por intento. Al cancelar, pedir la interrupción, cerrar el servidor y comprobar la detención antes de liberar el worktree. La prueba cerró stdin del servidor. La siguiente prueba de S2 comprobó un Job Object como mecanismo candidato de supervisión.

La lista `availableDecisions` observada incluía `accept` y `cancel`, además de una opción para ampliar la política. El servidor aceptó `decline` en la prueba aunque la lista no la ofrecía. Mostrar solo decisiones ofrecidas, con `cancel` como forma de abandonar una solicitud cuando corresponda. Quedan por probar las aprobaciones de archivos. La prueba de comandos con permisos ampliados figura en el seguimiento de S2. [Preparación del sandbox y aprobaciones de App Server](https://learn.chatgpt.com/docs/app-server) · [Compatibilidad de MXC](https://learn.chatgpt.com/docs/windows/windows-sandbox#mxc-compatibility)

### S2 · Cancelación y recuperación del worktree

Prueba en Windows con Codex CLI 0.171.0, MXC y un App Server por intento. Cada intento usó una rama y un worktree descartables. Codex ejecutó un comando Node que lanzó otro Node. Ambos esperarían 90 segundos antes de permitir un marcador final. Se comprobó su presencia desde Windows y el cierre se verificó independientemente del evento de Codex. El prototipo guardó el bloqueo en SQLite y otra instancia lo leyó después de la interrupción.

| Escenario | Observación |
| --- | --- |
| Cancelación con los dos procesos activos | `turn/interrupt` devolvió `interrupted` y ambos seguían vivos. Tras cerrar stdin de App Server, la segunda instancia aún vio el worktree bloqueado. El bloqueo se liberó después de confirmar la salida del servidor y de los dos procesos. |
| Caída forzada de App Server | Una segunda instancia leyó el bloqueo persistido. El worktree se liberó tras observar que los procesos de prueba habían salido. |
| App Server dentro de un Job Object | Windows confirmó la pertenencia de ambos procesos de prueba al Job Object. Tras la caída de App Server, la segunda instancia volvió a ver el bloqueo antes de la limpieza. Se comprobó que el Job Object terminó con cero procesos activos. |
| Caída del proceso dueño del Job Object | Con `KILL_ON_JOB_CLOSE`, salieron App Server y los dos procesos. El worktree solo se liberó tras verificar la salida. |

Ningún comando dejó el marcador final ni necesitó detener PIDs de forma manual. **Pasa para estos escenarios con comandos protegidos en MXC.** La detección independiente usó identificadores del comando de prueba. Para producción, la propuesta es asignar App Server a un Job Object antes de iniciar el turno y comprobar que el grupo esté vacío. Mantener el bloqueo si el estado es incierto. Las pruebas posteriores de un comando aprobado y del reinicio del servicio se detallan abajo. El spike no instaló un supervisor en Windows. [Job Objects de Windows](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)

#### Seguimiento · Permisos ampliados y reinicio del servicio

- **Comando con aprobación puntual.** El prototipo respondió `accept` a una sola solicitud, tras verificar que correspondía al comando descartable. Windows confirmó que el comando y su hijo pertenecían al mismo Job Object que App Server. Tras detener App Server a la fuerza, el Job Object llegó a cero procesos y el worktree se liberó.
- **Reinicio del servicio con trabajo activo.** Antes de la caída, una segunda instancia observó los dos procesos de prueba y el bloqueo. Se terminó por la fuerza el proceso Node que coordinaba el intento. Una instancia nueva leyó el estado `running` de SQLite, lo registró como `interrupted` y conservó el bloqueo hasta verificar la salida de App Server, el supervisor y ambos procesos. Después liberó el worktree sin relanzar el trabajo. El marcador de fin natural no apareció.
- **Corrección de medición.** El primer observador buscaba el identificador del intento en la línea de comandos y podía contarse a sí mismo. Se corrigió el filtro para identificar solo los dos ejecutables de prueba y se repitió el reinicio de extremo a extremo. La prueba independiente de pertenencia al Job Object usó las APIs de Windows.
- **Corrección (Spike 4, 2026-11-21).** Con el cliente Rust, el comando aprobado con permisos ampliados **no** quedó en el Job Object. `pwsh` y sus hijos aparecían como descendientes de `codex.exe` y sobrevivieron a `TerminateJobObject`. Los comandos dentro del sandbox sí quedaron en el Job. S2 lanzaba App Server desde Node y asignaba el Job después, así que pudo medir otro caso. La causa no está confirmada. Rascal rastrea ahora los descendientes fuera del Job y los termina al cerrar. Detalle en [SPIKE-04](../spikes/SPIKE-04.md).

**S2 pasa en los casos ensayados.** El candidato para la v0.1 es un App Server y un Job Object por intento, con `KILL_ON_JOB_CLOSE`, y un registro duradero de bloqueo antes de iniciar el turno. Al reiniciar, reconciliar el intento sin relanzarlo y mantener el bloqueo si falta evidencia de que cesó el trabajo. La prueba representa un comando aprobado y sus descendientes. La detección de procesos de prueba y la recuperación fueron prototipos. Falta implementar y probar su equivalente general en Rascal. Tras la corrección del Spike 4, el Job Object no basta para comandos con permisos ampliados. La detención confirmada exige además que ningún descendiente rastreado fuera del Job siga vivo.

## Riesgos y exclusiones

- **Vencimiento de Codex.** Ejecutar S1 primero. Si el acceso termina durante el piloto, registrar las comparaciones incompletas y retomar con acceso verificado.
- **Aprobaciones que amplían el alcance o procesos que persisten.** Los comandos con permisos ampliados escapan del Job Object (Spike 4). Decisión para la v0.1: permitirlos con rastreo de descendientes, aviso al aprobar y bloqueo del worktree si no se confirma la detención.
- **Diferencias entre lo revisado y lo probado.** Comparar huellas al iniciar y terminar el check y antes de cerrar. Usar S3 para los casos límite.
- **Markdown desactualizado.** Mostrar exportación pendiente y reintentar desde SQLite. Los cambios externos bloquean la sustitución automática.
- **Aplazado.** Claude y OpenCode, paralelo, dependencias automáticas, handoff, acceso completo, PTY, servicios, merge/push, sincronización Markdown, empaquetado Tauri, QA visual o asistido y acceso remoto.

### Validación del flujo implementado

- En un repositorio descartable, la API registró el proyecto y la tarea, Codex editó el worktree y Rascal conservó intacto el checkout principal. El cierre exigió un check aprobado y la aprobación final. Cambiar el diff o la configuración del check invalidó la evidencia previa. SQLite y el Markdown reflejaron el cierre.
- En otras ejecuciones con Codex real, la cancelación desde Rascal detuvo un comando activo. Una prueba de aprobación puntual y caída del servicio recuperó el bloqueo desde SQLite, detuvo el proceso y conservó el intento como interrumpido sin relanzarlo.
- Se comprobó desde el navegador el registro de proyectos y la apertura del formulario de tareas. Las pruebas automatizadas cubren huellas de Git, exportación en conflicto y exclusión de ejecuciones simultáneas.
- La implementación usa Node.js 24, SQLite integrado en Node y una interfaz HTML, CSS y JavaScript. El piloto con Averyn y la medición de pasos siguen pendientes.

## Protocolo del piloto

1. Elegir tres pares comparables de tareas con cambios, revisión y un check ejecutable. Medir el flujo habitual y Rascal con los mismos límites, desde el lanzamiento hasta el cierre revisado. La integración Git queda después de ese límite en ambos recorridos.
2. Registrar cada cambio entre herramientas, traspaso manual de datos por copia y actualización manual de estado. Contar cada interacción una vez bajo su propósito principal. Conservar las notas de cada recorrido para poder revisar el conteo.
3. Registrar por par el total habitual, el total en Rascal y la diferencia. En Rascal guardar IDs de tarea, revisión comprobada, check aprobado y aprobación humana. El piloto pasa si ahorra dos pasos o más en dos pares y los tres recorridos de Rascal completan el ciclo integrado con evidencia.
