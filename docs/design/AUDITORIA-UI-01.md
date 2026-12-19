# Auditoría UI/UX 01 — área de trabajo del agente

Fecha: 2026-12-19. Estado: **cerrada (2026-12-19)**. Etapas 1 a 5 hechas: P1-C, P1-D, P2-E, P2-F, P2-J, P2-K, P1-B, P1-A, P2-G, P2-H, P2-I (P3-L descartada tras medir) y el pulido final. Nota de cierre: **18/20** (§14).
Alcance: panel Sesión (conversación, cabecera, compositor) y su encaje en el dock. No se modificó código durante la auditoría.

## Cómo retomar en otra sesión

1. Leer este archivo y `docs/HANDOFF.md`.
2. Cargar la skill de diseño del proyecto: `/impeccable` (copiada en `.claude/skills/impeccable`, v4.5.0; hay v4.13.16, actualizar con `npx impeccable update` solo si el usuario lo pide).
   - Contexto: `.claude/skills/impeccable/scripts/impeccable context --target ui/src/agent/AgentPanel.tsx`.
   - Detector manual: `.claude/skills/impeccable/scripts/impeccable detect ui/src`.
   - Antes de editar UI, leer `.claude/skills/impeccable/reference/craft-floor.md` y `reference/operate.md` (Rascal es modo **Operate**).
   - No hay `PRODUCT.md` ni `DESIGN.md`: `impeccable init` y `impeccable document` los generarían (no bloquea cambios acotados).
3. Para pulido fino (radios, sombras, iconos, movimiento) está la skill global `better-ui` (`~/.claude/skills/better-ui`).
4. Implementar solo las propuestas que el usuario apruebe, por etapas (sección 6), con `pnpm typecheck`, `pnpm build` y `pnpm e2e` en verde en cada una.

### Instalación local (no se sube a git)

- Hook del detector en `.claude/settings.local.json` (SessionStart, PostToolUse Edit|Write, Stop), copiado de averyn-web.
- Consentimiento en `.impeccable/config.local.json`.
- Binario del detector `.claude/skills/impeccable/scripts/bin/` (17 MB) ignorado; el lanzador `impeccable.cmd` lo descarga y verifica con sha256 si falta.
- Las skills de **Emil Kowalski** no están en esta máquina (búsqueda en `~/.claude`, `C:\averyn-platform`, `C:\tools`). No se usaron.

## 1. Resumen

La base funciona: dock acoplable con divisores visibles, flujo unificado conversación + ejecución (como Claude Code), columna de lectura ajustable, Markdown GFM sin HTML crudo, compositor en una caja que crece.

Problemas con evidencia: la cabecera de Sesión gasta ~172 px en 4 filas con datos repetidos; pegar texto largo infla el compositor; el comando completo de una herramienta no se puede leer; cada fragmento de streaming re-renderiza y re-parsea toda la conversación.

**Decisión de diseño:** mantener el flujo unificado. Separar conversación y ejecución en pestañas añade navegación sin resolver un problema demostrado; lo que falta es jerarquía y agrupación.

## 2. Puntuación (rúbrica `impeccable audit`)

| # | Dimensión | Nota | Hallazgo clave |
|---|---|---|---|
| 1 | Accesibilidad | 2 | Conversación sin `role="log"`/`aria-live`; sin `prefers-reduced-motion`; contraste sin medir sobre fondo de imagen |
| 2 | Rendimiento | 2 | `ItemRow` sin `memo`: cada delta re-parsea todo el Markdown; `transition` de `width/height` en el asa del divisor |
| 3 | Responsive | 3 | Compositor con container queries; paneles laterales sin ancho mínimo («Proyect ⌄ 1» cortado) |
| 4 | Theming | 3 | Tokens `--s-*`/`--c-*` en casi todo; semánticos sueltos en hex (`#ff8f87` ×15, `#7ed69a` ×8, `#f7bd55` ×6, `#ffb4ad` ×5) |
| 5 | Integridad | 3 | Sistema coherente y propio; detector: 2 avisos (abajo) |
| **Total** | | **13/20** | Aceptable: trabajo concreto en rendimiento y accesibilidad |

