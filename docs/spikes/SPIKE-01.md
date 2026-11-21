# Spike 1 — Shell Tauri, paneles acoplables y terminal real

Fecha: 2026-11-20 · ADR relacionado: [ADR-007](../product/ADR-007.md)

## Objetivo

Comprobar que el stack elegido (Tauri 2 + núcleo Rust + React) da una base sólida para:

1. Ventana de escritorio con vidrio nativo de Windows 11.
2. Paneles acoplables con layout persistente por actividad.
3. Terminal real (ConPTY) con salida binaria sin pasar por JSON.

## Qué se construyó

| Pieza | Implementación |
| --- | --- |
| Núcleo PTY | `crates/rascal-core/src/pty.rs` — `portable-pty` 0.9, un hilo lector y un hilo de espera por sesión |
| Comandos Tauri | `src-tauri/src/lib.rs` — `pty_spawn`, `pty_write`, `pty_resize`, `pty_kill`, `window_vibrancy` |
| Transporte | `tauri::ipc::Channel` con `InvokeResponseBody::Raw` (ArrayBuffer en JS) |
| Paneles | `dockview-react` 8.9.1 con tema basado en `docs/brand/tokens.css` |
| Terminal UI | `xterm.js` 6 + addons fit y webgl; registro de sesiones fuera de React |
| Actividades | Build / Review / Design (Ctrl 1–3), layout en `localStorage` por actividad |
| Vidrio | `window-vibrancy` 0.8: Mica por defecto, `RASCAL_VIBRANCY=acrylic` o `none` |

## Resultados

| Verificación | Estado |
| --- | --- |
| `cargo test -p rascal-core` (2 tests: salida + código, kill de shell interactivo) | ✅ |
| `cargo build -p rascal-app` sin warnings | ✅ |
| `pnpm typecheck` | ✅ |
| La app abre con el layout Build (Proyecto, Sesión, Detalle, Terminal 1 y 2) | ✅ |
| Cada terminal arranca `pwsh` real y muestra el prompt | ✅ |
| Mica aplicado (`vibrancy: mica` en la barra) | ✅ |
| Escribir comandos, redimensionar, cerrar panel mata el shell | ✅ (prueba manual) |
| La terminal sobrevive al cambio de actividad | ✅ (prueba manual) |
| Al cerrar la app no quedan `pwsh` ni `OpenConsole` huérfanos | ✅ |
| Mover paneles y que el layout persista al reiniciar | Pendiente de prueba manual |

### Memoria (aproximada, modo dev)

Suma de working sets del árbol de procesos con 2 terminales abiertas. Cuenta memoria compartida varias veces, así que es una cota alta. La medición formal es el spike 7.

| Proceso | Instancias | MB |
| --- | --- | --- |
| `msedgewebview2.exe` | 6 | 556 |
| `pwsh.exe` | 2 | 194 |
| `rascal-app.exe` | 1 | 51 |
| `OpenConsole.exe` | 2 | 25 |
| **Total** | | **~827** |

## Hallazgos

1. **ConPTY no da EOF al lector hasta cerrar el pseudoconsole.** Solución: un hilo de espera hace `child.wait()`, retira la sesión (soltar el master cierra ConPTY), espera al lector y solo entonces emite `on_exit`. Así no se pierde salida final.
2. **Bug en `portable-pty` 0.9 (Windows):** `WinChildKiller::kill` invierte el resultado de `TerminateProcess` y devuelve `Err("Controlador no válido", os error 6)` cuando el proceso sí terminó. En Windows se ignora el resultado; el hilo de espera confirma el fin. Revisar al actualizar la dependencia.
3. **dockview 8 separa el paquete React:** `DockviewReact` está en `dockview-react`, no en `dockview`.
4. **Toolchain:** Tauri en Windows necesita el workload "Desarrollo para el escritorio con C++" (MSVC + Windows SDK). Se añadió a Visual Studio Community 2026.
5. `PrintWindow` no captura el efecto Mica; las capturas automáticas lo muestran como fondo oscuro.

## Pendiente para próximos spikes

- Spike 2: detalle PTY (shell por proyecto, cwd del worktree, reconexión, scrollback persistente).
  - Aceptar la predicción de PSReadLine con Tab (si hay sugerencia, aceptarla; si no, autocompletar normal), solo en shells de Rascal.
  - Botón para restablecer el layout de la actividad.
  - Hecho: ver [SPIKE-02.md](SPIKE-02.md).
- Spike 3: procesos de servicios con Job Objects (que mueran con la app).
- Spike 7: medición formal de RAM contra Electron, en build release.
