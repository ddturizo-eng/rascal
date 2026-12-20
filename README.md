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
  <img alt="Agentes: Claude Code y OpenCode" src="https://img.shields.io/badge/agentes-Claude%20Code%20%C2%B7%20OpenCode-0D0F14">
  <img alt="Licencia: MIT" src="https://img.shields.io/badge/licencia-MIT-0D0F14">
  <img alt="Estado: pre-alfa" src="https://img.shields.io/badge/estado-pre--alfa-B4552D">
  <a href="#cómo-sumarte"><img alt="Se buscan colaboradores" src="https://img.shields.io/badge/se%20buscan-colaboradores-2F8F5B"></a>
</p>

<p align="center"><a href="README.en.md">English</a> · <a href="#capturas">Capturas</a> · <a href="#empezar">Empezar</a> · <a href="#cómo-sumarte">Cómo sumarte</a></p>

<p align="center">
  <img src="docs/screenshots/01-build.webp" alt="Rascal en Build: Claude explica el proyecto Recetario y crea la tarea REC-3 en el panel Tareas" width="900">
</p>

Rascal reúne en una ventana lo que hoy está repartido entre el editor, varias terminales, el agente y Git. Le pides el trabajo a **Claude Code** u **OpenCode**; cada intento trabaja en su propio worktree, las acciones sensibles pasan por tu aprobación y una tarea solo se cierra con evidencia: un check que pasó sobre exactamente los cambios que vas a aceptar. Después integras con un clic, sin push y sin pisar tu trabajo.

> **Estado:** pre-alfa. Lo usa su autor a diario en Windows 11, tiene pruebas de extremo a extremo y busca gente que quiera construirlo con él. Todavía no hay instaladores y el formato de datos puede cambiar.

## Capturas