Detector (`impeccable detect ui/src`):
- `app.css:148` `[layout-transition]` el asa del divisor anima `width`/`height`. **Verificado**: pasar a `transform: scale` en el `::after`.
- `app.css:338` `[side-tab]` `.md blockquote { border-left: 2px }`. **Falso positivo razonable**: es la convención de cita en Markdown. `.ag-notice` usa el mismo patrón (2 px) y sí conviene revisarlo (aviso, no cita).

## 3. Diagnóstico del área central (captura del usuario, ventana 1917×1170)

- Cabecera de Sesión: y=90→262 (~172 px, 15 %): fila de estado, fila de intento (el selector ya dice «intento-1 · EVE-1 · sesión abierta» y luego se repite «sesión abierta»), franja de tarea, fila de check.
- Compositor con texto pegado: y≈735→1085 (~350 px).
- Conversación útil: ~450 px (≈38 % de la ventana).

## 4. Problemas (C = comprobado, H = hipótesis)

| # | Tipo | Problema | Evidencia |
|---|---|---|---|
| 1 | C | Cabecera de 4 filas con datos repetidos | «sesión abierta» ×2; rama en cabecera y en pill del compositor; `AgentPanel.tsx:190-215`, `TaskStrip.tsx`, `CheckBar.tsx` |
| 2 | C | Pegar texto largo infla el compositor y pierde formato | Sin `onPaste` en `Composer.tsx`; tope de crecimiento 35 % del panel |
| 3 | C | Comando de herramienta truncado y no legible entero | `app.css:351` `ellipsis`; el desplegado muestra solo la salida (`AgentPanel.tsx:84-92`); `title` solo en cambios de archivo |
| 4 | C | Re-render completo por delta | `store.ts:317` conserva identidades, pero `ItemRow` (`AgentPanel.tsx:72`) no es `memo` y se mapea en `:708` |
| 5 | C | Sin «Ir al final» ni aviso de contenido nuevo al subir | `stick` en `AgentPanel.tsx:458-468, 689` |
| 6 | C | Conversación no anunciada a lectores de pantalla | `.ag-list` sin `role="log"`/`aria-live` (WCAG 4.1.3) |
| 7 | H | Muchas filas de herramientas seguidas empujan la respuesta final | Validar contando filas por turno en sesiones reales |
| 8 | H | Contraste bajo en cabecera y compositor sobre imagen | Velo solo en `.ag-list`; `--panel-alpha: 0.6`; terciario `rgba(255,255,255,.5)` (`app.css:436`). Medir |
| 9 | C | Pestaña lateral cortada | Captura: «Proyect ⌄ 1»; sin `minimumWidth` en grupos |
| 10 | C | Sin `prefers-reduced-motion` | Ausente en `app.css` |
| 11 | H | 5 sondeos periódicos (2–3 s) y `tasks_list` pedido desde 3 sitios | `NavPanel.tsx:21,39`, `TaskStrip.tsx:41`, `TasksPanel.tsx:258`, `CheckBar.tsx:268` |
| 12 | C | Animación de layout en el asa del divisor | Detector, `app.css:148` |
| 13 | C | Colores semánticos en hex sueltos | 36 usos de 4 hex en `app.css`; sin tokens `--s-danger/--s-success/--s-warning` |

## 5. Propuestas

Sin P0. Para cada una: problema → solución → beneficio → complejidad → riesgo → criterio.

### P1-A Cabecera de Sesión compacta (1) — ✅ hecho
Unir estado + intento en una fila (selector, rama, estado una vez, uso, acciones); «desde main · hash» a `title`; Tarea y Check como chips plegables en esa fila. Gana ~80–90 px de conversación (medible por captura). Media: `AgentPanel`, `CheckBar`, `TaskStrip`. Riesgo: selectores e2e (`.ag-task-row`, CheckBar). Criterio: jerarquía y densidad (design-critique, impeccable `layout`/`distill`).

