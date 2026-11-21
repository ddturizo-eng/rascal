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
