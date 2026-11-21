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
