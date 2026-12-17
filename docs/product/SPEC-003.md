# SPEC-003 · Worktree y revisión de cambios

## Objetivo

Separar el trabajo por tarea y mostrar qué cambios se someterán a revisión y QA.

## Entradas y salidas

- Repo registrado, ID de tarea y commit base resuelto desde la referencia que el usuario elija al iniciar. Guardar el commit exacto.
- Crear un worktree con una rama de tarea y conservar su ubicación, referencia base y archivos. Mostrar diff y lista de cambios respecto a esa base, incluidos archivos nuevos en alcance, borrados y cambios binarios identificables.
- Entregar a SPEC-004 una huella del estado revisable completo, con base y contenido de cambios registrados y nuevos en alcance. La prueba S3 define cómo cubrir binarios, borrados y archivos nuevos sin staging accidental. Los archivos ignorados quedan fuera del diff y se consideran parte del entorno.

## Estados y errores

- Worktree `pendiente → disponible | error | no disponible`. Si Git crea el worktree y falla el registro, reconciliar por ID y ruta antes de reintentar.
- Si la carpeta o rama existe con origen inesperado, el commit base no existe o el worktree fue movido, bloquear la creación o ejecución y explicar el problema. Si los cambios no se pueden representar o verificar, bloquear el cierre.
- Conservar worktree y rama al cerrar. El usuario integra los cambios con sus herramientas de Git. La app no realiza integración, push ni borrado automático de worktrees.

## Dependencias

