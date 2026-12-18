# Rascal — Dirección de diseño UI/UX

> Definida por el usuario el 20/11/2026. Reemplaza la propuesta de tokens v0.1, que el usuario descartó por parecerse demasiado a Orca.
> Las herramientas citadas son referencias de principios y comportamiento, no plantillas para copiar.

| Área | Referencia |
|---|---|
| Visual | Raycast |
| Jerarquía y tareas | Linear |
| Sesiones y paneles | Zed |
| Terminal y timeline | Warp |

El objetivo es construir una interfaz de escritorio profesional, moderna y visualmente refinada, que combine patrones de interacción familiares para desarrolladores con un sistema visual consistente.

La aplicación debe transmitir precisión, profundidad y calidad, sin sacrificar legibilidad, rendimiento ni facilidad de uso.

## 1. Diseño visual y componentes — Raycast

Raycast será la principal referencia para el lenguaje visual de la aplicación.

Tomar como inspiración:

- Superficies oscuras con diferentes niveles de profundidad.
- Iluminación ambiental sutil, sombras suaves y bordes de bajo contraste.
- Componentes compactos, refinados y visualmente consistentes.
- Estados hover, focus, active y selected claramente diferenciados.
- Transiciones breves y microinteracciones fluidas.
- Botones, menús contextuales, popovers, diálogos y campos de búsqueda con acabados cuidados.
- Command Palette con navegación mediante teclado y acciones contextuales.
- Tipografía legible, proporciones equilibradas y espaciado consistente.

La profundidad visual debe surgir de la combinación de superficies, iluminación y contraste, evitando depender de bordes excesivos, gradientes llamativos o efectos de brillo permanentes.

**Principio:** cada componente debe sentirse diseñado deliberadamente, no como un elemento genérico de una biblioteca UI.

## 2. Jerarquía de información y gestión de tareas — Linear

Linear será la referencia para organizar información, prioridades, tareas y estados.

Aplicar sus principios de:

- Listas compactas con jerarquía tipográfica clara.
- Navegación lateral familiar y predecible.
- Agrupación de tareas por proyecto, estado y prioridad.
- Estados identificables mediante iconografía y colores semánticos.
- Filas seleccionadas con fondos sutiles, sin necesidad de bordear cada elemento.
- Metadatos secundarios visualmente discretos.
- Filtros, búsquedas, breadcrumbs y acciones contextuales.
- Presentación clara de dependencias, responsables y progreso.

La información importante debe identificarse rápidamente mediante posición, peso tipográfico, contraste y agrupación.

**Principio:** reducir la carga cognitiva y permitir que el usuario entienda qué está ocurriendo sin inspeccionar cada elemento individualmente.

## 3. Organización de sesiones y paneles — Zed

Zed será la referencia para estructurar el espacio de trabajo y administrar múltiples sesiones de desarrollo.

Tomar como inspiración:

- Paneles acoplables, redimensionables y ocultables.
- Distribuciones adaptables a diferentes actividades.
- Gestión de múltiples sesiones de agentes.
- Relación visible entre sesiones, tareas, proyectos, ramas y worktrees.
- Pestañas y navegación entre contextos sin perder el estado.
- Explorador de archivos integrado.
- División del espacio de trabajo cuando sea necesario.
- Atajos de teclado consistentes con herramientas de desarrollo conocidas.

El usuario debe poder trabajar en varias tareas y sesiones manteniendo una visión clara del proyecto.

**Principio:** ofrecer flexibilidad sin convertir la interfaz en un conjunto desorganizado de paneles.

## 4. Terminales, ejecución y actividad — Warp

Warp será la referencia para visualizar comandos, procesos, resultados y actividad de los agentes.

Aplicar sus patrones de:

- Terminal integrada con excelente legibilidad.
- Separación visual entre comandos y resultados.
- Identificación clara de procesos activos, finalizados y fallidos.
- Logs organizados y fáciles de inspeccionar.
- Timeline cronológico de acciones ejecutadas.
- Presentación estructurada de resultados de pruebas.
- Diffs de código legibles y contextualizados.
- Estados de ejecución y solicitudes de aprobación visibles.
- Posibilidad de expandir, contraer y consultar detalles técnicos.

La información técnica debe conservar su precisión sin saturar visualmente la pantalla.