### P1-B Pegado largo como adjunto (2) — ✅ hecho
Pegado > ~15 líneas o ~1500 caracteres → chip «Texto pegado · N líneas» con vista previa y quitar; se envía como bloque citado. Bajar tope a ~25 %. Baja-media: `onPaste`, `Attachment` con `kind: "text"`. Riesgo: ofrecer «expandir al compositor» para editarlo. Criterio: patrón de Claude.

### P1-C Comando completo legible (3) — ✅ hecho
Al desplegar: comando entero (`pre`, ajustado, copiable) y luego salida; `title` en el resumen. Baja: `ItemRow`. Sin riesgo funcional. Criterio: control sobre las operaciones del agente.

### P1-D `React.memo(ItemRow)` (4) — ✅ hecho
Solo re-renderiza el mensaje que cambia. Muy baja. Riesgo casi nulo (`item` inmutable). Medir con React Profiler en sesión de ~200 elementos. Criterio: impeccable `optimize`.

### P2-E «Ir al final» con aviso (5) — ✅ hecho
Botón flotante si `!stick` y entra contenido. Baja. Criterio: feedback.

### P2-F Accesibilidad de la conversación (6, 10) — ✅ hecho
`role="log" aria-live="polite"` anunciando solo mensajes completos; `@media (prefers-reduced-motion: reduce)` que conserve los cambios de estado (no un `0.01ms` global). Baja. WCAG 4.1.3 y 2.3.3.

### P2-G Agrupar pasos consecutivos (7, hipótesis) — ✅ hecho
≥3 filas de herramientas seguidas → «N acciones · 1 falló», abiertas mientras corren. Riesgo: ocultar fallos si el resumen no los marca. Validar primero.

### P2-H Velo en cabecera y compositor (8, hipótesis) — ✅ hecho
Mismo velo que `.ag-list` solo si la medición da < 4.5:1. Muy baja.

### P2-I Ancho mínimo de paneles laterales (9) — ✅ hecho
`minimumWidth` ~200 px en los grupos de dockview (`App.tsx`). Riesgo: en ventanas pequeñas se llega antes al mínimo.

### P2-J Asa del divisor sin animar layout (12) — ✅ hecho
`::after` con tamaño final fijo y `transform: scaleY/scaleX` al pasar. Muy baja. Criterio: detector impeccable.

### P2-K Tokens semánticos de estado (13) — ✅ hecho
`--s-danger`, `--s-danger-text`, `--s-success`, `--s-warning` y sustituir los hex. Baja, sin cambio visual. Criterio: impeccable `audit` (theming), operate.md («vocabulario semántico de estado»).

### P3-L Store de tareas compartido (11) — ❎ descartado tras medir
Un solo sondeo de `tasks_list`. Coherencia entre paneles; ahorro marginal. Solo si molesta el desfase.

### Descartadas
- Pestañas separadas para logs/resultados: más navegación sin problema que lo pida.
- Cambiar paleta o tipografía: sin fallo que lo justifique.
- Quitar el vidrio/blur/fondo de imagen: craft-floor lo desaconseja como decoración, pero es elección explícita del usuario («the brief wins»).
- Virtualizar la lista: sin evidencia tras `memo`; reconsiderar si el Profiler lo pide.

## 6. Plan por etapas

1. ✅ Bajo riesgo: P1-D, P1-C, P2-E, P2-F, P2-J, P2-K (ver §9).
2. ✅ P1-B (pegado como adjunto, ver §11).
3. ✅ P1-A (cabecera compacta), capturas antes/después (ver §12).
4. ✅ Tras medir: P2-G, P2-H y P2-I hechos; P3-L descartado (ver §13).
5. Cierre: `impeccable polish` y `impeccable audit` de nuevo (objetivo ≥ 16/20).

