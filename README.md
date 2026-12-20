<p align="center">
  <img src="docs/brand/logo-mark.png" alt="" width="96">
</p>

<h1 align="center">Rascal</h1>

<p align="center">
  <strong>Un espacio de trabajo de escritorio para programar con agentes de IA sin perder el control del repositorio.</strong>
</p>

<p align="center">
  <img alt="Plataforma: Windows 11" src="https://img.shields.io/badge/plataforma-Windows%2011-0D0F14">
  <img alt="Tauri 2" src="https://img.shields.io/badge/Tauri-2-0D0F14">
  <img alt="Rust" src="https://img.shields.io/badge/Rust-estable-0D0F14">
  <img alt="Licencia: MIT" src="https://img.shields.io/badge/licencia-MIT-0D0F14">
  <img alt="Estado: pre-alfa" src="https://img.shields.io/badge/estado-pre--alfa-B4552D">
</p>

<p align="center">
  <img src="docs/brand/screenshot.webp" alt="Rascal en Build: Claude explica un módulo y crea una tarea en el panel Tareas; abajo, la terminal con el historial de Git" width="860">
</p>

<p align="center">
  <img src="docs/brand/screenshot-review.webp" alt="Rascal en Review: diff del intento, check que pasó y sigue vigente, y el botón Aprobar y cerrar" width="860">
</p>

Rascal reúne en una ventana lo que hoy está repartido entre el editor, varias terminales, el agente y Git. Cada intento del agente trabaja en su propio worktree, las acciones sensibles pasan por tu aprobación y una tarea solo se cierra con evidencia: un check que pasó sobre exactamente los cambios que vas a aceptar.

> **Estado:** pre-alfa. Lo usa su autor a diario en Windows 11 y tiene pruebas de extremo a extremo, pero todavía no hay instaladores ni versiones publicadas. Las interfaces y el formato de datos pueden cambiar.

## Por qué

Los agentes de código ya escriben buenos cambios. Lo difícil es todo lo demás: saber en qué carpeta tocaron, qué comandos ejecutaron, si las pruebas pasaron sobre la versión final y no sobre una anterior, y cómo llevar eso a tu rama sin pisar tu trabajo. Rascal se ocupa de esa parte.

- **Aislamiento.** Cada intento vive en un worktree y una rama `rascal/<tarea>-<n>`. Tu checkout no se toca mientras el agente trabaja.
- **Aprobación explícita.** Las ediciones y comandos del agente se aprueban o rechazan desde el panel, uno a uno.
- **Evidencia, no promesas.** El check del proyecto se ejecuta sobre el worktree y deja una huella SHA-256 de los cambios. Si algo cambia después, el resultado deja de valer.
- **Integración segura.** Al aprobar, lo revisado queda en un commit. Integrarlo en tu rama es un clic: Rascal calcula el merge en memoria y no toca nada si hay conflicto o si pisaría cambios locales. Nunca hace push.
- **Procesos contenidos.** Agentes, checks y servicios corren dentro de Job Objects de Windows. Detener significa que no queda ningún proceso vivo, y se confirma.

## Funciones