Capturas de la app real con **Claude Code y OpenCode de verdad** sobre un proyecto de ejemplo, el «Recetario». Se generan con `pnpm shots` ([cómo](#capturas-reproducibles)).

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/02-tarea-a-peticion.webp" alt="Empezar una tarea propone la petición con su criterio de aceptación"><br><b>De la tarea a la petición.</b> «Empezar» escribe la petición con la clave y el criterio; el intento se crea al enviar.</td>
    <td width="50%"><img src="docs/screenshots/03-aprobacion.webp" alt="Claude pide permiso para cambiar recetas.js"><br><b>Tú apruebas.</b> En modo Manual, cada edición y cada comando esperan tu permiso, con la ruta exacta.</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/04-conversacion.webp" alt="Conversación con los cambios del turno y la tarea en revisión"><br><b>Se lee como un chat.</b> Respuesta en Markdown, acciones agrupadas, archivos cambiados y la tarea que pasa sola a «En revisión» con su evidencia.</td>
    <td><img src="docs/screenshots/05-revision.webp" alt="Panel Revisión con el diff y el check que pasó"><br><b>Revisión con evidencia.</b> Diff por archivo, comentarios por línea y el check del proyecto sobre esos mismos cambios.</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/06-integrado.webp" alt="Intento aprobado, cerrado e integrado en main"><br><b>Integrar con un clic.</b> Lo aprobado queda en un commit; el merge se calcula en memoria y no toca nada si hay conflicto.</td>
    <td><img src="docs/screenshots/07-modelos.webp" alt="Selector de modelo con Claude Code y OpenCode y la recomendación para la tarea"><br><b>Un selector para todos los modelos.</b> Claude Code y OpenCode juntos, con búsqueda y una recomendación según el tipo de tarea.</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/08-opencode.webp" alt="OpenCode trabajando en su propio intento"><br><b>OpenCode como segundo agente.</b> Modelos baratos o gratuitos para el trabajo mecánico, con su modo de permisos.</td>
    <td><img src="docs/screenshots/09-design.webp" alt="Design con la Preview del Recetario a ancho móvil"><br><b>Design.</b> Tu app en la Preview a ancho móvil, tablet o escritorio, con su consola y «Enviar a Claude».</td>
  </tr>
</table>

## Por qué

Los agentes de código ya escriben buenos cambios. Lo difícil es todo lo demás: saber en qué carpeta tocaron, qué comandos ejecutaron, si las pruebas pasaron sobre la versión final y no sobre una anterior, y cómo llevar eso a tu rama sin pisar tu trabajo. Rascal se ocupa de esa parte.

- **Aislamiento.** Cada intento vive en un worktree y una rama `rascal/<tarea>-<n>`. Tu checkout no se toca mientras el agente trabaja.
- **Aprobación explícita.** Las ediciones y comandos del agente se aprueban o rechazan desde el panel, uno a uno, o se elige un modo que pregunte menos.
- **Evidencia, no promesas.** El check del proyecto se ejecuta sobre el worktree y deja una huella SHA-256 de los cambios. Si algo cambia después, el resultado deja de valer.
- **Integración segura.** Al aprobar, lo revisado queda en un commit. Integrarlo en tu rama es un clic: Rascal calcula el merge en memoria y no toca nada si hay conflicto o si pisaría cambios locales. Nunca hace push.
- **El modelo justo para cada tarea.** Claude Code para planificar y lo difícil; OpenCode con modelos baratos o gratuitos para lo mecánico. Rascal sugiere cuál según la tarea, sin gastar tokens.
- **Procesos contenidos.** Agentes, checks y servicios corren dentro de Job Objects de Windows. Detener significa que no queda ningún proceso vivo, y se confirma.

## Funciones

| Área | Qué hace |
|---|---|
| **Agentes** | **Claude Code** (`claude -p`, stream-json) y **OpenCode** (`opencode acp`) en el panel Sesión, con el mismo contrato: turnos, aprobaciones, cancelación confirmada, conversación que se reanuda tras reiniciar y respuestas en Markdown. Modo de permisos, modelo y esfuerzo cambian en caliente. Uso de la cuenta de Claude (límites de 5 h y semanal) y memoria ocupada de la conversación. Codex (`codex app-server`) detrás del mismo contrato, en pausa. |
| **Modelos** | Un solo selector para Claude Code y OpenCode, agrupado por proveedor y con búsqueda. «Recomendado para…» propone el modelo según el tipo de tarea ([tabla y fuentes](docs/product/RECOMENDACION-MODELOS.md)); los gratuitos avisan de que pueden usar tus datos. Elegir un modelo del otro agente prepara un intento nuevo. |
| **Permisos** | Manual, Editar sin preguntar, Plan, Automático (Claude) y Acceso completo, que pide confirmación. En OpenCode todo se pide y Rascal responde según el modo: editar dentro del worktree sí, comandos, web y archivos de fuera no. |
| **Tareas para el agente** | Rascal sirve a Claude herramientas MCP propias: listar y leer tareas, crearlas, editarlas, marcar su estado y preparar un intento. Al terminar una tarea y comprobar su criterio, Claude la pasa a «En revisión» con la evidencia. |
| **Conversación** | «Pensando…» con el tiempo hasta que llega algo y la respuesta a ritmo constante. Las acciones seguidas son una línea en lenguaje normal («Leyó app.js, editó recetas.js, ejecutó un comando») con las líneas añadidas y quitadas; se despliega para ver cada comando. Las imágenes que lee el agente se ven en la conversación. Cada turno que toca archivos termina con «Se modificaron N archivos» y «Ver cambios». Botones para copiar peticiones y respuestas. Respuestas rápidas cuando el agente acaba con una pregunta. |
| **Compositor** | Escribir ya crea el intento desde la rama que elijas. ↑/↓ recorren tus peticiones anteriores, como en una terminal. Un pegado largo entra como adjunto con vista previa. Adjunta archivos del worktree o los cambios del intento. Mientras el agente trabaja, lo que escribes queda en cola. Propone una conversación nueva cuando la actual pesa o su caché caducó, para gastar menos. |
| **Tareas** | Clave estable (`REC-1`) y criterio de aceptación. El estado se deriva de sus intentos y el roadmap se exporta a `docs/rascal-tasks.md` con detección de conflictos. Botón para copiar la tarea. |
| **Intentos** | Worktree y rama por intento desde la base que elijas. Bloqueo en SQLite, reconciliación al arrancar, diff por archivo (unificado o lado a lado) y huella de revisión. |
| **Revisión** | Archivos del intento con sus cifras, marca de «visto» que se quita sola si el archivo cambia y el diff al lado con el check y «Aprobar y cerrar». Cada línea se comenta pulsando su número; «Pedir cambios» manda los comentarios al agente. |
| **Design** | Referencias y Preview lado a lado. Referencias abre cualquier sitio (Mobbin, Dribbble…) con la sesión guardada; captura o recorta y saca la paleta en HEX y OKLCH. Preview abre tu servidor de desarrollo en móvil, tablet o escritorio, con rejilla, esquema claro u oscuro y su consola. «Enviar a Claude» lleva la captura, el viewport y los errores al compositor. |
| **Check y cierre** | Un comando por proyecto, validado y con límite de tiempo. Para cerrar se exige el último check, que haya pasado y que siga vigente. |
| **Integración** | Commit de lo aprobado en la rama del intento y commit de merge en la rama actual del checkout principal, con un clic. |
| **Terminales y servicios** | Terminales reales (ConPTY) con scrollback persistente. Servicios del proyecto (servidor de desarrollo, API) con logs y detención confirmada. |
| **Escritorio** | Avisos cuando el agente pide aprobación o termina. Abrir el proyecto o el intento en VS Code. Paneles acoplables por actividad (Build, Review, Design) y espacios guardados. Fondo Mica, degradado o imagen propia. |
| **Accesibilidad** | La conversación anuncia cada respuesta completa, no cada fragmento. Los selectores dicen su valor al lector de pantalla. Se respeta el movimiento reducido. Todo se maneja con teclado (Alt+M modelo, Alt+P permisos, Alt+E esfuerzo). |

## Requisitos

- Windows 11
- [Rust](https://rustup.rs) estable con las herramientas de compilación de MSVC
- Node.js 24 y [pnpm](https://pnpm.io) (`corepack enable` usa la versión fijada en `package.json`)
- Git 2.38 o posterior (la integración usa `git merge-tree --write-tree`)
- [Claude Code](https://code.claude.com) con su sesión iniciada (`claude auth login`)
- Opcional: [OpenCode](https://opencode.ai) para el segundo agente y sus modelos (`opencode auth login`)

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
3. Crea una tarea con su criterio de aceptación y pulsa **Empezar**, o escribe directamente en Sesión.
4. Revisa el diff, ejecuta el check y pulsa **Aprobar y cerrar**.
5. Pulsa **Integrar en `<tu rama>`**. El push sigue siendo tuyo.

> **Seguridad:** Rascal ejecuta los comandos de los proyectos que registras: el check, los servicios y lo que el agente pida y tú apruebes. Registra solo repositorios de confianza.

## Cómo sumarte

Rascal es un proyecto abierto y pequeño: cualquier ayuda se nota. No hace falta saber Rust; hay trabajo de interfaz, pruebas, documentación y diseño.

**Dónde más ayuda hace falta:**

- **macOS y Linux.** Hoy solo corre en Windows (Job Objects, ConPTY, Mica). El núcleo está separado para que portarlo sea abordable.
- **Instalador y versiones firmadas** con el empaquetado de Tauri.
- **Interfaz y usabilidad**: que alguien que no es experto entienda cada control a la primera.
- **Más agentes** detrás del mismo contrato (`AgentSession`): Codex, Gemini CLI, Aider…
- **Pruebas** de extremo a extremo para flujos que aún no cubren, y **documentación** para empezar.
- **Traducción** de la interfaz.

**Cómo empezar:**

1. Mira los [issues abiertos](https://github.com/ddturizo-eng/rascal/issues), sobre todo los marcados `good first issue`, o abre uno contando qué te gustaría hacer.
2. Lee [CONTRIBUTING.md](CONTRIBUTING.md): entorno, pruebas que deben pasar y criterios.
3. Haz un fork, crea una rama `feature/…` y abre un pull request hacia `develop`.

Las preguntas, ideas y fallos también cuentan: abre un issue o una discusión.

## Configuración

Los datos viven en `%APPDATA%\dev.rascal.app\`: `projects.json`, `settings.json`, la base `rascal.sqlite` y el scrollback. Los worktrees viven en `%USERPROFILE%\.rascal\worktrees\<proyecto>\<intento>`.

| Variable | Para qué |
|---|---|
| `RASCAL_CLAUDE` | Ruta de `claude.exe`, si no es `%USERPROFILE%\.local\bin\claude.exe` |
| `RASCAL_CLAUDE_MODEL` | Modelo de Claude para Rascal |
| `RASCAL_OPENCODE` | Ruta de OpenCode, si no es `%USERPROFILE%\.opencode\bin\opencode.exe` ni está en el PATH |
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
   ├─ claude        Claude Code (stream-json) y herramientas MCP de tareas
   ├─ codex         cliente JSON-RPC (app-server y ACP) que usa también OpenCode
   ├─ opencode      OpenCode por ACP: modelos, modos y permisos
   ├─ attempt/git   intentos, worktrees, revisión con huella, commit y merge
   ├─ check/task    check con evidencia, tareas y roadmap en Markdown
   └─ pty/services  terminales ConPTY y servicios supervisados
```

El núcleo no depende de Tauri y se prueba solo. Las decisiones están en [`docs/product`](docs/product), con los ADR y las especificaciones, y lo aprendido en cada prototipo en [`docs/spikes`](docs/spikes).

## Desarrollo

```powershell
pnpm typecheck
pnpm test:ui
cargo test -p rascal-core
cargo clippy -p rascal-core
pnpm e2e
```

`pnpm e2e` arranca la app real con datos aislados y agentes simulados, y la recorre por CDP: tarea, intento, aprobación, diff, check, cierre, integración, roadmap, avisos, conversación, OpenCode, Design, ajustes y registro de proyectos. Con `--keep` guarda una captura por paso. Necesita libre el puerto 9334; si hay un `pnpm tauri dev` abierto, usa el 1421 y compila en `target/e2e`.

### Capturas reproducibles

```powershell
pnpm shots
```

Crea el «Recetario» en `%USERPROFILE%\.rascal-lab`, abre Rascal con datos aislados y lo recorre con **tu** Claude Code y tu OpenCode (gasta algo de cuota): las capturas de este README salen de ahí, en `docs/screenshots`. Necesita `ffmpeg` en el PATH para las WebP. `pnpm shots -- --solo opencode,design` repite solo esas partes.

## Hoja de ruta

La fase actual es el **MVP local usable** ([blueprint §14](docs/product/PRODUCT_BLUEPRINT.md)), ya validado con un caso real ([piloto en ABIS-UPC](docs/product/PILOTO-ABIS.md)).

- [x] Ciclo completo: tarea, intento, aprobación, check, cierre e integración
- [x] Empezar escribiendo: el compositor crea el intento y propone la petición desde la tarea
- [x] Segundo agente en uso real: OpenCode con sus modelos y modos de permiso
- [ ] Planificar con Claude y ejecutar el plan con un modelo barato en el mismo intento
- [ ] Dos agentes a la vez en el mismo proyecto
- [ ] macOS y Linux
- [ ] Instalador y versiones firmadas

El estado al día está en [docs/HANDOFF.md](docs/HANDOFF.md).

## Documentación

- [Visión](docs/product/VISION.md) y [blueprint de producto](docs/product/PRODUCT_BLUEPRINT.md)
- [ADR-007: Tauri 2 con núcleo Rust e interfaz React](docs/product/ADR-007.md)
- Especificaciones: [tareas](docs/product/SPEC-001.md) · [intentos](docs/product/SPEC-003.md) · [check y cierre](docs/product/SPEC-004.md)
- [Recomendación de modelos por tarea](docs/product/RECOMENDACION-MODELOS.md)
- [Dirección de diseño](docs/brand/DESIGN_DIRECTION.md) y [crítica de usabilidad](docs/design/CRITICA-01.md)

## Licencia

[MIT](LICENSE) © 2026 ddturizo-eng.
