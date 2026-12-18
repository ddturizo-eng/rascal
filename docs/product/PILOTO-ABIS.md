# Piloto: caso de aceptación integral en ABIS-UPC

Fecha: 2026-12-18. Sustituye a Averyn como piloto por decisión del usuario: `C:\averyn-platform` es la carpeta de la organización (nueve repos con sus propios remotos), no un repositorio, y el `.env` local del Core apunta a la base remota que usa el despliegue de la feria.

## Montaje

| Pieza | Cómo |
|---|---|
| Repo | Clon local de `C:\PROYECTOS P3\abis-upc` (rama `feature/improvements`, `cf66ad7`) en `%USERPROFILE%\.rascal-lab\abis upc`, **sin remoto** (no hay push posible). La ruta lleva espacio a propósito. El checkout real, con cambios sin commit, no se tocó. |
| Secretos | `.env` copiado sin `ABIS_RESEND_API_KEY`: el servicio de correo no puede enviar correos reales. Los servicios cargan el `.env` desde scripts fuera del repo (`.rascal-lab\abis-run\*.ps1`); `projects.json` no guarda secretos. |
| Rascal | `pnpm tauri dev` con `RASCAL_DATA_DIR`, `RASCAL_WORKTREES` y `WEBVIEW2_USER_DATA_FOLDER` en `.rascal-lab`, conducido por CDP (puerto 9333) como haría una persona. **Claude Code real**, perfil aislado y modo `default` (pide permiso por cada edición y comando). |
| Servicios | Backend Java :7000 (API y frontend estático; `java -jar` tras `mvn package`) y Email :8010 (Node). Oracle XE local ya estaba en marcha; Rascal no lo toca. |
| Check | `mvn.cmd -q test "-Dtest=!CryptoServiceTest"` en `abis-backend` (4 s). `CryptoServiceTest` se excluye: falla en el checkout real con el keystore y la contraseña del `.env` («Keystore was tampered with, or password was incorrect»), un problema del proyecto, no de Rascal. |

## Recorrido

| Paso | Resultado |
|---|---|
| Arrancar Backend y Email desde el panel Servicios | ✅ Los dos «Listo» en ~30 s; `/api/status`, `/` (frontend) y `/health` responden 200. |
| Crear ABI-1 (tests de `OracleErrorHandler`) y ABI-2 (tests de `ApiResponse`) con criterio de aceptación | ✅ `docs/rascal-tasks.md` exportado en el clon. |
| «Empezar» ABI-1 → intento `ABI-1-1`, worktree y rama `rascal/ABI-1-1`, sesión de Claude | ✅ |
| Turno de Claude con aprobaciones revisadas una a una (1 edición, 2 comandos `mvn`/lectura de informes) | ✅ 13 tests nuevos, pasan. Sin tocar código de producción. |
| Cerrar sesión → Cambios (1 archivo nuevo, huella) → check | ✅ «pasó · vigente», 3,6 s. |
| Aprobar y cerrar → tarea Cerrada, roadmap al día | ✅ |
| ABI-2 con el mismo ciclo | ✅ 7 tests, check pasado, tarea cerrada. |
| Segundo agente en paralelo en el mismo proyecto | ❌ `agent_start` responde «la sesión ya está activa». |
| Detener servicios | ✅ «Detenido», puertos 7000 y 8010 libres, sin procesos huérfanos. |

## Hallazgos

| # | Hallazgo | Gravedad | Estado |
|---|---|---|---|
| 1 | **Aprobar y cerrar no integra nada.** La rama `rascal/ABI-1-1` sigue en `cf66ad7`; el test aprobado queda sin commit en el worktree. El segundo intento (ABI-2) sale de HEAD y no ve el trabajo de ABI-1. La decisión 3 de VISION pide que Rascal prepare commit y merge (o PR) y los ejecute con un clic. | Crítica | Arreglado: al aprobar, lo revisado queda en un commit de la rama del intento (comprobado contra la revisión), y **Integrar en `<rama>`** hace el merge en el checkout principal sin tocar nada si hay conflicto o cambios locales en juego. Ver SPEC-004 §Integración. |
| 2 | **Una sesión de agente por proyecto.** No se pueden tener dos agentes a la vez en el mismo repo, aunque cada intento tiene su worktree. El caso integral pide dos agentes. | Crítica | Pendiente: va con el segundo agente / revisión cruzada. |
| 3 | El criterio de la tarea no llega al agente: tras «Empezar» hay que escribir la petición a mano. | Moderada | Pendiente: proponer la petición desde título y criterio. |
| 4 | Los mensajes del agente se muestran como texto plano: el Markdown (`**negrita**`, listas, código) sale con sus marcas. | Moderada | Arreglado: Markdown GFM (negrita, listas, código, tablas, citas) con `react-markdown`, sin HTML crudo; los enlaces no navegan dentro de la ventana y muestran la dirección al pasar el ratón. El e2e lo comprueba. |
| 5 | En Ajustes, el límite de tiempo de un servicio se llamaba «Espera (s)», «tiempo máximo para quedar listo». En realidad es el tiempo total de vida: con 120 s, Backend y Email se detuvieron solos («Tiempo agotado») después de estar listos. | Grave | Arreglado: «Límite (s)», vacío = sin límite, con explicación. Sin límite siguen listos pasados 3 min. |
| 6 | El proyecto «Averyn» del `projects.json` real apunta a `C:\averyn-platform`, que no es un repo: no puede crear intentos. El registro nuevo lo rechazaría. | Moderada | Pendiente: registrar cada repo de Averyn por separado cuando toque. |
| 7 | Proyecto: el servicio de correo no encuentra los logos institucionales (no están versionados) y `CryptoServiceTest` no carga el keystore con el `.env` actual. | — | Del proyecto, no de Rascal. |

## Qué sí demuestra

Un ciclo real de punta a punta en un monorepo Java/Node con ruta con espacios: servicios del proyecto sin terminales sueltas, tareas con roadmap exportado, agente real en worktree aislado con cada permiso revisado, diff con huella, check vigente obligatorio y cierre trazable a la tarea. Lo que falta para dar por cumplido el caso integral es integrar lo aprobado (hallazgo 1) y los dos agentes (hallazgo 2).

## Reproducir

Clon, `.env` y scripts en `%USERPROFILE%\.rascal-lab\` (`abis upc`, `abis-run`, `data`, `worktrees`). Arrancar como en la tabla de montaje; `node cdp.mjs eval "<js>"` contra el puerto 9333 sirve para conducir la ventana. Al terminar se puede borrar `.rascal-lab\abis upc`, `worktrees\abis`, `data` y `webview`.