| Área | Qué hace |
|---|---|
| **Agentes** | Claude Code (`claude -p`, stream-json) en el panel Sesión: turnos, aprobaciones, cancelación confirmada, conversación que se reanuda tras reiniciar y respuestas en Markdown. Modo de permisos, modelo y esfuerzo cambian en caliente desde el compositor. Uso de la cuenta (límites de 5 h y semanal, contexto). Codex (`codex app-server`) detrás del mismo contrato. |
| **Tareas para el agente** | Rascal sirve a Claude herramientas MCP propias: listar y leer tareas, crearlas, editarlas, marcar su estado y preparar un intento. Al terminar una tarea y comprobar su criterio, Claude la pasa a «En revisión» con la evidencia, y desde Tareas se abre en Review. Claude las usa sin pedir permiso en cada llamada y lo que hace queda a la vista en la conversación y en el panel Tareas, que también se refresca a mano. |
| **Conversación** | Se lee como el chat de Claude. Tras enviar, «Pensando…» con el tiempo hasta que llega algo, y la respuesta se escribe a ritmo constante a medida que llega. Las acciones seguidas del agente son una línea gris en lenguaje normal («Leyó captura.png, editó app.css, ejecutó un comando») con las líneas añadidas y quitadas; se despliega para ver cada comando, con botón para copiarlo. Mientras una acción corre, la línea dice qué hace y cuánto lleva. Las capturas e imágenes que lee el agente se ven en la conversación y se amplían con un clic. La lista de tareas del agente aparece como tarjeta con su avance. Cada turno que toca archivos termina con «Se modificaron N archivos» y «Ver cambios». Si el agente acaba con una pregunta, debajo hay respuestas rápidas que rellenan el compositor. Ancho de la columna y tamaño del texto ajustables. |
| **Compositor** | Caja limpia con «+» para adjuntar y Enviar; debajo, una fila con la rama, el intento, MCP, permisos, modelo y esfuerzo. Escribir ya crea el intento desde la rama que elijas. Un pegado largo entra como adjunto con vista previa y se envía entero. Adjunta archivos del worktree o los cambios del intento. Mientras el agente trabaja, lo que escribes queda en cola. |
| **Tareas** | Clave estable y criterio de aceptación. El estado se deriva de sus intentos y el roadmap se exporta a `docs/rascal-tasks.md` con detección de conflictos. |
| **Intentos** | Worktree y rama por intento desde la base que elijas. Bloqueo en SQLite, reconciliación al arrancar, diff por archivo (unificado o lado a lado) y huella de revisión. |
| **Revisión** | Panel propio en Review: archivos del intento con sus líneas añadidas y quitadas, marca de «visto» que se quita sola si el archivo cambia, y el diff al lado con el check y «Aprobar y cerrar» arriba. Cada línea del diff se comenta pulsando su número; «Pedir cambios» manda los comentarios al agente en un turno del mismo intento. La conversación queda como pestaña detrás. |
| **Design** | Referencias y Preview lado a lado. Referencias abre cualquier sitio (Mobbin, Dribbble, Behance…) o busca desde la barra, con la sesión iniciada guardada y los inicios de sesión en ventana emergente (Google, GitHub…); captura o recorta con el ratón, saca la paleta dominante en HEX y OKLCH y guarda cada captura en el proyecto, ligada a la tarea y al intento, con su nota. Preview abre el servidor de desarrollo del proyecto en móvil, tablet, escritorio o al ancho del panel, con rejilla de 8 px o 12 columnas, esquema claro u oscuro y su consola de errores y avisos. «Enviar a Claude» lleva la captura, el viewport y los errores al compositor. Solo Windows por ahora. |
| **Check y cierre** | Un comando por proyecto, validado y con límite de tiempo. Para cerrar se exige el último check, que haya pasado y que siga vigente. |
| **Integración** | Commit de lo aprobado en la rama del intento y commit de merge en la rama actual del checkout principal, con un clic. |
| **Terminales y servicios** | Terminales reales (ConPTY) con scrollback persistente. Servicios del proyecto (servidor de desarrollo, API) con logs y detención confirmada. |
| **Proyectos** | Registro desde la app, con la raíz Git validada y sin duplicados. Shell y servicios configurables en Ajustes. |
| **Escritorio** | Avisos cuando el agente pide aprobación o termina un turno. Abrir el proyecto o el intento en VS Code. Paneles acoplables por actividad (Build, Review, Design) y espacios guardados. Fondo Mica, degradado o imagen propia, con la transparencia de los paneles ajustable. |
| **Accesibilidad** | La conversación es un registro que anuncia cada respuesta completa, no cada fragmento. Se respeta el movimiento reducido del sistema. Los menús se manejan con teclado y se cierran con Escape. |

## Requisitos

