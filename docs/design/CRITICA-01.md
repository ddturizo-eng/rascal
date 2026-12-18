# Crítica de usabilidad 01 — flujo Build completo

Fecha: 2026-12-18. Método: `pnpm e2e --keep` guarda una captura tras cada paso del flujo (proyecto, tarea, intento, check fallido, petición, aprobación, VS Code, cierre de sesión, diff, check, cierre, roadmap, conflicto, avisos, registro de proyectos). Se revisaron las 16 capturas con el marco de crítica de diseño: primera impresión, usabilidad, jerarquía, consistencia y accesibilidad.

## Impresión general

El flujo funciona de punta a punta y el panel Sesión concentra bien el ciclo intento → check → cerrar. El mayor problema era de espacio y de ruido: la columna izquierda y el panel Detalle no hacían nada, Sesión (el panel principal) quedaba estrecho y la acción principal, «Aprobar y cerrar», salía cortada.

## Hallazgos

| # | Hallazgo | Gravedad | Estado |
|---|---|---|---|
| 1 | «Aprobar y cerrar», la acción final del flujo, se cortaba en el borde derecho (`Aprobar y c`, `Ap`). | Crítica | Arreglado: la fila del check y la del intento pasan a dos filas cuando no caben; ningún botón se recorta. |
| 2 | Navegación izquierda: Inbox (siempre 0), Archivos y Referencias no hacían nada; la lista «Spikes» se montaba sobre su etiqueta y partía cada línea en tres. | Crítica | Arreglado: cuatro entradas que hacen algo (Tareas, Sesión, Servicios, Terminal nueva), cada una con su estado (`1 abierta`, `sin sesión`, `ninguno`). |
| 3 | Panel «Detalle de tarea»: marcador vacío de 150 px entre Sesión y Tareas en los layouts guardados. | Grave | Arreglado: los layouts guardados se migran al cargar (Detalle → Tareas, Diff → Sesión, Checks → Tareas); si el sustituto ya está, se quita y su ancho pasa a Sesión. |
| 4 | Tras un rechazo (roadmap en conflicto) la cabecera quedaba en «● Error» en rojo aunque no había fallado nada. | Grave | Arreglado: un rechazo antes de lanzar el agente devuelve la sesión a su estado anterior; el motivo llega como error de la acción. |
| 5 | Con la sesión cerrada, «Nuevo intento» y «Nueva conversación» se partían en dos líneas y la segunda se cortaba (`Nueva conversac`). | Grave | Arreglado: los botones de la cabecera no se parten; si no caben bajan enteros a otra fila. |
| 6 | Vocabulario de estados: el intento decía `libre` cuando la tarea decía «En revisión»; la sesión decía «Cerrada» y el intento `cerrado` con significados distintos; el roadmap decía `pendiente` como la tarea «Pendiente». | Moderada | Arreglado: intento `sesión abierta` / `en revisión`; sesión «Sin sesión» / «Detención sin confirmar»; roadmap `por escribir`. |
| 7 | Las tarjetas de cambio de archivo mostraban la ruta absoluta del worktree, cortada (`C:\Users\user\AppData\Local\Temp\rascal-e2e-RBnOw…`). | Moderada | Arreglado: ruta relativa al worktree; la completa en el tooltip. |
| 8 | El aviso de apertura de sesión repetía la ruta completa del worktree en tres líneas. | Menor | Arreglado: solo el nombre del intento (la ruta está en la fila del intento y en VS Code). |
| 9 | La pestaña de la columna izquierda salía como `Proyec ⌄ 1` por falta de ancho. | Menor | Arreglado: anchos mínimos por panel (Proyecto 180, Sesión 420, Tareas 260). |
| 10 | Review y Design abrían marcadores vacíos (Diff, Checks, Referencias, Vista previa). | Moderada | Review arreglado: Sesión + Tareas (el diff y el check viven en Sesión). Design sigue vacío hasta el spike 6; sus marcadores lo dicen. |
| 11 | El interruptor de avisos está en un botón con icono de imagen titulado «Fondo y paneles». | Menor | Arreglado (pasada 2): panel «Ajustes» con engranaje en la barra; los avisos están allí y «Fondo y paneles» vuelve a ser solo apariencia. |
| 12 | Servicios vacío decía «Agrégalos en projects.json (campo services)» sin decir dónde ni qué campos. | Menor | Arreglado (pasada 2): Ajustes edita servicios (nombre, programa, argumentos, carpeta, puerto, espera) y shell del proyecto; Servicios vacío explica qué son y lleva a Ajustes. |
| 13 | Sesión queda estrecha (≈520 px) frente a Tareas (≈880 px) en layouts migrados sin el reparto nuevo. | Menor | Arreglado (pasada 2): una vez por actividad, si Sesión es más estrecha que Tareas, Tareas vuelve a 340 px y Proyecto a 248 px; después manda el usuario. |

## Jerarquía

- **Primero se ve**: el panel Tareas, por ancho y por el botón blanco «Nuevo intento». Lo correcto es Sesión, donde ocurre el trabajo; con Detalle fuera y su ancho en Sesión, el peso se reparte mejor.
- **Lectura**: cabecera de sesión → fila del intento → check → conversación. Con las filas que bajan en lugar de cortarse, el orden se mantiene en anchos estrechos.
- **Énfasis**: «Aprobar y cerrar» es el único botón primario del panel y ahora siempre se ve entero; deshabilitado explica en el tooltip por qué.

## Consistencia

| Elemento | Problema | Estado |
|---|---|---|
| «Nuevo intento» | Icono de rama en Sesión y de destello en Tareas; secundario en uno, primario en otro. | Arreglado: rama y secundario en los dos; en Tareas solo «Empezar» (sin intentos) es primario. |
| Estados | Tres vocabularios (sesión, intento, tarea). | Alineados (hallazgo 6) |
| Avisos en cursiva | Los avisos del sistema y la conversación usan el mismo gris; tres párrafos de aviso por sesión. | Reducido (hallazgo 8) |

## Accesibilidad

- Las filas de navegación son ahora `<button>` dentro de `<nav aria-label="Proyecto">`: se alcanzan con teclado.
- Contraste: el gris terciario de metadatos (blanco 40 %) daba 3,8:1 sobre el panel, por debajo del 4,5:1 de AA para texto pequeño. Sube a 50 % en `app.css` (5,3:1 sobre gray-900) sin tocar los tokens aprobados. Con fondo de imagen y paneles muy transparentes puede bajar: depende de la imagen.
- Los botones solo-icono de la fila del check (editar, salida) tienen `title` y `aria-label`; el de salida indica si está pulsado.

## Lo que funciona

- El ciclo completo cabe en un panel: intento, cambios, check con huella y cierre, con el diff en línea.
- Los rechazos se explican en el idioma del usuario y dicen qué hacer («crea uno nuevo», «registra el repositorio principal»).
- El registro de proyectos valida al momento (duplicado, worktree) sin cerrar el formulario.