Git local, [ADR-003](ADR-003.md) y [SPEC-001](SPEC-001.md). [Manual de Git worktree](https://git-scm.com/docs/git-worktree)

## Aceptación y pruebas

- Crear un worktree sin alterar los cambios sin commit que ya existan en el checkout principal.
- Repetir la creación tras una interrupción y comprobar que no haya ramas ni worktrees duplicados.
- Editar un archivo sin staging, añadir otro, borrar uno y cambiar un binario. Verificar que la revisión los identifica y que la huella cambia.
- Cerrar una tarea y verificar que su worktree sigue accesible para integrarla.

## Implementación en Rust (16/12/2026)

La capa de intentos de la app Tauri cumple este SPEC y la parte de bloqueo de SPEC-002.

| Pieza | Implementación |
| --- | --- |
| Git | `crates/rascal-core/src/git.rs`: Git CLI con hooks desactivados (`core.hooksPath` a `NUL`) y timeout de 30 s. `ensure_worktree` crea el worktree y la rama, o reutiliza uno existente con la misma rama (reintento sin duplicar). Rechaza carpeta ajena, rama existente sin worktree, otra rama o worktree `prunable`. `review` devuelve archivos (`A/M/D/T` y nuevos sin rastrear), diff y huella SHA-256 sin tocar el índice. Rechaza enlaces y entradas especiales; límite de 16 MiB |
| Registro | `crates/rascal-core/src/attempt.rs`: SQLite (`rusqlite`, esquema versionado con `PRAGMA user_version`) en `<datos de la app>/rascal.sqlite`. Estados `creating → ready → active ⇄ stopped`, más `blocked` y `failed`. Nombre `<tarea>-<n>` o `intento-<n>`, rama `rascal/<nombre>` y worktree en `%USERPROFILE%\.rascal\worktrees\<proyecto>\<nombre>` |
| Bloqueo | `begin_session` escribe `active` antes de lanzar el agente. `end_session` pasa a `stopped` solo si `shutdown` confirmó; si no, `blocked`. Un intento `active` o `blocked` no admite otra sesión |
| Recuperación | Al arrancar, `reconcile_all` termina lo que liste el registro de procesos de cada intento `active` o `blocked`: queda `stopped` si no queda nada vivo, si no sigue `blocked`. Un `creating` interrumpido se completa o pasa a `failed`. Los registros por proyecto de la versión anterior también se reconcilian y se borran |
| Conversación | El id del hilo de Codex se guarda en el intento: **Reanudar** funciona también después de reiniciar Rascal |
| Panel | Barra con intento, rama, base y estado. Botones **Nuevo intento** (tarea y base opcionales), **Nueva conversación** (mismo worktree) y **Reanudar**. **Cambios** lista los archivos con su huella |

Verificación:

| Prueba | Estado |
| --- | --- |
| `cargo test -p rascal-core`: 47 tests, 9 nuevos (worktree creado, reutilizado y orígenes ajenos rechazados; sin mover cambios locales del checkout principal; revisión con editado, nuevo, borrado y binario; huella estable y sensible al contenido de archivos nuevos; nombres; base inexistente; ciclo de bloqueo; `reconcile` termina un proceso anotado; caída durante la creación; reapertura de la base) | ✅ |
| App real, proyecto descartable: intento `LAB-1-1` creado, Codex en el worktree, turno que editó `hello.txt` y creó `notes.md`. La revisión mostró `modified` y `untracked`; el repo principal quedó sin cambios | ✅ |
| App terminada a la fuerza con la sesión abierta: al relanzar, el intento quedó `stopped` ("Sesión anterior recuperada: no quedan procesos"), el registro se borró y **Reanudar** reanudó el mismo hilo | ✅ |
| Cancelar con la sesión abierta: detención confirmada y conversación reanudada con contexto (recordó la palabra) | ✅ |
| Segundo intento `LAB-1-2` desde `main`; el primero quedó `stopped` | ✅ |

Hallazgos:

1. **Modelo de Codex no disponible.** `~/.codex/config.toml` pedía `gpt-6.1-sol` y la cuenta no lo admite: el turno falla con un mensaje claro. `RASCAL_CODEX_MODEL` fija el modelo para Rascal sin tocar la configuración global; `model/list` del App Server devuelve los disponibles.
2. **Un hilo reanudado conserva su modelo.** `-c model=…` solo afecta a hilos nuevos: un hilo creado con un modelo no disponible sigue fallando al reanudarlo, y hay que abrir una conversación nueva.
3. **`core.autocrlf=true` en la configuración global** cambia los finales de línea del checkout del worktree. No afecta a la huella, porque Git compara contra la base con sus filtros, pero los tests fijan `core.autocrlf=false` en su repo.

### Selector de intentos (2026-12-17)

El panel muestra un selector con los intentos del proyecto (nombre, tarea, estado). Los `failed` y `creating` salen deshabilitados. Cambiar de intento solo se permite sin sesión abierta: `attempt_select` muestra el intento en la vista (limpia mensajes y aprobaciones, pasa a `closed` o a `blocked` si el intento lo está) sin lanzar nada.

`agent_start` acepta `attempt`. Sin él, `open_session` usa el intento que muestra el panel y, si no sirve, el último del proyecto. Antes usaba siempre el último, así que **Cancelar** (que reabre con `Resume`) habría reanudado otro intento si el mostrado no era el más reciente. Ambos comandos rechazan un intento de otro proyecto.

Verificado en la app con `ui-lab` y dos intentos: selector con los dos, cambio a A-1 y **Reanudar** abrió Codex en el worktree de A-1 (A-1 `active`, B-2 `stopped`); selector deshabilitado con la sesión abierta y `attempt_select` rechazado; tras cerrar, vuelta a B-2; intento de otro proyecto rechazado en `attempt_select` y `agent_start`.

### Visor de diff (2026-12-17)

En la lista de **Cambios**, cada archivo abre su diff en el panel, en lugar de la conversación (que conserva su scroll). CodeMirror 6 con `@codemirror/merge` (ADR-007): vista unificada (`unifiedMergeView`) o lado a lado (`MergeView`), recordada en `localStorage`; solo lectura, tramos sin cambios plegados, resaltado de sintaxis por nombre de archivo (`@codemirror/language-data`, carga a pedido). El visor entero se carga con `React.lazy`: CodeMirror no entra en el bundle principal.

Datos: `attempt_file(project, path)` → `git::file_pair` (`FilePair { original, modified, binary, eolOnly }`), con las mismas reglas que `review`:

- La base sale de `git ls-tree` + `git cat-file blob` (sin `textconv` ni filtros): una entrada que no es `blob` o es un enlace (`120000`) se rechaza.
- El lado del worktree rechaza enlaces, entradas especiales y rutas que resuelven fuera del worktree.
- La ruta debe ser relativa y sin `..` ni raíz. Límite de 2 MiB por lado (`FILE_VIEW_LIMIT`).
- Binario (bytes nulos en algún lado): no se muestra como texto. Si los lados solo difieren en CRLF/LF, se avisa en vez de pintar todo el archivo cambiado.

El visor muestra el archivo **actual**, no el estado de la revisión: si el agente sigue editando, **Recargar** lo vuelve a leer. La huella de la revisión sigue siendo la que vale para el check (SPEC-004).

Verificado en la app con `ui-lab`: modificado (`long.cjs`, sintaxis JS, unificado y lado a lado), nuevo (`util.ts`), borrado (`hello.txt`) y binario (`logo.bin`). Test `file_pair_reads_both_sides_and_refuses_unsafe_paths`.

4. **Un hilo sin turnos no se puede reanudar.** Codex no escribe el rollout hasta el primer turno: `thread/resume` falla con `no rollout found for thread id …` y Rascal abre un hilo nuevo con aviso. `canResume` debería exigir al menos un turno, o guardar `session_ref` solo tras el primero.

Pendiente:

- Check obligatorio sobre la huella (SPEC-004).
- Comprobar `model/list` al abrir la sesión y avisar si el modelo configurado no está disponible.
- `canResume` solo con hilos que tuvieron al menos un turno (hallazgo 4).
- Adaptador de Claude en el panel con el mismo intento (MEJORAS §1).
