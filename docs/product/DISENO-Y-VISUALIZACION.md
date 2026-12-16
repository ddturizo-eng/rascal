# Diseño y visualización · propuesta de diciembre 2026

Fecha: 2026-12-16 · Complementa a [MEJORAS-2026-12](MEJORAS-2026-12.md) · Parte de [VISION.md §H](VISION.md) y [PRODUCT_BLUEPRINT.md §9](PRODUCT_BLUEPRINT.md)

Rascal debe potenciar lo que el usuario ya sabe hacer y quitarle el trabajo mecánico. En diseño, ese trabajo es buscar referencias, capturarlas, describírselas al agente y revisar a ojo si el resultado se parece. En backend, es reconstruir mentalmente qué pasó en una petición, qué tocó un agente y cómo quedó el esquema. Este documento propone cómo cerrar ambos ciclos con evidencia, usando lo que ya existe en el ecosistema en diciembre de 2026.

Ninguna propuesta está aceptada. Las que dependen de herramientas de terceros indican qué falta verificar.

## La idea central: un ciclo cerrado con evidencia

Hoy las herramientas de IA para UI resuelven pasos sueltos: unas generan diseños, otras extraen estilos, otras critican capturas. El valor de Rascal es encadenarlos dentro de una tarea, con un artefacto verificable en cada paso:

```text
Referencia ─▶ Extracción ─▶ Brief visual ─▶ Agente implementa ─▶ Captura ─▶ Comparación ─▶ Corrección ─▶ Aprobación humana
(captura,     (tokens,       (DESIGN.md +    (worktree del        (viewport   (diff medible +  (nuevo turno     (gusto final:
 URL, notas)   DESIGN.md)     criterios)      intento)             fijo)       crítica visual)   con evidencia)   siempre del usuario)
```

El mismo principio sirve para el backend: cada intento deja trazas, un mapa de lo que tocó y el cambio de esquema, no solo un diff de texto.

---

## Parte A · Diseño

### A1. Biblioteca de hallazgos

La bolsa del mapache del isotipo (Blueprint §4.5) puede ser literal: una biblioteca global y por proyecto donde todo lo que el usuario encuentra queda guardado con su procedencia.

**Captura guiada por el usuario, no raspado masivo.** El usuario navega Dribbble, Behance, Mobbin o cualquier sitio en el Chromium con perfil persistente del spike 6, con su sesión. Un atajo guarda lo que está viendo: captura a viewport fijo, URL, título, fecha y nota. No se raspan catálogos ni se descargan en masa:
- Los términos de Mobbin (mayo de 2026) restringen el uso comercial sin consentimiento.
- No pude confirmar que la API de Dribbble permita buscar o leer shots públicos.
- Mobbin ofrece API REST oficial solo en planes Team y Enterprise. Si el usuario lo contrata, es la vía permitida para Mobbin.

**Buscar por parecido, no por carpeta.** Embeddings de imagen locales con SigLIP 2, que según una guía acepta consultas de texto en 109 idiomas, también en español. Se ejecutan con ONNX Runtime en Rust, como hace `picvec`, y se guardan en SQLite. Ejemplos: "hero oscuro con tipografía grande" o "más como esta captura". Un estudio sobre recuperación de imágenes encontró que SigLIP supera por poco a CLIP. Coste: un modelo de unos cientos de MB, cargado bajo demanda. Encaja con el nodo Linux, que puede indexar mientras el PC principal duerme.

**Etiquetado automático** opcional con el agente: tipo de pantalla, paleta dominante y componentes visibles. Siempre editable.

**Licencias.** Cada hallazgo guarda sus condiciones de uso. Referenciar no da permiso para copiar código, imágenes o marca (Blueprint §9.1); la UI lo recuerda al usar una referencia en un brief.

### A2. Extracción: de referencia a tokens y DESIGN.md

