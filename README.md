<p align="center">
  <img src="logo.png" alt="Rascal" width="128">
</p>

<h1 align="center">Rascal</h1>

<p align="center">Espacio de trabajo de escritorio para desarrollar con agentes de IA en Windows.</p>

Rascal reúne en una ventana lo que hoy está repartido entre el IDE, varias terminales, Codex, Claude Code y Git. Los agentes trabajan en un worktree propio por intento, cada acción sensible pasa por tu aprobación y una tarea solo se cierra con evidencia, no con lo que diga el agente.

## Qué funciona hoy

- **Paneles acoplables** por actividad (Build, Review, Design), con un layout que se guarda.
- **Terminales reales** (ConPTY) por proyecto, con reconexión y scrollback persistente.
- **Servicios del proyecto** supervisados con Job Objects: logs, timeout y detención confirmada.
- **Codex** (`codex app-server`) en el panel Sesión: turnos, aprobaciones, cancelación que confirma que no queda ningún proceso, y conversación que se reanuda incluso tras reiniciar.
- **Intentos**: cada sesión trabaja en un worktree y una rama `rascal/<tarea>-<n>` creados desde la base que elijas. Tu carpeta del proyecto no se toca. El bloqueo vive en SQLite y se reconcilia al arrancar. La revisión lista los cambios frente a la base con una huella SHA-256.
- **Claude Code** (`claude -p` con stream-json) controlado desde el núcleo, con el mismo cerco de procesos. Todavía no está en el panel.

## Requisitos

- Windows 11
- [Rust](https://rustup.rs) estable y las herramientas de compilación de MSVC
- Node.js 24 y [pnpm](https://pnpm.io) (`corepack enable` usa la versión fijada en `package.json`)
- Git
- [Codex CLI](https://github.com/openai/codex) con sesión de ChatGPT (`codex login`) y el sandbox de Windows listo
- Opcional: [Claude Code](https://code.claude.com) con su propia sesión (`claude auth login`)

## Arranque

```powershell
pnpm install
pnpm tauri dev
```

Los proyectos se configuran en `%APPDATA%\dev.rascal.app\projects.json`: id, nombre, raíz del repo y servicios (ejecutable, argumentos, puerto y timeout). La primera vez se crea con este repositorio. Los repositorios y servicios que registres deben ser de confianza: Rascal ejecuta sus comandos.

Variables útiles:

| Variable | Para qué |
|---|---|
| `RASCAL_CODEX` | Ruta de `codex.exe`, si no es la que instala npm |
| `RASCAL_CODEX_MODEL` | Modelo de Codex para Rascal, sin tocar `~/.codex/config.toml` |
| `RASCAL_CLAUDE` | Ruta de `claude.exe`, si no es `%USERPROFILE%\.local\bin\claude.exe` |

## Comprobaciones

```powershell
pnpm typecheck
cargo test -p rascal-core
cargo check -p rascal-app
```

Pruebas con los agentes reales, cada una en un repo descartable dentro de `%USERPROFILE%\.rascal-lab`:

```powershell
cargo run -p rascal-core --example codex_spike
cargo run -p rascal-core --example claude_spike
```

## Estructura

| Carpeta | Contenido |
|---|---|
| `crates/rascal-core` | Núcleo sin interfaz: PTY, procesos y Job Objects, clientes de Codex y Claude, Git, intentos |
| `src-tauri` | App de escritorio: comandos y eventos de Tauri sobre el núcleo |
| `ui` | Interfaz en React, dockview, xterm.js y Tailwind |
| `docs` | Producto, decisiones, spikes y dirección de marca |

## Datos

| Qué | Dónde |
|---|---|
| Proyectos, scrollback, fondo | `%APPDATA%\dev.rascal.app\` |
| Intentos | `%APPDATA%\dev.rascal.app\rascal.sqlite` |
| Worktrees | `%USERPROFILE%\.rascal\worktrees\<proyecto>\<intento>` |

Rascal no integra, no hace push y no borra worktrees: los cambios de un intento quedan en su rama para que los integres con tu flujo de Git.

## Documentación

- [Estado y siguiente trabajo](docs/HANDOFF.md)
- [Blueprint de producto](docs/product/PRODUCT_BLUEPRINT.md) y [visión](docs/product/VISION.md)
- [ADR-007: Tauri 2 con núcleo Rust e interfaz React](docs/product/ADR-007.md)
- Spikes: [1](docs/spikes/SPIKE-01.md) · [2](docs/spikes/SPIKE-02.md) · [3](docs/spikes/SPIKE-03.md) · [4](docs/spikes/SPIKE-04.md) · [5](docs/spikes/SPIKE-05.md)
- [Mejoras](docs/product/MEJORAS-2026-12.md) y [diseño y visualización](docs/product/DISENO-Y-VISUALIZACION.md)
- [Dirección de diseño](docs/brand/DESIGN_DIRECTION.md)
