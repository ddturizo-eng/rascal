# SPEC-001 · Proyectos, tareas y roadmap

## Objetivo

Registrar proyectos Git locales y conservar tareas, estado y evidencia entre aperturas. Publicar el estado en Markdown para consulta y versionado.

## Entradas y salidas

- Proyecto con nombre, ruta local y check obligatorio configurado por el usuario. Validar la raíz Git, que exista un commit base utilizable y que el mismo directorio no esté registrado dos veces bajo rutas equivalentes.
- Tarea con ID estable, título y criterio de aceptación. SQLite guarda su proyecto, estado y referencias a intentos, worktree, checks y cierre.
- Un Markdown generado por proyecto, con destino propuesto `docs/rascal-tasks.md` en el checkout principal. Contiene ID, título y estado. Los logs, credenciales y evidencias privadas quedan fuera del exportado.

## Estados y errores

- Tarea `pendiente → en ejecución → en revisión → cerrada`. Si se cancela, falla o se interrumpe el intento, pasa a `bloqueada` y admite un reintento explícito o revisión de cambios ya disponibles. Las solicitudes de permiso y los checks tienen estado propio.
- Cada cambio visible en el roadmap deja pendiente la exportación en la misma transacción. El cierre guarda también sus referencias de evidencia. Los reintentos regeneran el archivo desde el estado vigente. Serializar exportaciones por proyecto y reemplazar el archivo completo después de escribirlo en un temporal del mismo directorio.
- Ante una ruta inaccesible, archivo ocupado, archivo preexistente ajeno a Rascal o edición externa del exportado, conservar el estado anterior del archivo e informar del problema. En caso de colisión o edición externa, pedir que el usuario resuelva qué hacer con el archivo antes de reintentar.
- La apertura del proyecto consulta estado. Lanzar un agente, un check o una nueva exportación sobre un archivo en conflicto requiere una acción explícita.

## Dependencias

[ADR-002](ADR-002.md), [SPEC-002](SPEC-002.md) y [SPEC-004](SPEC-004.md).

## Aceptación y pruebas

- Registrar dos repositorios con estructuras distintas, crear tareas y comprobar que estado, comandos y exportaciones pertenecen al proyecto correcto.
- Abrir el mismo repo por una ruta equivalente y comprobar que no se duplica el registro.
- Simular un cierre doble, una escritura denegada y una caída entre la escritura del Markdown y la confirmación local. Debe quedar un solo cierre y converger la exportación tras reintentar.
- Colocar un archivo ajeno en el destino y comprobar que la app no lo sobrescribe.

## Implementación (2026-12-18)

Tareas, roadmap exportado y registro de proyectos desde la app. Con esto la spec queda completa salvo lo marcado como fuera de alcance al final.

**Núcleo** (`crates/rascal-core/src/task.rs`, esquema SQLite v3):

- Tabla `tasks` con clave estable por proyecto (`RAS-1`, `AVE-2`: hasta tres letras del id del proyecto y un número), título y criterio de aceptación, ambos obligatorios. Una tarea cerrada no se edita.
- Un intento pertenece a la tarea cuya clave coincide con su campo `task` en el mismo proyecto. Su rama sale de la clave: `rascal/RAS-1-1`.
- **El estado de la tarea se deriva de sus intentos**, no se guarda aparte, así que no puede desincronizarse. Sin intentos queda `pendiente`. Con un intento cerrado queda `cerrada`. Si no, manda el último intento:
  - `creating`, `ready`, `active` o `checking` dan `en ejecución`.
  - `stopped` da `en revisión`.
  - `blocked` o `failed` dan `bloqueada`.
- El reintento explícito es un intento nuevo de la misma tarea. Un intento interrumpido que la reconciliación deja en `stopped` cuenta como `en revisión`: sus cambios se pueden revisar o reintentar.
- Una tarea cerrada no admite intentos nuevos. El cierre de un intento se rechaza, en la misma transacción, si otro intento de la tarea ya cerró: queda **un solo cierre**. La evidencia es la del intento (`closures` y `checks`, SPEC-004).

**Exportación** a `docs/rascal-tasks.md` en el checkout principal:

- Contiene clave, título y estado, sin logs, credenciales ni evidencias. El contenido es determinista (sin fechas). Solo se crea si el proyecto tiene alguna tarea.
- En lugar de una marca de "pendiente" escrita en la misma transacción, la exportación está pendiente siempre que el hash del Markdown vigente difiera del último escrito. Un cambio visible no se puede perder aunque Rascal caiga, y cada pasada regenera desde el estado vigente.
- La escritura sigue este orden:
  1. Anota el hash que va a escribir (`pending_hash`).
  2. Escribe un temporal en la misma carpeta.
  3. Lo renombra encima del destino.
  4. Confirma el hash (`last_hash`).

  Si Rascal cae entre el renombrado y la confirmación, el archivo se reconoce como propio y converge en la siguiente pasada.