**DESIGN.md** es la especificación abierta de Google Labs (nacida en Stitch, Apache 2.0) para describir un sistema de diseño a los agentes: colores, tipografía, espaciado, componentes, principios y límites. Funciona con Claude Code, Codex, Cursor y Gemini CLI. Su paquete oficial (`@google/design.md`) valida el archivo y exporta tokens.

Propuesta en dos direcciones:
1. **Desde una referencia:** extraer los estilos calculados de la página capturada (colores, escalas tipográficas, espaciado, radios y sombras) a tokens W3C DTCG y a un borrador de DESIGN.md. `dembrandt` hace esto con Playwright; `extract-design-system` lo ofrece como CLI, skill y MCP. Rascal puede invocarlos como herramientas o portar la parte de estilos calculados, que es pequeña. El resultado describe la dirección visual (ritmo, jerarquía, proporciones), no un clon.
2. **Desde el proyecto:** mantener un `DESIGN.md` vivo en cada repo como contrato visual para los agentes. Rascal lo valida (lint del paquete oficial) en los checks del intento y avisa si un cambio introduce colores o tamaños fuera de los tokens.

**Aplicarlo a Rascal mismo:** generar el `DESIGN.md` de Rascal desde `docs/brand/tokens.css` y `DESIGN_DIRECTION.md`. Es la primera prueba real del flujo y evita la "estética genérica de shadcn" que ADR-007 marca como riesgo.

### A3. Brief visual

Paquete de contexto para el agente (Blueprint §5.4) generado desde la tarea:
- `DESIGN.md` del proyecto, más los tokens extraídos de las referencias elegidas.
- Capturas de referencia, con lo que se toma de cada una ("el ritmo vertical de esta", "la jerarquía de precios de aquella").
- Viewports objetivo (por ejemplo 1440, 768 y 390).
- **Criterios medibles**, porque son los que una máquina puede comprobar: contraste AA, ningún color fuera de los tokens, alturas de línea de la escala y sin desbordamiento horizontal a 390 px.

### A4. Comparación visual con evidencia

Hay dos preguntas distintas y cada una necesita su herramienta:
- **¿Cambió algo o se rompió?** Comparación determinista: diff de píxeles y de estructura entre capturas del mismo viewport, estilos calculados contra los tokens y auditoría de accesibilidad (axe y contraste). El mismo input da el mismo número, así que puede bloquear una tarea. `one-shot-ui` muestra este enfoque (puntuaciones de píxel, layout, color y tipografía, más el CSS a corregir).
- **¿Se ve bien? ¿Respeta la intención?** Crítica con un modelo de visión: comentarios anclados a regiones de la captura, como en la investigación UICrit y la de prompting iterativo. Tiene límites conocidos:
  - El modelo pierde texto pequeño, bordes de 1 px y huecos de padding.
  - Puede decir "se ve bien" cuando no lo está.
  - No puede calcular un contraste.

  Por eso la crítica **propone**, una segunda pasada confirma o descarta, y solo lo medible bloquea.

El ciclo de corrección (Blueprint §8.4) envía al agente quejas concretas y medibles con el par de capturas antes/después. La aprobación estética final siempre es del usuario (Blueprint §9.4).

### A5. Figma, opcional

El servidor MCP remoto de Figma permite a Claude Code y Codex **escribir en el lienzo** (`use_figma`: frames, componentes, variables y auto layout), en beta gratuita que pasará a ser de pago por uso. Requiere un asiento Full para escribir fuera de borradores. Hay reportes de la herramienta desapareciendo de la lista de algunos clientes. Rascal no lo necesita para su ciclo, pero un intento puede habilitarlo por proyecto para quien diseñe en Figma.

### A6. Vista previa dentro de Rascal

En Tauri 2, los webviews hijos (multiwebview) siguen detrás de la feature `unstable`; no encontré anuncio de estabilización en 2026. Para el spike 6:
- Preview en una `WebviewWindow` aparte (estable) o en la ventana de Playwright.
- No construir el layout Design sobre una API inestable.

---

## Parte B · Visualización del desarrollo y del backend

