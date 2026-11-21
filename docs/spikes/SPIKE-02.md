# Spike 2 — Terminal por proyecto, reconexión y scrollback persistente

Fecha: 2026-11-21 · Sigue a [Spike 1](SPIKE-01.md) · ADR relacionado: [ADR-007](../product/ADR-007.md)

## Objetivo

Cerrar los detalles de PTY que el spike 1 dejó pendientes:

1. Shell y carpeta de trabajo por proyecto (y por worktree, que es solo otra carpeta).
2. Reconexión: si la ventana se recarga, cada panel vuelve a su shell vivo con su salida.
3. Scrollback persistente: al volver a abrir la app, cada terminal muestra lo de la ejecución anterior.
4. Tab acepta la predicción de PSReadLine; si no hay, autocompleta como siempre. Solo en las terminales de Rascal.
5. Botón para restablecer el layout de la actividad.

## Qué se construyó

| Pieza | Implementación |
| --- | --- |
| Búfer y reconexión | `crates/rascal-core/src/pty.rs` — búfer circular de 1 MiB por sesión; `attach` entrega el búfer y después la salida en vivo, con el mismo bloqueo para que no haya huecos ni duplicados. Sesiones con clave estable (id del panel) y `detach_all` al recargar |
| Shells | `crates/rascal-core/src/shell.rs` — `default`, `pwsh`, `powershell`, `cmd` o un ejecutable. PowerShell arranca con `-NoExit -EncodedCommand` y un script que registra el Tab de Rascal después del perfil |
| Comandos Tauri | `pty_open` (abre o encuentra por clave), `pty_attach` (devuelve el búfer como bytes crudos), `pty_detach_all`, `pty_close`, `pty_scrollback_set`, `projects_list` |
| Proyectos | `%APPDATA%\dev.rascal.app\projects.json` (`id`, `name`, `root`, `shell` opcional). Si no existe, se crea con este repositorio. Las terminales sin carpeta usan el primer proyecto |
| Scrollback en disco | La UI serializa cada terminal con `@xterm/addon-serialize` 0.14.0 (5000 líneas, 1,5 s después de la última salida). Rust lo escribe en `scrollback\<panel>.vt` al cerrar la app y lo carga antes del shell nuevo, con un separador |
| UI | Botón **+ Terminal** con menú de proyectos y “Carpeta de usuario”; botón de restablecer layout (pide confirmar si va a cerrar terminales extra) |

## Resultados

| Verificación | Estado |
| --- | --- |
| `cargo test -p rascal-core` (11 tests) | ✅ |
| Test: Tab acepta la predicción en línea (historial en memoria, no toca el del usuario) y, sin predicción, completa `Write-Outp` → `Write-Output` | ✅ |
| Test: el perfil del usuario no cambia; el Tab de Rascal se registra por línea de comandos | ✅ |
| Test: reconectar repite la salida y el código de salida; clave duplicada rechazada; `cwd` aplicado y carpeta inexistente da error | ✅ |
| `cargo build -p rascal-app` sin warnings · `pnpm typecheck` | ✅ |
| App: la terminal arranca en `C:\tools\rascal` (raíz del proyecto) | ✅ (CDP + captura) |
| App: recargar la ventana reconecta al mismo `pwsh` con su salida; no se crean shells nuevos | ✅ (CDP + árbol de procesos) |
| App: **+ Terminal → Rascal** abre un panel nuevo en el proyecto | ✅ |
| App: restablecer layout vuelve al layout Build, mata el shell extra y conserva Terminal 1 | ✅ |
| App: cerrar y abrir de nuevo muestra el scrollback anterior encima del separador y el shell nuevo limpio | ✅ |
| Al cerrar la app no quedan `pwsh` ni `OpenConsole` | ✅ |

Las pruebas de la app se hicieron con WebView2 en modo depuración (`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333`) y CDP: escribir, recargar, pulsar botones y capturar.

## Hallazgos

1. **La salida cruda de ConPTY no sirve como scrollback entre ejecuciones.** Usa posiciones absolutas de cursor (`ESC[1;21H`) relativas a la pantalla de ese momento y consultas (`ESC[6n`, `ESC[c`). Al repetirla en otra ejecución, el shell nuevo pintaba encima del historial. Solución: el búfer crudo solo se usa para reconectar al **mismo** shell; para el disco se guarda lo que xterm muestra, serializado.
2. **ConPTY asume pantalla vacía y cursor en (1,1) al arrancar.** Tras el scrollback restaurado hay que empujar el historial con saltos de línea y terminar con `ESC[2J ESC[H`.
3. **`ESC[?1049l` restaura el cursor guardado** aunque no se esté en pantalla alternativa, y pisa el historial. Se usa `ESC[?1047l`.
4. **El texto atenuado (`ESC[2m`) sale con fondo negro** en el renderizador WebGL con fondo transparente. El separador usa gris (`ESC[90m`).
5. **Al repetir el búfer, xterm responde a las consultas** que contiene (`ESC[6n`). Esas respuestas no deben llegar al shell: se ignoran mientras se repite el búfer.
6. Tras recargar, los canales de la página anterior siguen recibiendo salida (aviso `Couldn't find callback id`). `pty_detach_all` al cargar la página los suelta.
7. `pwsh` con el perfil del usuario tarda unos 4 s en mostrar el prompt. No es de Rascal; el spike 7 debería medir el arranque con `-NoProfile` como referencia.

## Limitaciones conocidas

- El scrollback se guarda al cerrar la app con normalidad. Si la app se cae o se mata con `taskkill /F`, se pierde lo de esa ejecución (queda el archivo anterior). Para el spike basta; una versión final podría escribir el archivo cada cierto tiempo.
- La salida de los últimos 1,5 s antes de cerrar puede no estar en el archivo.
- Solo hay un proyecto activo implícito (el primero de `projects.json`). El selector de proyecto y los worktrees llegan con el spike de Git.
- `projects.json` se crea con la ruta del repositorio en tiempo de compilación. En un build de release habrá que pedir la carpeta al usuario.

## Pendiente para próximos spikes

- Spike 3: procesos de servicios con Job Objects (que mueran con la app). Hecho: ver [SPIKE-03.md](SPIKE-03.md).
- Spike 7: medición formal de RAM contra Electron, en build release; incluir arranque de `pwsh` con y sin perfil.

## Ajuste visual (después del spike)

Pedido del usuario: aprovechar mejor el espacio y tener un fondo de pantalla, como Deska.

| Cambio | Detalle |
| --- | --- |
| Densidad | En `ui/src/styles/app.css` se sobrescriben tokens de componente sin tocar los aprobados: barra de título 36 px, cabecera de panel 30 px, separación entre paneles 4 px, filas de 26 px y menos padding. Terminal a 13 px con interlineado 1,2 (más líneas sin bajar el tamaño de letra) |
| Fondo | Menú **Fondo y paneles** en la barra: Degradado (por defecto), Imagen o Mica. La imagen se guarda en `%APPDATA%\dev.rascal.app\wallpaper` (`wallpaper_set`, `wallpaper_get`, `wallpaper_clear`, máximo 25 MB) con un velo oscuro para que se lea el texto |
| Paneles | Opacidad ajustable (30–95 %, 60 % por defecto) y desenfoque que se puede apagar |
| Desborde | El layout no se sale por la derecha (`.dock` con `min-width: 0`). Comprobado con CDP: los grupos terminan en 1436 px de 1440 |

Pendiente: medir en el spike 7 el costo de `backdrop-filter` al redimensionar con imagen de fondo. Si va lento, el desenfoque se apaga desde el mismo menú.