## 7. Componentes

- Modificar: `ui/src/agent/AgentPanel.tsx` (`ItemRow`, cabecera, lista), `Composer.tsx` (pegado), `CheckBar.tsx`, `TaskStrip.tsx` (chips), `store.ts` (adjunto de texto), `ui/src/styles/app.css`, `ui/src/App.tsx` (anchos mínimos).
- Conservar: `Markdown.tsx`, `Reading.tsx`, `PickerMenu.tsx`, `SessionPickers.tsx`, `DiffViewer.tsx`, `TasksPanel.tsx`, tarjetas de aprobación, divisores, caja del compositor.

## 8. Pruebas

- `pnpm e2e` en verde en cada etapa (adaptar selectores en la etapa 3).
- Nuevas: pegar 40 líneas → chip y compositor en una línea; comando completo visible al desplegar; «Ir al final» aparece al subir con contenido entrando.
- Medición: React Profiler antes/después de P1-D; capturas del alto útil de la conversación en P1-A; contraste medido para P2-H.
- Pendiente de herramienta: inyectar `axe-core` (lo usa averyn-web, 4.10.2) en la e2e por CDP para fallar ante violaciones WCAG.

## 9. Etapa 1 · implementación (2026-12-19)

- **P1-D** `ItemRow` envuelto en `memo` con comparación por valor (`id`, `kind`, `status`, `text`, `command`, `exitCode`, `root`): el evento `session` trae todos los elementos como objetos nuevos aunque no cambien, así que la igualdad por referencia no bastaba. Medición con React Profiler: pendiente (no hay perfilador en la e2e).
- **P1-C** Desplegada, la fila de herramienta muestra el comando entero (`.ag-tool-cmd`, ajustado, botón «Copiar el comando» que confirma con ✓) y debajo la salida; el resumen lleva el comando completo en `title`.
- **P2-E** Botón flotante «Ir al final» (`.ag-jump`, vidrio de los menús) cuando la vista no está al final; con contenido entrando pasa a «Contenido nuevo» con borde de acento. Mientras se lee arriba no se arrastra la vista. El desplazamiento suave ignora sus propios eventos de scroll y es instantáneo con movimiento reducido. Al cambiar de proyecto vuelve al final sin aviso.
- **P2-F** `.ag-list` es `role="log"` con `aria-live="off"` (el streaming no se lee fragmento a fragmento) y una región `role="status"` aparte anuncia la respuesta completa al terminar el turno, cada aprobación que llega y el fallo del turno. `@media (prefers-reduced-motion: reduce)`: dockview sin transiciones, el asa sin recorte animado y el giro de carga cambia a un pulso de opacidad; los cambios de color y opacidad se conservan.
- **P2-J** El asa mide el borde entero y en reposo se recorta a 32 px con `clip-path`; al pasar se destapa. Se anima `clip-path` (160 ms, `--p-ease-out`), no `width`/`height`. Se eligió `clip-path` en vez de `transform: scale` porque la escala no da un asa de 32 px fijos sobre bordes de largo variable.
- **P2-K** `--s-danger`, `--s-danger-text`, `--s-success`, `--s-warning` en `app.css` (`:root`, sin tocar `tokens.css` aprobado); los 34 hex y los 6 `rgba(255, 143, 135, …)` pasan a tokens y `color-mix`. Sin cambio visual. Fuera de alcance: la paleta de sintaxis de `DiffViewer.tsx` y la ANSI de la terminal (no son estados).
- **Pruebas** (`pnpm e2e`, paso «conversación: comando completo, «Ir al final», anuncio y movimiento»; el Claude simulado acepta `/largo`): el comando largo se corta en el resumen y desplegado se lee entero sin desbordar, con copiar y salida; al subir con la respuesta entrando aparece «Ir al final» → «Contenido nuevo» sin mover la vista, y al pulsarlo vuelve y sigue pegado al final; la región de estado anuncia la respuesta entera; el asa anima `clip-path` y no `width`/`height`, y con movimiento reducido (emulado por CDP) no anima el recorte.
- Detector tras la etapa: 1 aviso (`.md blockquote`, falso positivo de §2). Nota: ver §10.