### B1. Trazas de tus servicios, gratis al arrancarlos

Rascal ya lanza los servicios del proyecto (spike 3). Al lanzarlos puede inyectar `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_SERVICE_NAME` y `OTEL_RESOURCE_ATTRIBUTES` (con `task_id`/`attempt_id`) y abrir un visor de trazas local. Next.js tiene instrumentación OpenTelemetry integrada, y la mayoría de los backends tienen SDK.

- **Visor:** el dashboard de Aspire funciona solo, en un contenedor, con cualquier lenguaje que hable OTLP. Desde la versión 13.2 (marzo de 2026) exporta trazas, spans y logs a JSON y tiene API de telemetría de solo lectura. Limitación: no guarda nada al reiniciarse.
- **Ganancia:** el usuario ve cada petición (ruta, consulta a la base, llamada externa y tiempos) sin configurar nada por proyecto. El agente también puede leer esas trazas, vía la API, para diagnosticar un fallo con datos y no con suposiciones.
- **Con MEJORAS §8:** la telemetría de Claude y Codex va al mismo colector, y queda una línea de tiempo con lo que hizo el agente y lo que hizo la app.

### B2. Mapa de arquitectura verificable

Las herramientas actuales (CodeBoarding, Archify, GitDiagram, CodeViz y otras) generan mapas interactivos desde el código. El enfoque de Archify es el que encaja con Rascal: **el agente describe componentes y relaciones en un JSON estructurado y un renderizador determinista lo dibuja**. Así se evitan componentes inventados en el dibujo, y el JSON se puede revisar y versionar.

Propuesta:
- Guardar el mapa en el repo (`docs/architecture.json`) y dibujarlo en un panel de Rascal, con cada nodo enlazado a sus carpetas.
- En cada intento, **marcar qué componentes tocó el diff**. La revisión empieza por "este cambio tocó Auth y la API de pagos", no por 40 archivos.
- Actualizar el mapa es una tarea más, con revisión humana: no es un efecto secundario silencioso.

### B3. Esquema de base de datos y migraciones

Liam ERD (Apache 2.0) genera diagramas entidad-relación interactivos desde PostgreSQL, Prisma o Drizzle, y tiene CLI. Rascal puede mostrar el esquema del proyecto y, en revisión, **el antes y el después del intento**: tablas, columnas y relaciones nuevas resaltadas. Una migración es de lo más caro de revisar mal; verla dibujada cambia la revisión.

### B4. Paquete de evidencia en la revisión

El layout Review (Blueprint §4.3) junta lo anterior en una sola vista por intento:
1. Componentes tocados en el mapa.
2. Diff.
3. Cambio de esquema.
4. Checks y tests con su salida.
5. Trazas de la ejecución de los tests.
6. Capturas antes/después y la comparación visual.
7. Coste y tiempo del agente.

Esto es lo que ninguna de las herramientas paralelas revisadas en MEJORAS §2 ofrece hoy: allí la revisión es un diff y un botón de merge.

### B5. Tareas y agentes en el tiempo

- Grafo de dependencias de tareas (Blueprint §5.3), con estado y responsable.
- Línea de tiempo en vivo de los intentos: qué agente, qué tarea, en qué estado, cuánto lleva, dónde está bloqueado.

Es la vista para "lanzar dos agentes y no perder el hilo" del resultado principal del MVP.

---

## Orden propuesto

| Paso | Qué | Por qué en este orden |
|---|---|---|
| 1 | Capa de intentos (MEJORAS §2) | Todo lo demás cuelga de un intento: capturas, trazas y evidencia |
| 2 | Spike 6 ampliado: Chromium con perfil persistente, captura a viewport fijo y extracción de estilos calculados | Base común de A1, A2 y A4 |
| 3 | `DESIGN.md` de Rascal desde sus tokens | Prueba del flujo A2 sobre el propio proyecto, y pule la UI de Rascal |
| 4 | Trazas OTel al lanzar servicios, con el dashboard de Aspire (B1) | Bajo coste y valor inmediato en cualquier proyecto |
| 5 | Biblioteca de hallazgos con búsqueda por embeddings (A1) | Requiere captura (2) y almacenamiento |
| 6 | Comparación visual determinista y crítica asistida (A4) | Requiere captura, tokens e intentos |
| 7 | Mapa de arquitectura, ERD y paquete de evidencia (B2–B4) | Se apoya en intentos, checks y trazas |

