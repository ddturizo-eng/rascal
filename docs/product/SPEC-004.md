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

## Implementación (2026-12-17)

Núcleo en `crates/rascal-core/src/check.rs`; comandos en `src-tauri/src/checks.rs`; UI en `ui/src/agent/CheckBar.tsx` (barra **Check** bajo la del intento).

**Configuración.** Campo `check` del proyecto en `projects.json`, con argumentos estructurados y sin shell. Se lee en cada acción: la UI no manda el comando.

**Editor (2026-12-17).** El lápiz de la barra **Check** abre un editor con estos campos: programa, argumentos, carpeta, límite en segundos y variables (`CLAVE=valor`, una por línea).

- Los argumentos se escriben en una línea y se parten sin shell. Las comillas simples o dobles agrupan; no hay escapes ni expansión, así que `\` queda tal cual. Una comilla sin cerrar no deja guardar.
- El pie muestra el comando que se ejecutará.
- Guardar llama a `project_set_check`, que valida con `CheckSpec::validate`: programa no vacío y sin espacios alrededor, carpeta relativa al worktree y sin `..`, límite entre 1 y 7200 s, nombres de variable válidos y ningún carácter nulo.
- Solo se reescribe la clave `check` de `projects.json`; el resto del archivo se conserva.
- **Quitar** borra el check, tras confirmar.
- Ejecutar sigue leyendo la definición del archivo en cada acción. Cambiarla cambia su huella, y el último resultado pasa a `no vigente`.

```json
"check": { "program": "pnpm.cmd", "args": ["test"], "cwd": "web", "env": {}, "timeoutSecs": 600 }
```

`cwd` es relativa al worktree y no admite `..`. En Windows un script necesita su extensión (`pnpm.cmd`); si falta, el resultado `notRunnable` lo sugiere. Límite por defecto: 600 s.

**Estados del intento.** Se añaden `checking` y `closed` (esquema SQLite v2, tablas `checks` y `closures`). `checking` reserva el worktree igual que `active`: no se abre sesión de agente ni otro check, y el panel no deja cambiar de intento. `closed` no admite sesiones ni checks.

**Ejecución.** El orden es este:

1. `ready|stopped → checking`.
2. Se calcula la huella (`git::review`).
3. El proceso se lanza en un Job Object, con el registro de procesos del intento.
4. Stdout y stderr se leen por líneas, sin ANSI, y se guardan los últimos 256 KiB.
5. Al terminar, `shutdown` corta lo que el check dejara vivo y se recalcula la huella.

El resultado sale así:

- `passed`: código 0 y huella igual antes y después.
- `failed`: código distinto de 0, o el check cambió los archivos revisables.
- `notRunnable`: no se pudo lanzar.
- `cancelled`: lo canceló el usuario.
- `interrupted`: superó el límite de tiempo, o Rascal se cerró durante el check (lo marca `reconcile` al arrancar).

Si la detención no se confirma, el intento queda `blocked` y el resultado no puede ser `passed`. La definición del check se guarda como hash (programa, argumentos, carpeta, entorno y límite).

**Vigencia y cierre.** El check sirve para cerrar solo si se cumple todo esto:

- Es el último check del intento.
- Pasó.
- Su definición es la vigente.
- Su huella final es la actual.
- No hay sesión ni check en curso.

**Aprobar y cerrar** vuelve a comprobarlo todo y escribe, en una transacción, `closed` en el intento y una fila en `closures`: check, huella, diff completo, lista de archivos con su SHA-256 y fecha. Una segunda aprobación falla porque el intento ya está cerrado. Rascal nunca hace push.

### Integración (esquema v4)

Al aprobar, antes de escribir el cierre, Rascal hace un commit en la rama del intento con `git add -A` y comprueba que el commit tiene exactamente las rutas y los SHA-256 de la revisión y que el worktree queda limpio. Si no coincide, o si la base de datos falla después, deshace el commit (`reset --mixed`) y el cierre no se escribe. El mensaje es `<CLAVE>: <título de la tarea>` con los trailers `Rascal-Attempt` y `Rascal-Check`. Se usan la identidad y la firma que el usuario tenga en Git; los hooks no se ejecutan. Un intento aprobado sin cambios no tiene commit.

**Integrar en `<rama>`** lleva ese commit a la rama actual del checkout principal:

1. Exige que el intento esté cerrado con commit, sin integrar, y que la rama del intento siga en el commit aprobado.
2. Calcula el merge en memoria con `git merge-tree --write-tree`. Si hay conflicto, lo informa con las rutas y no toca el checkout ni el índice.
3. Crea el commit de merge con `commit-tree` (dos padres) y lo aplica con `merge --ff-only`. Git se niega, sin cambiar nada, si pisaría un archivo con cambios locales. Los cambios locales que no toca se conservan.
4. Guarda en `closures` la rama, el commit de merge y la fecha. Una segunda integración se rechaza.

No hay push ni borrado de worktrees o ramas. Probado en `git.rs` y `check.rs` (conflicto, cambio local, rama movida, doble integración) y en el e2e.

**Verificado.** Hay 6 tests en `check::tests`:

- Pasa y cierra una sola vez.
- Una definición distinta invalida el resultado.
- Un cambio después del check bloquea el cierre.
- Un check más reciente obliga a cerrar con ese.
- Un check que modifica archivos falla.
- Cubren código no cero, ejecutable ausente, timeout y cancelación.
- Con sesión abierta no se ejecuta.
- Tras una caída, queda `interrupted` y el intento vuelve a `stopped`.
- La salida se recorta por delante.

Se probó en la app con `ui-lab` y `node --check long.cjs`:

- Un error de sintaxis da `falló` con la salida visible.
- Un cambio posterior deja el resultado `no vigente`.
- Con una sesión abierta, **Ejecutar check** queda deshabilitado.
- Al arreglarlo, el check pasa, se aprueba y el intento queda `cerrado`. La evidencia queda en `closures` y no se puede reanudar, volver a ejecutar ni cerrar otra vez.
- Con `ping -n 20`, **Cancelar** corta el proceso (no queda `ping.exe`). Mientras corre, el selector de intentos está bloqueado.

**Flujo de navegador con proveedor simulado (2026-12-17).** `pnpm e2e` (`scripts/e2e/flow.mjs`) lanza `pnpm tauri dev` y lo maneja por CDP desde la interfaz.

- **Aislamiento.**
  - `RASCAL_DATA_DIR` y `RASCAL_WORKTREES` llevan los datos, el registro de intentos y los worktrees a una carpeta temporal.
  - `RASCAL_CLAUDE` apunta a `scripts/e2e/fake-claude.cmd`. Esa CLI habla stream-json con un guion fijo: pide permiso para escribir `saludo.txt` y lo escribe si se aprueba.
  - No usa red ni cuentas. Del usuario solo toca dos claves de `localStorage` del webview, que restaura al terminar.
- **Pasos.**
  1. Crea un intento con Claude desde el formulario.
  2. Control negativo: con la sesión cerrada, el check (`node check.cjs`, que exige `saludo.txt`) falla y **Aprobar y cerrar** queda deshabilitado.
  3. Reabre la sesión y escribe el pedido en el compositor.
  4. Aprueba la tarjeta "Claude pide cambiar un archivo" y comprueba el archivo en el worktree aislado y el uso simulado en la cabecera.
  5. Cierra la sesión y abre el diff de `saludo.txt`.
  6. El check pasa y queda vigente.
  7. Aprueba y cierra, y comprueba en el registro que el intento está `closed` y que ya no hay **Reanudar** ni **Ejecutar check**.
- **Resultado.** Pasa en unos 13 s con la app ya compilada. Al terminar borra la carpeta temporal y cierra la app y vite. Si falla, conserva la carpeta, una captura (`fallo.png`) y el registro de la app, y sale con código 1. `--keep` conserva la carpeta aunque pase.
- **Requisito.** Necesita libres los puertos 1420 (vite) y 9334 (CDP): no corre a la vez que otro `pnpm tauri dev`.

**Editor verificado en la app** (`ui-lab`):
- Una comilla sin cerrar no deja guardar.
- La carpeta `../fuera` la rechazó Rust, y el mensaje se ve en el editor.
- `node --check long.cjs` se guardó, pasó y quedó vigente.
- Al añadir `CI=1` pasó a no vigente, con el motivo "La definición del check cambió".
- **Quitar** dejó el proyecto sin check.
- Una clave desconocida del proyecto se conservó en todo momento.
