# SPEC-004 · Check obligatorio y aprobación final

## Objetivo

Cerrar una tarea solo cuando el check del proyecto pasa sobre los cambios revisados y el usuario aprueba ese resultado.

## Entradas y salidas

- Check fijado por el usuario para el proyecto, con ejecutable, argumentos y límite de tiempo. El servicio valida la configuración y lo ejecuta en el worktree de la tarea desde una acción explícita.
- Cada intento guarda tarea, huella, comando efectivo, inicio, duración, código de salida, estado y salida limitada. La versión del check queda asociada a su resultado.
- El cierre guarda referencia al resultado aprobado, huella y fecha de aprobación. Conservar el diff revisado como evidencia local. Para archivos binarios, guardar sus rutas y huellas de contenido.

## Estados y errores

- Check `en ejecución → aprobado | fallido | no ejecutable | cancelado | interrumpido`. Código de salida cero y huella coincidente antes y después habilitan aprobación. El check debe preservar los cambios revisables.
- No ejecutar el check mientras el agente siga activo en el worktree. Si el diff o la definición del check cambia antes de cerrar, invalidar la evidencia y pedir una nueva ejecución.
- Validar la huella otra vez al aprobar y escribir el cierre con referencias a evidencia en una transacción. Serializar acciones iniciadas por Rascal por worktree y avisar que el usuario debe reservar esa carpeta durante el check. La comparación de huellas entre puntos de control puede omitir cambios externos que se reviertan entre dos lecturas. Los cambios externos posteriores al cierre tampoco pasan a formar parte del snapshot aprobado.
- Un check fallido, no ejecutable o interrumpido bloquea el cierre. El usuario conserva resultados y logs de diagnóstico y puede reintentar.

## Dependencias

[ADR-002](ADR-002.md), [ADR-005](ADR-005.md) y [SPEC-003](SPEC-003.md). Playwright puede ser el check si el proyecto ya tiene una suite adecuada. Sus capturas pueden variar según el entorno y su cobertura depende de los casos escritos. La revisión humana del criterio y del diff sigue siendo obligatoria. [Comparaciones visuales de Playwright](https://playwright.dev/docs/test-snapshots)

## Aceptación y pruebas

- Verificar cierre con check aprobado, huella vigente y aprobación humana. Cubrir salida no cero, ejecutable ausente, timeout, cancelación y aprobación duplicada.
- Cambiar un archivo durante el check y después del check. En ambos casos debe quedar bloqueado el cierre con la evidencia anterior.
- Cambiar los argumentos del check y verificar que el resultado previo queda inválido.
- Automatizar un flujo de navegador con proveedor simulado que cree la tarea, resuelva una aprobación, revise el diff, ejecute el check y confirme el estado cerrado.