## 10. Puntuación tras la Etapa 1

| # | Dimensión | Antes | Ahora | Motivo |
|---|---|---|---|---|
| 1 | Accesibilidad | 2 | 3 | Registro con anuncios de mensajes completos y movimiento reducido. Falta medir contraste sobre imagen (P2-H) |
| 2 | Rendimiento | 2 | 3 | `memo` por valor y sin animación de layout. Falta la medición con React Profiler |
| 3 | Responsive | 3 | 3 | Sin cambios (P2-I pendiente) |
| 4 | Theming | 3 | 4 | Estados con tokens semánticos; quedan sueltos el fondo de `.tb-btn.danger` (`#c9453b`) y el de `.ag-confirm` |
| 5 | Integridad | 3 | 3 | Detector: solo el falso positivo de `blockquote`; `.ag-notice` mantiene su borde de 2 px |
| **Total** | | **13/20** | **16/20** | |

## 11. Etapa 2 · pegado largo como adjunto (2026-12-19)

- **Regla** (`ui/src/agent/paste.ts`, probada en `paste.test.ts` con `pnpm test:ui`): un pegado de más de 15 líneas o 1500 caracteres (tras normalizar `\r\n` y quitar líneas vacías finales) no entra en la caja: `onPaste` lo intercepta y crea un adjunto `{ kind: "text" }`. Los pegados cortos siguen el camino normal.
- **Chip** «Texto pegado · N líneas» junto a los demás adjuntos. Al pulsarlo abre, dentro de la caja, una vista previa (12 primeras líneas, «… y N líneas más», desplazable) con «Editar en el compositor» (devuelve el texto a la caja y quita el adjunto) y «Quitar». La ✕ del chip también lo quita.
- **Envío**: el pegado viaja entero tras la petición como `Texto pegado (N líneas):` en un bloque cercado cuya valla es más larga que cualquier racha de comillas invertidas del texto (se conservan sangría, Markdown y logs). Se eligió el bloque cercado en lugar de la cita `>` porque la cita altera el texto. Con un pegado adjunto se puede enviar sin escribir nada más.
- **Tope** de crecimiento de la caja: del 35 % al 25 % del panel.
- **e2e** (paso «pegar texto largo…»): pegar 40 líneas (con `\r\n` y un ```` ```js ```` dentro) da el chip y la caja sigue en una línea; la vista previa muestra las primeras líneas y lo que falta; «Editar en el compositor» devuelve las 40 líneas y la caja se queda en el 25 % con desplazamiento interno; pegar otra vez y enviar con «Resume este log» manda el bloque entero con valla de 4 y consume el adjunto. Captura `pegado.png`.
- Nota: sigue en **16/20**. P1-B mejora la usabilidad del compositor, que la rúbrica técnica de §2 no puntúa; el detector da el mismo único aviso (falso positivo de `blockquote`).

## 12. Etapa 3 · cabecera compacta (2026-12-19)

**Medición** (`pnpm e2e` la anota en el registro; panel Sesión de 861 px CSS):

| Momento | Antes | Después |
|---|---|---|
| Sesión abierta, con tarea y check fallido | 198 px (5 filas: estado, intento, tarea, check y su detalle) | **39 px** (1 fila) |
| En revisión, con el check desplegado | ≈198 px | 161 px |

Capturas: [antes, sesión](capturas/p1a-antes-sesion.png) · [después, sesión](capturas/p1a-despues-sesion.png) · [antes, revisión](capturas/p1a-antes-revision.png) · [después, revisión](capturas/p1a-despues-revision.png).

- **Una fila**: agente y estado · selector del intento · estado del intento (solo sin sesión: con ella, «Lista»/«Trabajando» ya lo dicen) · chip de Tarea · chip de Check · uso · acciones (VS Code, Cambios, Cancelar, Lectura, opciones, ciclo de sesión).
- **Rama y base** salen de la fila: van en el `title` del selector junto al worktree (la rama sigue en la píldora del compositor). El selector ya no repite el estado del intento actual; los demás lo llevan para elegir.
- **Chips plegables**: `TaskStrip` y `CheckBar` pintan su chip en la cabecera por portal (un solo componente, un solo sondeo) y su detalle debajo. El check se despliega solo sin sesión (revisar, ejecutar, aprobar, integrar) y se pliega con la sesión trabajando; lo que elija el usuario manda hasta que cambie el intento o su estado. El chip de Check es icono + estado («falló», «pasó · vigente»), con «Check: …» en `aria-label`.
- **Encaje**: con la sesión abierta todo va en una fila y, si falta sitio, se encoge el título de la tarea (elipsis, 18ch como máximo). Sin sesión hay botones de ciclo (Nuevo intento, Reanudar) y las acciones bajan enteras a una segunda fila (`.ag-head.stacked`); también por debajo de 720 px de panel (consulta de contenedor). «Nueva conversación» pasa a botón de icono con `title`.
- **e2e**: con la sesión abierta la cabecera mide ≤ 48 px, el check está plegado y el estado del intento no se repite; los chips de Tarea y Check despliegan su detalle y lo pliegan; en revisión el check aparece desplegado con «Ejecutar check». Los selectores anteriores (`.ag-attempt-state`, `.ag-task-row`, `.ag-check-badge`, «Cambios») se conservan.
- Hallazgo aparte, fuera de alcance: con la sesión abierta, la tarea del fake sale «En revisión» o «En ejecución» según el momento del sondeo; no es de la cabecera.
- Nota: sigue en **16/20** en la rúbrica técnica. P1-A es de jerarquía y densidad (la crítica de diseño, no la auditoría técnica): la conversación gana ~159 px con la sesión abierta. Detector: el mismo único aviso (`blockquote`).

## 13. Etapa 4 · medir y decidir (2026-12-19)

| Propuesta | Medición | Decisión |
|---|---|---|
| P2-G | Transcripts locales de Claude Code (848 turnos con herramientas): 76 % con ≥3 acciones seguidas, mediana 6, p90 12. Sesiones de Rascal: 13 turnos, 31 % | Hecho: rachas de ≥3 acciones sin texto entre ellas en un grupo plegable «N acciones · X fallaron» (fallos siempre en rojo) con la última a la vista; abierto mientras alguna corre (`rowsOf`, `ToolGroup`) |
| P2-H | Contraste analítico, peor caso (imagen blanca bajo el velo, `--panel-alpha` 0,6): cabecera 2,99:1 en secundario y 2,49:1 en terciario; compositor < 4,5:1 con alpha ≤ 0,45 | Hecho: el velo de `.ag-list` pasa a `.agent` (cabecera, conversación y compositor; opacidad combinada ≥ 0,85) |
| P2-I | Navegación al mínimo (180 px): «Proye ⌄ 1», la pestaña iba al desplegable | Hecho: mínimo de `nav` a 204 px (`dock.ts`); al mínimo la pestaña acaba en 101 px y las acciones empiezan en 117 |
| P3-L | 13 llamadas a `tasks_list` en 10 s; un cambio se ve en Tareas a ~0,6–1 s y en Sesión a ~1,5 s | Descartado: el desfase queda dentro del ciclo de sondeo |

e2e: grupo de 5 acciones plegado y sin fallos en `/tareas` (se abre para ver los nombres; captura `grupo.png`), velo de `.agent` según `--panel-alpha` y lista sin velo propio, y navegación arrastrada a su mínimo sin desplegable (captura `nav-minimo.png`).

Revisión a ojo de `grupo.png`: el grupo plegado se lee bien («5 acciones» y, a la derecha, la última: «Tareas · preparar un intento de E2E-3»). En esa captura el panel Tareas aún no muestra E2E-3 y E2E-4: es el desfase de sondeo medido en P3-L (la e2e los ve un paso después).

## 14. Etapa 5 · `impeccable audit` y `polish` (2026-12-19)

**Hallazgos y arreglos**

| Sev. | Hallazgo | Arreglo |
|---|---|---|
| P1 | `.tb-btn.danger:hover` (`#d9554a`) con texto blanco: **3,93:1**, por debajo de AA | Al pasar oscurece: `--s-danger-fill-hover` `#b03b32` (5,97:1); en reposo `--s-danger-fill` `#c9453b` (4,78:1) |
| P2 | Cinco emergentes (`role="menu"` o `dialog`: adjuntar del compositor, proyecto, apariencia, espacios, selector de proyecto) no se cerraban con Escape | Hook común `ui/src/useDismiss.ts` (fuera o Escape; con Escape el foco vuelve al botón `[aria-expanded]`). También lo usa Lectura, que lo tenía a mano. `PickerMenu` conserva su teclado propio (flechas) |
| P2 | 12 colores de estado sueltos (`.dot`, avisos de uso y cuenta, aviso de aprobación, botón destructivo, insignia «ok», estado «lista» de tarea, `.ag-confirm`) | A primitivas aprobadas (`--p-green-400`, `--p-red-400`, `--p-gray-*`, `--p-black-a50`) o tokens nuevos en `app.css`: `--s-warning-text`, `--s-success-text`, `--s-info`, `--s-danger-fill(-hover)`. Sin cambio visual salvo el hover del destructivo |
| P3 | `.ag-notice` definido dos veces (`app.css` §mensajes y §legibilidad; la segunda pisaba a la primera) | Una sola regla con el aspecto que ya se veía |

**Mediciones nuevas en la e2e**: durante el streaming de `/largo` (42 mensajes) el hilo principal no tiene ninguna tarea larga (> 50 ms; `PerformanceObserver` `longtask`, con la prueba fallando si el WebView no lo soporta) y el paso falla por encima de 250 ms. Escape en el menú de adjuntar lo cierra y devuelve el foco al botón (tecla real por CDP). Escaneo estático: ningún `<button>` de solo icono sin `aria-label` o `title`; 32 reglas `:focus-visible` con `--s-focus-ring`.

**Puntuación de cierre**

| # | Dimensión | Etapa 1 | Cierre | Motivo |
|---|---|---|---|---|
| 1 | Accesibilidad | 3 | 4 | Contraste medido y corregido (velo P2-H, hover destructivo), Escape y foco de vuelta en todos los emergentes, registro con anuncios, movimiento reducido, botones de icono con nombre |
| 2 | Rendimiento | 3 | 4 | 0 tareas largas en el streaming; `memo` por valor; sin animación de layout; `DiffViewer` en su propio trozo. Queda P3: el trozo principal pesa 1,39 MB (se carga del disco, sin red) |
| 3 | Responsive | 3 | 3 | Mínimos de panel (P2-I) y consultas de contenedor. Sin probar con táctil (asas de dockview); controles de 28 px, densidad de escritorio |
| 4 | Theming | 4 | 4 | Todos los estados con tokens. Fuera: degradados del fondo y paletas de sintaxis y ANSI |
| 5 | Integridad | 3 | 3 | Detector: solo el falso positivo de `blockquote`. Falta `DESIGN.md`/`PRODUCT.md` que fije el sistema por escrito |
| **Total** | | **16/20** | **18/20** | Excelente |

Siguiente, si se quiere subir: `impeccable document` (DESIGN.md) para Integridad y una pasada táctil para Responsive.