## Fuentes

- DESIGN.md: [anuncio de Google](https://blog.google/innovation-and-ai/models-and-research/google-labs/stitch-design-md/?linkId=61549168), [especificación](https://raw.githubusercontent.com/google-labs-code/design.md/main/docs/spec.md), [guía de Better Stack](https://betterstack.com/community/guides/ai/design-md-ai/)
- Extracción de estilos: [dembrandt](https://github.com/dembrandt/dembrandt), [extract-design-system](https://github.com/arvindrk/extract-design-system), [figsniff](https://github.com/avenbreaks/figsniff)
- Figma: [MCP server](https://developers.figma.com/docs/figma-mcp-server/), [write to canvas](https://developers.figma.com/docs/figma-mcp-server/write-to-canvas), [anuncio](https://www.figma.com/blog/the-figma-canvas-is-now-open-to-agents/), [reporte de herramienta ausente](https://forum.figma.com/report-a-problem-6/use-figma-write-to-canvas-tool-missing-read-tools-work-fine-full-seat-56176)
- Referencias y términos: [términos de Mobbin](https://mobbin.com/terms), [Mobbin](https://mobbin.com/index.md), [términos de Dribbble](https://dribbble.com/terms)
- Búsqueda por imagen: [picvec](https://github.com/arcnem-ai/picvec), [guía de modelos de embeddings](https://roboflow.com/blog/best-image-embedding-models), [estudio ViT/CLIP/SigLIP](https://arxiv.org/html/2410.14969v1), [SigLIP 2 multimodal](https://www.elastic.co/search-labs/blog/multimodal-search-siglip-2-elasticsearch)
- Crítica y comparación visual: [UICrit](https://arxiv.org/html/2407.08850v3), [prompting iterativo para crítica](https://arxiv.org/html/2412.16829v2), [DiffSpot](https://huggingface.co/papers/2605.29615.md), [CANVAS](https://arxiv.org/html/2511.20737v2), [one-shot-ui](https://raw.githubusercontent.com/tn0123/one-shot-ui/HEAD/README.md), [desarrollo guiado por capturas](https://www.digitalapplied.com/blog/screenshot-driven-ui-development-vision-models-2026), [fallos de evaluación visual](https://levelup.gitconnected.com/the-silent-killer-of-agentic-loops-visual-evaluation-failure-535095c2f5fb)
- Tauri: [API de webview (unstable)](https://tauri.app/reference/javascript/api/namespacewebview/), [anuncio de v2 beta](https://v2.tauri.app/blog/tauri-2-0-0-beta/)
- Trazas: [dashboard de Aspire standalone](https://learn.microsoft.com/dotnet/aspire/fundamentals/dashboard/standalone), [Aspire 13.2](https://devblogs.microsoft.com/aspire/aspire-dashboard-improvements-export-and-telemetry/)
- Arquitectura: [Archify](https://betterstack.com/community/guides/ai/archify-architecture/), [CodeBoarding](https://pypi.org/project/codeboarding/0.10.1/), [GitDiagram](https://docsearch.algolia.com/mcp/docs/repo/ahmedkhaleel2004/gitdiagram), [CodeViz](https://dataconomy.com/tools/codeviz/)
- Esquema: [Liam ERD](https://liambx.com/docs), [drizzle-erd](https://github.com/rorz/drizzle-erd), [prisma-erd-generator](https://fr.github.com/keonik/prisma-erd-generator), [resumen de Bytebase](https://www.bytebase.com/blog/top-database-schema-diagram-tools/)