- Serializada con un candado. Corre tras crear o editar una tarea y en una pasada cada 2 s, porque el estado cambia con los intentos. Si no hay nada nuevo, no toca el disco.
- Si el destino tiene un hash que no es ni el último ni el pendiente, es un archivo ajeno o se editó fuera:
  - No se toca, y la exportación queda `en conflicto` sin reintentos automáticos.
  - Mientras dure el conflicto, `agent_start` y `check_run` se rechazan con el motivo.
  - El usuario decide en el panel: **Sobrescribir** (pide confirmación) o **Pausar exportación**. Pausar deja el archivo como está y libera agentes y checks; **Reanudar** vuelve a exportar.
- Si la ruta es inaccesible o el archivo está ocupado, la exportación queda `con error` y conserva el archivo anterior. Se reintenta sola y no bloquea agentes.

**App:** comandos `tasks_list`, `task_create`, `task_update` y `tasks_export` (`overwrite`, `pause`, `resume`) en `src-tauri/src/tasks.rs`. El panel **Tareas** (`ui/src/tasks/TasksPanel.tsx`) ofrece:

- Lista con estado, detalle con criterio e intentos, y alta y edición de tareas.
- **Empezar** o **Nuevo intento**: crea un intento de la tarea con el agente preferido y abre la sesión.
- Barra de exportación con las decisiones de conflicto.

El panel de agente y el de tareas comparten el proyecto elegido (`useCurrentProject`). El panel se abre desde "Tareas" en la navegación y sustituye al marcador "Detalle" en el layout Build por defecto.

**Pruebas:**

- `cargo test -p rascal-core` (69). `task::tests` cubre:
  - claves por proyecto;
  - estados derivados;
  - tarea cerrada sin intentos nuevos;
  - convergencia tras un cambio;
  - edición externa y archivo ajeno sin sobrescribir;
  - pausa y sobrescritura;
  - caída entre escritura y confirmación;
  - destino que no se puede escribir.

  `check::tests::a_task_closes_once_even_with_parallel_attempts` cubre el cierre doble con intentos en paralelo.
- `pnpm e2e` ahora empieza por el panel Tareas:
  1. Crea `E2E-1` y comprueba que el roadmap dice `Pendiente`.
  2. Empieza el intento `E2E-1-1` desde la tarea y comprueba `En ejecución`.
  3. Recorre el flujo de SPEC-004.
  4. Comprueba la tarea `Cerrada` y el roadmap al día.
  5. Edita el roadmap fuera de Rascal y comprueba el conflicto: el archivo no se toca y `agent_start` se rechaza. Termina pausando la exportación.

  `--keep` guarda además `final.png`.

**Registro de proyectos** (`crates/rascal-core/src/project.rs`, comandos `project_add`, `project_remove` y `project_branch`):

- Se acepta cualquier carpeta dentro del repositorio y se registra su raíz.
- Se rechazan:
  - carpetas que no existen o no son Git;
  - repositorios sin commits;
  - worktrees enlazados, incluidos los de los intentos. En ese caso el mensaje indica el repositorio principal que hay que registrar.
- Para evitar duplicados se compara la ruta canónica: resuelve subcarpetas, enlaces y uniones, barras `/` o `\`, y en Windows, mayúsculas. El mensaje dice con qué nombre ya está registrado.
- El id sale del nombre (`mi-app-web`). Un id que ya usa otro proyecto, o que tiene intentos o tareas de otro repositorio en la base, recibe un sufijo para no heredar datos ajenos.
- `projects.json` se edita como JSON genérico, con temporal y renombrado, sin perder claves que Rascal no conoce.
- Quitar un proyecto solo lo saca de la lista: repositorio, worktrees, intentos y tareas siguen en disco y en la base, y vuelven al registrarlo otra vez. Se rechaza con una sesión de agente o servicios activos.

**Interfaz:** la barra superior muestra el proyecto activo y la rama actual del checkout principal. Sustituye al texto fijo `rascal / main` que había antes. La rama se consulta al cambiar de proyecto y al volver a la ventana. El menú del proyecto permite:

- cambiar de proyecto;
- quitar uno (pide confirmación);
- **Añadir proyecto…**, con el selector de carpetas del sistema (`tauri-plugin-dialog` 2.8.0, permiso `dialog:allow-open`) o pegando la ruta, y un nombre opcional.

Los paneles de agente y de tareas ya no tienen selector propio: siguen al proyecto de la barra. La lista de proyectos es un store compartido (`useProjects`), así que un alta o una baja llega a todos los paneles y al menú de terminales sin recargar.

`pnpm e2e` cubre:
- intentar registrar el mismo repo por una subcarpeta en mayúsculas;
- intentar registrar el worktree del intento;
- dar de alta un segundo repo desde una subcarpeta, comprobando su raíz y la rama `trabajo` en la barra;
- volver a E2E con sus datos intactos;
- quitar el segundo proyecto sin borrar archivos.

Fuera de alcance por ahora: borrar tareas, dependencias entre tareas (Task Board con DAG, fase 2) y elegir otra ruta de exportación.