**Principio:** permitir comprender qué hizo un agente, qué está ejecutando, qué falló y qué requiere intervención.

## 5. Principios transversales

### Familiaridad y consistencia

Respetar patrones de interacción que los desarrolladores ya conocen de editores, terminales y herramientas de gestión. No reinventar comportamientos establecidos si no existe una mejora clara y demostrable.

### Densidad equilibrada

Rascal es una herramienta de trabajo intensivo. Debe mostrar suficiente información sin parecer una consola saturada. Evitar tanto los componentes excesivamente grandes como los textos demasiado pequeños.

### Jerarquía tipográfica

Definir una escala consistente para títulos, encabezados, contenido, metadatos y código. Utilizar tipografía de interfaz para navegación y contenido, y tipografía monoespaciada para código, rutas, comandos y terminales.

### Estados y accesibilidad

Todos los componentes deben tener estados visuales diferenciables, navegación por teclado, contraste adecuado y áreas de interacción utilizables. No depender únicamente del color para comunicar estados críticos.

### Rendimiento visual

Priorizar animaciones discretas, transiciones rápidas y estabilidad del layout. Evitar efectos decorativos costosos que puedan afectar el rendimiento de una aplicación de escritorio.

### Sistema de diseño escalable

Organizar los tokens en tres niveles:

1. **Primitivos:** colores, tipografías, espaciado, radios, sombras y tamaños.
2. **Semánticos:** fondos, superficies, textos, bordes, acciones, estados y foco.
3. **Componentes:** botones, inputs, pestañas, listas, paneles, menús, tarjetas y terminales.

Todos los componentes deben consumir tokens centralizados. Evitar valores arbitrarios repetidos y estilos inconsistentes.

## 6. Resultado esperado

Una experiencia que combine:

- **Raycast:** sofisticación visual, iluminación y calidad de componentes.
- **Linear:** jerarquía, organización y claridad.
- **Zed:** espacios de trabajo, paneles y sesiones.
- **Warp:** terminales, ejecución, actividad y resultados técnicos.

El resultado debe sentirse como una aplicación de escritorio cohesiva y profesional, no como cuatro interfaces diferentes combinadas.

La prioridad es conseguir una experiencia visual distintiva, familiar para desarrolladores y suficientemente flexible para evolucionar sin perder consistencia.

## Regla de iluminación (20/11/2026)

**[USUARIO CONFIRMÓ]** El vidrio y la luz ambiental se aprueban siempre que no se abuse de la luz. La luz es un matiz, no un foco: ninguna esquina o zona de un panel debe verse lavada o brillante. Los paneles de trabajo llevan la luz más contenida y la paleta de comandos y los popovers pueden llevar algo más. El texto conserva siempre contraste AA.

## Referencia visual adjunta

`refs/raycast-command-palette.webp`: paleta de comandos de Raycast compartida por el usuario. Rasgos que se toman: ventana oscura con luz ambiental desde arriba, fila seleccionada como relleno suave sin borde, títulos en blanco con subtítulo gris en la misma línea, tipo de acción alineado a la derecha, teclas en cápsulas finas y barra de acciones inferior con atajos.

## Logotipo (2026-12-18)

El usuario eligió el mapache de `logo.png` como logotipo de la app; deja de ser solo exploratorio. Sigue siendo raster: falta un vector limpio (SVG) antes de usarlo fuera de la app.

| Uso | Archivo | Cómo se hizo |
|---|---|---|
| Isotipo en la barra superior | `ui/src/assets/rascal-mark.png` (160 px de alto) | Silueta crema (`#E8E2D9`) extraída de `logo.png` por luminancia, con alfa; sin caja, a 22 px. |
| Isotipo para documentos | `docs/brand/logo-mark.png` (512 px) | Igual, más grande. |
| Icono de la app (ventana, barra de tareas, avisos, instalador) | `src-tauri/icons/source.png` → `pnpm tauri icon src-tauri/icons/source.png` | Cuadrado redondeado propio (radio 20 %, `#0D0F14`) con el isotipo en la misma proporción y posición que el original; sin esquinas opacas. |
| Favicon (vite y referencia Electron) | `ui/public/favicon.png` | Copia de `icons/64x64.png`. |

`pnpm tauri icon` también genera iconos de Android e iOS; no se guardan porque la app es solo de escritorio.