- Windows 11
- [Rust](https://rustup.rs) estable con las herramientas de compilación de MSVC
- Node.js 24 y [pnpm](https://pnpm.io) (`corepack enable` usa la versión fijada en `package.json`)
- Git 2.38 o posterior (la integración usa `git merge-tree --write-tree`)
- [Claude Code](https://code.claude.com) con su sesión iniciada (`claude auth login`)
- Opcional: [Codex CLI](https://github.com/openai/codex) con sesión de ChatGPT (`codex login`)

## Empezar

```powershell
git clone https://github.com/ddturizo-eng/rascal.git
cd rascal
pnpm install
pnpm tauri dev
```

Después, dentro de la app:

1. Registra un proyecto: el repositorio Git en el que quieres trabajar.
2. En **Ajustes**, configura el check (por ejemplo `pnpm test`) y, si quieres, los servicios.
3. Crea una tarea con su criterio de aceptación y pulsa **Empezar**: se crea el intento y se abre la sesión del agente.
4. Revisa el diff, ejecuta el check y pulsa **Aprobar y cerrar**.
5. Pulsa **Integrar en `<tu rama>`**. El push sigue siendo tuyo.

> **Seguridad:** Rascal ejecuta los comandos de los proyectos que registras: el check, los servicios y lo que el agente pida y tú apruebes. Registra solo repositorios de confianza.

## Configuración

Los datos viven en `%APPDATA%\dev.rascal.app\`: `projects.json`, `settings.json`, la base `rascal.sqlite` y el scrollback. Los worktrees viven en `%USERPROFILE%\.rascal\worktrees\<proyecto>\<intento>`.

| Variable | Para qué |
|---|---|
| `RASCAL_CLAUDE` | Ruta de `claude.exe`, si no es `%USERPROFILE%\.local\bin\claude.exe` |
| `RASCAL_CLAUDE_MODEL` | Modelo de Claude para Rascal |
| `RASCAL_CODEX` / `RASCAL_CODEX_MODEL` | Ruta y modelo de Codex, sin tocar `~/.codex/config.toml` |
| `RASCAL_EDITOR` | Editor en lugar de VS Code |
| `RASCAL_DATA_DIR` / `RASCAL_WORKTREES` | Otra carpeta de datos o de worktrees (útil para probar sin tocar los tuyos) |
| `RASCAL_VIBRANCY` | Efecto de la ventana: `mica` (por defecto) u otro valor para desactivarlo |

## Arquitectura

```
ui/                 React 19 · dockview · xterm.js · CodeMirror 6
   │  comandos y eventos de Tauri
src-tauri/          app de escritorio: estado, comandos, avisos
   │
crates/rascal-core  núcleo sin interfaz
   ├─ contained     Job Objects, registro de procesos, cierre confirmado
   ├─ codex/claude  clientes de los agentes y contrato AgentSession común
   ├─ attempt/git   intentos, worktrees, revisión con huella, commit y merge
   ├─ check/task    check con evidencia, tareas y roadmap en Markdown
   └─ pty/services  terminales ConPTY y servicios supervisados
```

El núcleo no depende de Tauri y se prueba solo. Las decisiones están en [`docs/product`](docs/product), con los ADR y las especificaciones, y lo aprendido en cada prototipo en [`docs/spikes`](docs/spikes).

## Desarrollo

```powershell
pnpm typecheck
cargo test -p rascal-core
cargo clippy -p rascal-core
pnpm e2e
```

`pnpm e2e` arranca la app real con datos aislados y un Claude simulado, y la recorre por CDP: tarea, intento, aprobación, diff, check, cierre, integración, roadmap, avisos, conversación, pegado largo, herramientas de tareas del agente, ajustes y registro de proyectos. Con `--keep` guarda una captura por paso. Necesita libre el puerto 9334; si hay un `pnpm tauri dev` abierto, usa el 1421 y compila en `target/e2e`.

Las pruebas con agentes reales corren en repos descartables dentro de `%USERPROFILE%\.rascal-lab`:

```powershell
cargo run -p rascal-core --example claude_spike
```

Para contribuir, lee [CONTRIBUTING.md](CONTRIBUTING.md).

## Hoja de ruta

La fase actual es el **MVP local usable** ([blueprint §14](docs/product/PRODUCT_BLUEPRINT.md)). Ya está validado con un caso real ([piloto en ABIS-UPC](docs/product/PILOTO-ABIS.md)). Falta:

- [x] Ciclo completo: tarea, intento, aprobación, check, cierre e integración
- [ ] Dos agentes a la vez en el mismo proyecto
- [x] Empezar escribiendo: el compositor crea el intento, elige la rama base y propone la petición desde la tarea
- [ ] Segundo agente en uso real o revisión cruzada
- [ ] Instalador y versiones firmadas

El estado al día está en [docs/HANDOFF.md](docs/HANDOFF.md).

## Documentación

- [Visión](docs/product/VISION.md) y [blueprint de producto](docs/product/PRODUCT_BLUEPRINT.md)
- [ADR-007: Tauri 2 con núcleo Rust e interfaz React](docs/product/ADR-007.md)
- Especificaciones: [tareas](docs/product/SPEC-001.md) · [intentos](docs/product/SPEC-003.md) · [check y cierre](docs/product/SPEC-004.md)
- [Dirección de diseño](docs/brand/DESIGN_DIRECTION.md) y [crítica de usabilidad](docs/design/CRITICA-01.md)

## Licencia

[MIT](LICENSE) © 2026 ddturizo-eng.
