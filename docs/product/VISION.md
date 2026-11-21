# RASCAL — Visión original completa, diagnóstico del usuario y contrato de producto

> **Versión:** 1.1 — reconstrucción fiel de la idea original, anterior a cualquier reducción automática del MVP. La v1.1 añade las aclaraciones del usuario del 20/11/2026 (§21) y las opciones de stack (§22).  
> **Fecha de referencia:** 20 de noviembre de 2026.  
> **Origen:** tres rondas de preguntas y respuestas del usuario, decisiones y aclaraciones posteriores, y `RASCAL_PRODUCT_BLUEPRINT.md` (versión 0.1, 675 líneas).  
> **Propósito:** recuperar el **porqué**, **para quién**, **cómo debe sentirse**, **qué problemas resuelve** y **qué capacidades se esperan** de Rascal. No es un ticket para implementar todo sin validar.  
> **Advertencia para agentes:** **NO RESUMIR ESTE ARCHIVO NI REEMPLAZAR LA VISIÓN POR UN MVP MÁS PEQUEÑO SIN APROBACIÓN DEL USUARIO.** Una implementación parcial no equivale al producto completo. Consultar este documento como fuente de requisitos de experiencia y necesidades del usuario. Las decisiones técnicas aún propuestas deben tratarse como propuestas.

---

# 0. Cómo leer este documento y qué está confirmado

Las etiquetas que se usarán en todo el documento tienen el siguiente significado:

- **[USUARIO CONFIRMÓ]**: algo que el usuario declaró explícitamente en las entrevistas o durante la conversación.
- **[VISIÓN DEL USUARIO]**: experiencia deseada; no implica que una API o proveedor la permita hoy.
- **[PROPUESTA]**: solución explorada por el asistente, que el usuario todavía no aprobó como diseño técnico final.
- **[POR VALIDAR]**: una capacidad, integración, producto, costo, arquitectura o comportamiento que necesita prueba técnica o decisión expresa.
- **[POSTERIOR, NO DESCARTADO]**: capacidad que forma parte de la visión completa y puede quedar fuera de una entrega inicial; no significa que el usuario la haya renunciado.

**Regla principal:** los deseos del usuario tienen precedencia como descripción del problema, pero **no** constituyen evidencia de que existan APIs capaces de implementarlos. Si algo no puede hacerse exactamente, registrar la brecha y proponer un mecanismo verificable o una alternativa. Nunca ocultar el incumplimiento detrás de una UI simulada.

**Rascal** es nombre provisional de uso personal. La búsqueda de marca, registro ante la SIC en clases 9/42, dominios comerciales, monetización y distribución pública fueron expresamente pospuestos. La mascota elegida conceptualmente es un mapache ingenioso; el isotipo final no quedó aprobado de forma definitiva.

---

# 1. El origen de la idea: NO era hacer otro IDE

## 1.1 Situación que provocó el proyecto

**[USUARIO CONFIRMÓ]** El usuario observaba herramientas tipo **Deska** y **Orca**, pero sintió que la versión anterior de su herramienta personal —en conversaciones llamada Roster, y luego replanteada como Rascal— corría el riesgo de convertirse solo en “una herramienta de desarrollo” o dashboard de agentes. Eso sería insuficiente: seguiría usando muchas otras aplicaciones para diseñar, investigar, revisar, ejecutar proyectos, validar código y gestionar trabajo.

Quería algo **adaptado exactamente a su propia forma de trabajar**, no un clon funcional o visual de herramientas existentes. La idea no es competir inicialmente como producto comercial: es **resolver primero las fricciones de un desarrollador full-stack que también diseña productos, investiga, automatiza y gestiona proyectos**.

**[USUARIO CONFIRMÓ]** Es un desarrollador acostumbrado a proyectos con frontend, backend, infraestructura y bases de datos; usa Windows como entorno principal. Trabaja frecuentemente en Next.js para interfaces, con GitHub, Docker/WSL, scripts `.bat` y documentación Markdown. Utiliza agentes IA en aplicaciones de escritorio y flujos de trabajo tipo agente / cowork, y a veces tiene varios disponibles: **Claude Code, Codex y potencialmente OpenCode**.

Su mayor frustración NO es solamente que “el agente programe lento”: es la **fragmentación operativa**. Para hacer una tarea debe ubicar la documentación, abrir terminales, iniciar servicios, consultar el roadmap, cambiar entre agentes, mirar GitHub, revisar diffs, entrar al navegador, pasar enlaces, ejecutar pruebas y comprobar que el resultado se vea y funcione bien.

## 1.2 Declaración de producto en lenguaje natural

> **Rascal es mi lugar de trabajo para construir software con agentes de IA. Abro un proyecto y encuentro allí tareas, contexto, repositorio, archivos, terminales, servicios, sesiones de distintos agentes, vista previa y controles de calidad. Puedo delegar trabajo en paralelo, recibir resultados verificables, hacer que agentes diferentes se revisen y mantener el control de las decisiones importantes. No quiero perder tiempo administrando ventanas ni repitiendo instrucciones. Quiero aprovechar mis herramientas y suscripciones actuales, y más adelante continuar o supervisar ciertos trabajos desde mi teléfono o un pequeño servidor Linux.**

Esta declaración es una síntesis fiel de las respuestas del usuario, no una cita textual única.

## 1.3 Qué significa que Rascal “automatice el flujo”

Rascal no debe ser únicamente una UI para iniciar `claude` y `codex` en dos terminales. Debe vincular **intención → tarea → agente → ejecución → cambio → pruebas → revisión → aprobación → estado actualizado**, conservando documentación y evidencia.

Una buena experiencia de Rascal reduce o elimina pasos de coordinación manual SIN falsificar que una tarea está terminada. Si muestra dos terminales y un Kanban que hay que actualizar a mano, recrea el problema en una ventana más bonita.

## 1.4 Diferenciación prevista

- Centralización **y continuidad** entre actividades, no solo colocalización visual.
- Tareas estructuradas con IDs, dependencias y estados conectadas a ejecuciones reales.
- Coordinación entre proveedores distintos, sin depender de que un solo modelo sea juez y parte.
- Alta exigencia de producto visual, arquitectura, mantenibilidad, rendimiento y QA.
- Capacidad de investigar y construir interfaces a partir de referencias existentes, como actividad central del trabajo.
- Futuro acceso móvil y nodo Linux doméstico, sin comprometer el enfoque local-first.

---

# 2. Diagnóstico original: las TRES rondas de preguntas y las respuestas

Esta sección es deliberadamente extensa: muestra la evidencia detrás de las funcionalidades, para que un agente no pierda el contexto al comprimir la conversación.

## RONDA 1 — Descubrir el flujo real

### Pregunta 1. ¿Cómo comienza normalmente un proyecto?

**Respuesta [USUARIO CONFIRMÓ]:** parte de una idea e investigación. Usa ChatGPT y navegación web para elaborar temas/preguntas, analizar competencia, buscar referencias visuales en Behance, Dribbble, Pinterest, Mobbin y otras fuentes y, cuando hace falta, llevar a cabo una investigación más profunda (*deep research*). El inicio de un proyecto no es abrir un editor: es descubrir qué construir, por qué, con qué referentes y cómo se compara con otras soluciones.

**Implicación para Rascal:** el proyecto tendrá **fase de investigación y definición**, no solo carpeta de código y sesiones de terminal. Más adelante necesita una biblioteca de referencias global y específica por proyecto, con investigación vinculada a decisiones y tareas.

### Pregunta 2. ¿Cómo utilizas actualmente los agentes de IA?

**Respuesta [USUARIO CONFIRMÓ]:** utiliza Claude y ChatGPT/Codex frecuentemente desde aplicaciones de escritorio o modos agente/cowork. Ha dejado de depender tanto de la terminal para usar agentes porque cambiar entre terminales lo desorganiza. Claude suele rendirle mejor en diseño, UX y calidad visual; Codex le parece útil para lógica y programación, aunque puede usar cualquiera para más de un rol. También contempla OpenCode y tener **dos o tres proveedores** disponibles.

**Implicación:** no fijar “Claude diseña y Codex programa” como restricción de producto. El sistema debe permitir **recomendar y seleccionar proveedor por tarea**, pero la integración se debe comprobar para cada proveedor y superficie (CLI, SDK, App Server, etc.).

### Pregunta 3. ¿Cómo es tu proceso de diseño?

**Respuesta [USUARIO CONFIRMÓ]:** es extenso y manual. Busca referencias (Behance, Dribbble, Pinterest, Mobbin, entre otras), captura pantallas, inspecciona páginas, a veces extrae HTML/CSS/recursos mediante herramientas o extensiones, y reconstruye el diseño en su framework (normalmente Next.js). Tiene una skill o flujo llamado **website-forensics** para analizar y reconstruir referencias. Busca componentes en bibliotecas como **React Bits**, **Canvas UI** y recursos relacionados con **Radix UI**, y pega enlaces a los agentes para que revisen el código fuente o patrones de los componentes.

**Implicación:** el diseño requiere un flujo de investigación → referencias → inspección → selección de componentes → implementación → comparación → iteración. El producto NO debería tratar “Design” como una galería decorativa añadida al final.

### Pregunta 4. ¿Qué tareas repites constantemente?

**Respuesta [USUARIO CONFIRMÓ]:** abrir PR en GitHub para revisar, volver a mirar roadmaps, commits, capturas, QA, pruebas E2E, cambiar de carpeta, abrir terminales, inspeccionar Docker y gestionar varias ventanas. Desea un gestor de tareas visual tipo Jira, pero más práctico para sí mismo, con **código de tarea, descripción, responsable, dependencias y estado** (`pendiente`, `en curso`, `terminada`, etc.). Quiere que el estado se actualice cuando corresponda, sin tener que pedirle constantemente al agente “marca la tarea”. Se pregunta si usar Obsidian o integrar Markdown de una forma más útil.

**Implicación:** **gestión de tareas y sincronización de estado son funcionalidad esencial**, no decoración. El cierre debe estar respaldado por evidencias; los agentes no deberían cambiar estados arbitrariamente. La integración de Git y PR se puede hacer mediante herramientas existentes; no es “imposible” automatizar la consulta o preparación del PR, aunque permisos y aprobaciones varían.

### Pregunta 5. ¿Qué es lo que más te frustra?

**Respuesta [USUARIO CONFIRMÓ]:** demasiados programas y ventanas; tener que recordar dónde está cada cosa, copiar/pegar material; esperar a un agente sin darse cuenta de que terminó o necesita intervención; resultados de IA visualmente “AI slop” y genéricos; repetir requisitos sobre composición, profundidad, iluminación, tipografía, jerarquía visual, experiencia de producto, arquitectura limpia, rendimiento y mantenibilidad. No quiere que la IA solo produzca software “que corre”, sino software sostenible y visualmente excelente.

**Implicación:** avisos de estado, **reglas de calidad persistentes por proyecto**, comparadores visuales, evidencias de implementación y control de calidad de arquitectura son parte del valor del sistema.

### Pregunta 6. ¿Cómo sería un día ideal?

**Respuesta [USUARIO CONFIRMÓ]:** abrir **una aplicación de escritorio** (o la modalidad técnicamente adecuada) que contenga lo necesario para trabajar en proyectos completos, sin perder capacidad de control humano. Desea supervisión y cierta interacción con agentes desde teléfono. Valora skills/plugins e integraciones creativas (Figma, Canva, scraping, recursos). No pretende dar autonomía ilimitada para borrar archivos, secretos, bases de datos ni elementos críticos. Usa Docker con cuidado porque iniciar/reiniciar Docker Desktop desde IA ha ocasionado problemas de WSL que quedan ejecutándose. Consideró Rust o Go por rendimiento, sin tener certeza de que sean necesarios.

**Implicación:** app **local-first**, escritorio prioritario; móvil futuro; seguridad explícita; stack elegido por viabilidad, no moda; Docker no autoarranca ni se repara con comandos destructivos sin permiso.

## RONDA 2 — Preferencias de interacción y capacidades

### Pregunta 1. ¿Qué debe verse al abrir un proyecto?

**Seleccionó [USUARIO CONFIRMÓ] TODAS estas áreas:** tareas y prioridades; Git, ramas y PR; explorador de archivos; terminales y servicios; sesiones activas de agentes; vista previa de la aplicación; documentación y decisiones.

**Interpretación:** no significa meter todo simultáneamente en una ventana saturada. Significa que debe ser **accesible e integrado desde el mismo workspace** mediante paneles y vistas adaptables.

### Pregunta 2. ¿Cómo organizar varios proyectos?

**Respuesta:** **espacios de trabajo separados**, con estado propio y persistente.

### Pregunta 3. ¿Qué interfaz de terminal?

**Seleccionó:** procesos visibles con estado y logs; terminal tradicional integrada; terminal asociada a cada agente; comandos frecuentes como acciones rápidas. No eligió una experiencia que esconda totalmente la terminal.

### Pregunta 4. ¿Cómo asignar tareas a agentes?

**Seleccionó:** que el sistema sugiera el agente; ejecutar tareas paralelas; transferir tareas entre agentes; encadenar tareas mediante dependencias. **No eligió** como objetivo central que él tenga que asignar manualmente cada paso.

**Punto crucial:** sugerencias ≠ autoridad completa. El sistema puede sugerir y automatizar dentro de reglas; no puede asignar capacidades que un proveedor no soporte.

### Pregunta 5. ¿Qué acciones permitir sin aprobar cada vez?

**Seleccionó:** leer archivos y documentación; ejecutar pruebas locales; preparar commits; crear tareas y actualizar estados; generar capturas y reportes.

**NO seleccionó como permitidas automáticamente:** modificar código de manera irrestricta, crear worktrees sin permiso como política universal, ejecutar commits/push destructivos o todo sin aprobación.

**Matiz:** la aplicación será inútil si pide permiso por cada interacción cotidiana; se necesitan políticas granulares y configurables, diferenciando lectura, prueba, edición aislada y operaciones peligrosas.

### Pregunta 6. ¿Cómo recibir alertas?

**Seleccionó:** notificaciones de escritorio y teléfono. Evitar spam por eventos triviales.

### Pregunta 7. ¿Qué hacer al encontrar una referencia web/componente?

**Seleccionó TODO:** guardar URL/capturas; extraer estructura y estilos accesibles; analizar tipografía, espaciado y colores; guardar recursos en proyecto; comparar con implementación; generar instrucciones para agente.

### Pregunta 8. ¿Qué mejorar primero en diseño?

**Seleccionó:** comparación visual con referencias; detección de UI genérica; búsqueda de componentes reutilizables; accesibilidad y responsive; revisión de jerarquía y composición. No eligió entonces una opción explícita de “aplicación automática completa del design system”, aunque sí quiere reglas de diseño persistentes.

### Pregunta 9. ¿Qué QA debe pasar antes de cerrar una tarea?

**Seleccionó TODO:** Playwright E2E; comparación visual; revisión de seguridad; rendimiento y accesibilidad; integración y API; pruebas unitarias; lint y TypeScript; diff y PR.

**Interpretación:** se exige sistema de QA completo como **visión**, pero las verificaciones deben ser **pertinentes al tipo de cambio**, no necesariamente ejecutar el universo de pruebas en cada cambio.

### Pregunta 10. ¿Qué debería controlarse desde teléfono?

**Seleccionó:** ver tareas/progreso; leer y responder a agentes; aprobar/rechazar acciones; iniciar tareas; alertas de errores; revisar servicios. No seleccionó editar código desde pantalla pequeña ni inspeccionar diffs exhaustivos en móvil como prioridad expresa.

### Pregunta 11. ¿Dónde guardar conocimiento?

**Respuesta:** combinación de Markdown y documentación indexada. Los archivos existentes no deberían perderse ni copiarse ciegamente a una base propietaria.

### Pregunta 12. Otras necesidades

**Respuesta:** sin comentarios adicionales.

## RONDA 3 — Casos y decisiones de producto

### Pregunta 1. Cuéntame un proyecto reciente real

**Respuesta [USUARIO CONFIRMÓ]:** trabajando en **Averyn** (también mencionado como Avery), necesitaba abrir el proyecto en Visual Studio Code para consultar el roadmap y las tareas. Los agentes a veces habían hecho el código pero **no habían marcado la tarea**; debía pedirlo manualmente o descubrir que ya estaba completada. Le tocaba hacer pruebas manuales porque había login y credenciales, en lugar de ejecutar flujos automatizados con Playwright. Debía abrir su agente de código, iniciar el proyecto mediante varias terminales o un `.bat`, revisar GitHub y otros archivos, comprobar que cada parte funcionara.

**Implicación:** este es el **proyecto piloto ideal** para validar Rascal. Cualquier MVP que no resuelva al menos parte considerable de este caso está mal enfocado.

### Pregunta 2. ¿Cómo deben colaborar agentes?

**Respuesta [USUARIO CONFIRMÓ]:** desea que agentes como Claude y Codex (o OpenCode) puedan comunicarse como un equipo con relación de coordinación, por ejemplo “papá e hijo o hermanos”: uno puede delegar o pedir a otro que haga trabajo especializado. Quiere **paralelismo real**, no que uno espere sin motivo al otro. El agente responsable debería revisar resultados, pero también considera valioso que **otro proveedor haga revisión cruzada independiente**: un modelo evaluando su propio código puede pasar por alto problemas; otro podría detectarlos.

**Implicación:** la colaboración **no es simplemente abrir dos chats**. Se requieren responsabilidades, tareas, estado compartido, paquetes de transferencia, coordinación de dependencias, informes y mecanismos verificables de integración. No prometer que un segundo proveedor garantiza ausencia de errores.

### Pregunta 3. ¿Qué pantalla ideal y editor integrado?

**Respuesta [USUARIO CONFIRMÓ]:** no tiene preferencia técnica fijada y pidió recomendación.

**[PROPUESTA]** layouts acoplables por actividad (`Build`, `Design`, `Review`) y editor externo VS Code para edición manual profunda. Sin construir otro VS Code.

### Pregunta 4. ¿QA autónomo con correcciones reiteradas?

**Respuesta [USUARIO CONFIRMÓ]:** dispuesto a automatizar si el sistema de QA es riguroso y sabe **qué métricas/casos deben cumplirse**; exige pruebas E2E con Playwright o equivalente, detectar bugs, seguridad y rendimiento; pidió recomendación técnica.

**[PROPUESTA]** tres niveles: checks deterministas; QA funcional/visual; revisor asistido por IA. Los ciclos de corrección deben tener un límite, evidencias y escalado humano.

### Pregunta 5. ¿Biblioteca de investigación global o por proyecto?

**Respuesta:** **ambas**. Algunas referencias sirven en muchos proyectos; otras son específicas. Una referencia del proyecto puede promoverse a biblioteca global cuando tiene sentido.

### Pregunta 6. ¿Suscripciones, APIs y costos?

**Respuesta [USUARIO CONFIRMÓ]:** desea aprovechar al máximo suscripciones actuales; desconocía que integraciones de APIs podían tener facturación separada. Busca un camino económico y viable. Consideró usar máquina virtual Linux o servidor propio para evitar costos innecesarios.

**Implicación:** no suponer que pagar Claude/ChatGPT proporciona acceso ilimitado por API, ni que todas las funciones de la app escritorio oficial son embebibles. Verificar condiciones y alternativas; no diseñar el MVP suponiendo APIs pagas obligatorias si existen rutas oficiales compatibles con su plan.

### Pregunta 7. ¿Qué pasa si se suspende o apaga el PC principal?

**Respuesta [USUARIO CONFIRMÓ]:** quiere aprovechar **un computador antiguo como servidor permanente** y controlar parte del trabajo desde teléfono; la continuidad con PC principal apagado es una aspiración real. Espera poder dar instrucciones si un agente necesita aprobación o falla una prueba.

**[ACLARACIÓN TÉCNICA]** un PC antiguo conectado a casa **no es nube pública**. Una tarea solo sigue funcionando cuando el nodo donde se ejecuta permanece encendido y cuenta con archivos, dependencias, acceso autorizado y conectividad necesarios. No existe traslado automático de un proceso Windows ya iniciado a Linux.

### Pregunta 8. ¿Qué fricción eliminarías primero?

**Respuesta textual central:** “**no quiero tener tantas terminales o ventanas abiertas de forma independiente, sino en un solo entorno, y poder comunicar a los dos agentes**”.

**ESTA RESPUESTA ES EL NORTE DEL MVP**. Si el primer resultado exige seguir abriendo manualmente muchas terminales y copiar/pegar entre proveedores, no resuelve la necesidad número uno.

---

# 3. Los requisitos de experiencia que NO deben diluirse

## 3.1 Un entorno único, no un IDE nuevo

Rascal debe sentirse como el centro de trabajo diario. El usuario abre Rascal, elige un proyecto y encuentra:

1. Roadmap/tareas y prioridades.
2. Git, ramas y PR.
3. Archivos y acceso a documentación.
4. Terminal real, procesos y servicios.
5. Agentes y sesiones activas, con estado y alertas.
6. Vista previa de la aplicación en ejecución.
7. Calidad: pruebas, diffs, capturas y revisiones.
8. Acceso a decisiones/documentación y, con el tiempo, referencias de diseño.

**La exigencia es accesibilidad unificada, no mostrar 8 paneles de igual tamaño al mismo tiempo.** Se habló de **espacios separados por proyecto**, paneles ajustables, pestañas y layouts guardados por actividad.

## 3.2 Los agentes deben convertirse en compañeros coordinados

Visión: asignar objetivos de mayor nivel y que Rascal permita distribuir subtareas entre agentes especializados, trabajar de forma paralela cuando no haya dependencias, consultar bloqueos y pedir revisión a otro proveedor. La jerarquía “papá/hijo” era una metáfora del usuario, no una obligación de implementar agentes con parent-child recursivo.

**NO** es adecuado simular comunicación escribiendo “Claude delegó en Codex” si en realidad solo se ejecutó una instrucción sin eventos ni trazabilidad.

Rascal debería dejar claro:

- Quién ejecuta cada tarea y con qué proveedor/modelo, cuando esa información esté disponible.
- Qué instrucciones recibió.
- Qué puede hacer bajo qué permisos.
- Qué archivos o worktree utiliza.
- Qué terminó, qué no y qué requiere intervención.
- Qué evidencias genera.
- Cuándo revisó un segundo agente y qué hallazgos produjo.

## 3.3 Trabajo paralelo sin pisar código

El usuario no quiere esperar innecesariamente una ejecución secuencial. El sistema debe **detectar dependencias** y permitir paralelismo en tareas independientes, con aislamiento adecuado para cambios concurrentes. `git worktree` fue sugerido como mecanismo, pero hay que validar el flujo real del repositorio y los conflictos de archivos.

No prometer “paralelo” si ambos agentes modifican el mismo árbol sin aislamiento o si un único runtime bloquea toda la UI.

## 3.4 Roadmap vivo y coherente con implementación

Los roadmaps existentes son valiosos y tienen IDs, responsables, dependencias y estados. **No destruirlos ni convertirlos silenciosamente a un tablero manual paralelo.** La pregunta arquitectónica de la **fuente canónica** sigue abierta: ¿Markdown existente? ¿SQLite? ¿modelo híbrido con sincronización explícita? Esta decisión es **[POR VALIDAR]**.

El sistema debería distinguir al menos `pendiente`, `lista`, `en curso`, `bloqueada`, `en revisión`, `en QA`, `cambios solicitados`, `terminada`, `cancelada`. Los estados internos pueden cambiar mientras haya semántica verificable y migración clara.

**Un agente que diga “terminé” no basta para marcar `done`.** Puede proponer una transición o adjuntar evidencias. Los checks y política de revisión determinan el cierre.

## 3.5 Terminal y servicios deben facilitar el trabajo, no ocultarlo

El usuario quiere **terminal real** y también **vista de servicios** con salud, PID/estado, puertos, logs y comandos frecuentes. Iniciar frontend, API y workers con uno o varios clics, sin repetir seis terminales; poder inspeccionar errores, copiar logs, pausar/reiniciar un servicio individual con control.

Los `.bat` y scripts previos importan como referencias. No asumir que Rascal debe ejecutarlos automáticamente al abrir un proyecto. La configuración de servicios debe ser explícita, recuperable y revisable.

**Docker Desktop/WSL es un caso delicado:** lectura y diagnóstico permitidos, pero no autoarrancar, reiniciar o cerrar procesos críticos bajo supuestos del agente.

## 3.6 La calidad visual es parte de la identidad funcional de Rascal

No considerar el diseño como tarea cosmética. El usuario se ha frustrado mucho con interfaces IA genéricas y reiteradas correcciones de tipografía, jerarquía, espacialidad, iluminación, profundidad, responsive, y selección de componentes.

A futuro Rascal debe poder guardar una referencia visual, extraer metadatos/estructura lícitamente accesible, documentar patrones y compararla con una implementación con viewport equivalente. El usuario decide si el resultado es estéticamente aceptable; la IA puede medir diferencias, orientar correcciones y revisar heurísticas.

## 3.7 QA no puede ser un “agente experto” de marketing

Se requiere **QA verificable**, con pruebas automáticas relevantes, resultados estructurados y trazabilidad al código probado. No afirmar “todo funciona” porque un modelo lo dijo. La revisión humana y las limitaciones de pruebas (hardware, credenciales, servicios externos) deben quedar claras.

## 3.8 Notificaciones que avisen de lo importante

Avisar cuando un agente termina, falla, se bloquea, necesita aprobación; cuando una prueba falla; cuando un servicio crítico cae. Primero escritorio, después móvil. Evitar spam. Los avisos deben enlazar directamente al contexto de la tarea, no solo mostrar un mensaje vacío.

---

# 4. Mapa completo de funcionalidades de la visión de Rascal

Esta sección **NO equivale al MVP comprometido**. Es el inventario de capacidades esperadas, agrupadas por problemas y fases posibles.

## A. Project & Workspace Hub

**Problema:** abrir proyectos requiere recordar carpetas, documentación, terminales, sesiones, servicios y Git.

**Experiencia deseada:**

- Registrar proyectos por ruta, nombre, stack y repositorio.
- Acceso a proyectos recientes y cambio entre workspaces separados.
- Guardar/restaurar distribución de paneles, pestañas, documentos, sesiones conocidas y servicios configurados.
- Explorador de archivos con búsqueda, abrir rutas, ver archivos de texto/documentos y abrir en VS Code cuando corresponda.
- Mostrar estado Git, rama, archivos modificados, worktrees y PR asociados.
- Preview web integrada si añade valor, sin sacrificar performance.
- Dashboards de actividad y estado con navegación hacia la fuente.
- Atajos y comandos rápidos. Estados vacíos útiles, sin decoración excesiva.

**Layouts sugeridos [PROPUESTA]:**

- `Build`: explorador, agente principal, terminal/servicios, preview opcional.
- `Review`: tarea, diff, pruebas, observaciones, aprobación.
- `Design`: referencias, navegador/preview, capturas, comparación, componentes.

**No objetivo:** clonar VS Code, reconstruir un navegador general o forzar toda la información en pantalla simultáneamente.

## B. Task & Roadmap Orchestrator

**Problema:** el roadmap de Averyn quedaba desactualizado y las dependencias requerían coordinación manual.

**Experiencia deseada:**

- Tareas con ID estable (`AVE-123`), título, descripción, responsable, dependencias, prioridad, estado, criterios de aceptación y referencias a documentación.
- Vista Kanban, lista/tabla o grafo de dependencias, según utilidad real.
- Vincular agentes/sesiones, worktrees, diffs, commits, pruebas, capturas y PR a tareas.
- Sugerir tareas independientes; detectar bloqueos y dependencias incumplidas.
- Actualizar estados basándose en eventos verificables, no solo mensajes del modelo.
- Permitir aprobación/corrección humana y registrar decisiones.
- Leer/importar roadmaps Markdown existentes y mantener una estrategia de sincronización **no destructiva**.
- Resaltar discrepancias: código implementado pero tarea pendiente; tarea marcada como terminada sin pruebas o evidencia.

**Decisión bloqueante:** dónde reside la verdad de tareas en v0.1; cómo se sincroniza con Markdown. No elegir silenciosamente una nueva DB canónica sin considerar roadmaps existentes.

## C. Multi-Agent Hub / Orquestación

**Problema:** Claude, Codex y otros funcionan en superficies desconectadas; el usuario se convierte en coordinador humano manual.

**Experiencia deseada:**

- Integrar proveedores compatibles, inicialmente Claude Code y Codex; OpenCode posteriormente si aporta valor.
- Diferenciar *aplicaciones oficiales*, *CLI*, *SDK*, *servidores locales*, *APIs pagas* y sus posibilidades reales.
- Crear y visualizar sesiones, mostrar stream/eventos, enviar instrucciones y solicitar parada cuando el proveedor lo permita.
- Mostrar quién está activo, esperando, fallando, bloqueado, en revisión, detenido o terminado.
- Asignar tareas automáticamente dentro de políticas o sugerir agente según capacidad, disponibilidad y experiencia observada.
- Distribuir subtareas paralelas si no dependen entre sí.
- Enviar paquetes de handoff entre agentes sin copiar todo el historial.
- Permitir revisor de distinto proveedor con contexto, criterios, diff y pruebas.
- Gestionar permisos de ejecución y aprobación contextual.
- Mantener historial de ejecuciones y costos o uso reportables cuando sean accesibles legítimamente.

**Suposición NO aceptada:** que Rascal podrá reutilizar o controlar sin fricción sesiones ya abiertas en las aplicaciones de escritorio comerciales. Eso debe probarse proveedor por proveedor.

## D. Context & Knowledge

**Problema:** repetir estándares de diseño, arquitectura, seguridad y mantenibilidad y perder decisiones entre conversaciones.

**Experiencia deseada:**

- Fuente documental Markdown por proyecto: README, ADR, PRD, roadmap, arquitectura, convenciones.
- Índice local buscable por texto/metadatos, reconstruible desde archivos, sin imponer Obsidian.
- Resumen contextual específico por tarea con referencias a archivos concretos y decisiones.
- Reglas reutilizables para UI, calidad de código, rendimiento, seguridad, backend, estilo editorial, etc.
- Registro de decisiones arquitectónicas y de producto con razones y alternativas descartadas.
- Distinguir contexto estable, contexto de tarea y eventos/estado de ejecución.
- Handoff con procedencia, no con narraciones improvisadas difíciles de comprobar.

## E. Terminal, Processes & Environment

**Problema:** procesos y logs dispersos; abrir el entorno es manual; WSL/Docker problemáticos.

**Experiencia deseada:**

- Terminal PTY real, scrollback, búsqueda, copiar, pestañas.
- Procesos configurables por proyecto, comandos, working directory y env profiles.
- Salud de servicios (status/healthchecks), puertos, logs y fallos.
- Acciones rápidas para comandos frecuentes y tests, permisos claros.
- Restaurar configuración sin autoejecutar scripts peligrosos al abrir.
- Detectar puertos ocupados y procesos huérfanos, con diagnóstico antes de actuar.
- Integración de solo lectura con estado de Docker; operaciones mutadoras supervisadas.
- Gestión de procesos robusta si la app se cierra o falla.

## F. Git, Worktrees & PR Review

**Problema:** alternar entre GitHub, diff local, ramas, sesiones y roadmap.

**Experiencia deseada:**

- Estado Git, ramas, cambios y diff legible.
- Worktree por tarea/agente cuando haya concurrencia de escritura.
- Asociar commit(s), rama y PR a una tarea.
- Preparar commits y revisar diffs antes de confirmar; políticas distintas para commit, push, merge y force-push.
- Consultar PR, comentarios, checks y vínculos a GitHub; integraciones enriquecidas posteriores si ayudan.
- Marcar conflictos de integración y ofrecer revisión/solución controlada.

**No objetivo:** implementar Git desde cero, ni asegurar que los permisos de GitHub son idénticos a los locales.

## G. Quality Engine

**Problema:** tests manuales e irregulares; IA declara éxito sin pruebas; bugs y UI slop.

**Niveles propuestos:**

1. **Determinista:** lint, TypeScript, pruebas unitarias, integración/API, build.
2. **Funcional/visual:** Playwright E2E, pruebas de login con cuentas de prueba y sesión segura, responsive, accesibilidad automatizada, capturas/diffs visuales.
3. **Revisor IA:** análisis independiente de arquitectura, seguridad, UX y posibles casos no cubiertos, con hallazgos trazables. **No sustituye pruebas.**

**Comportamientos deseados:**

- Perfiles de QA por clase de cambio (frontend, backend, auth, DB, infra, visual).
- Reporte `passed/failed/skipped/inconclusive` ligado a versión/hash de código.
- Capturas, logs, reportes y duraciones; un fallo puede abrir tarea correctiva.
- Ciclos de reparación limitados por número de intentos, tiempo y permisos.
- Separación de credenciales y estados autenticados de pruebas; nunca enviar secretos a artefactos públicos.
- Hardware biométrico de Averyn puede requerir validación manual/híbrida o simulaciones controladas; no prometer E2E universal.

## H. Research & Design Intelligence

**Problema:** referencias dispersas; transferir URL, capturas, CSS, HTML y componentes manualmente; resultados visuales mediocres.

**Experiencia deseada:**

- Biblioteca global y por proyecto de referencias, capturas, etiquetas, enlaces y notas.
- **Navegador integrado o controlado** para buscar en Behance, Dribbble, Pinterest, Mobbin y otras fuentes, y automatizar la búsqueda y captura que hoy el usuario hace a mano (§21.1).
- Botón/flujo para guardar referencia web y asociarla a tarea o proyecto.
- Inspección de estructura, tipografía, colores, espaciado, jerarquía, interacciones cuando sea lícito y técnicamente accesible.
- Asociar enlaces de React Bits, Canvas UI, Radix, demos y código de referencia permitido.
- Integración del flujo **website-forensics** ya usado, sin copiar marcas o recursos ajenos sin derechos.
- Transformar investigación en brief de implementación verificable.
- Comparar preview real con referencia a viewport fijo; detectar diferencias y sugerir correcciones.
- Revisión de responsive, accesibilidad y heurísticas visuales con evidencia.
- Figma/Canva opcionales si las APIs/conectores reales lo permiten y generan valor.

**Importante:** en la primera conceptualización esto fue situado en fases posteriores por alcance, pero **es una parte esencial de la visión que motivó el proyecto**, no una idea secundaria sin importancia. La fecha de inclusión se decidirá mediante planificación con el usuario.

## I. Notifications & Activity

- Estado en tiempo real por sesión, tarea, servicio y prueba.
- Avisos de escritorio: bloqueos, permisos, fallo de test, fin de tarea, caída de proceso.
- Historial de actividad correlacionado por proyecto y tarea.
- Mobile Companion futuro: recibir avisos, responder, aprobar, iniciar trabajos predefinidos, consultar logs y tareas.
- Evitar notificaciones por tokens o acciones menores.

## J. Distributed Worker / Home Server

**[USUARIO CONFIRMÓ]** dispone de computador antiguo Intel Celeron, aproximadamente 4–8 GB RAM y 256 GB de disco; quiere recuperarlo con Debian o Ubuntu Server LTS como nodo permanentemente disponible.

**Capacidades posibles:** cola y coordinación ligeras, estado/avisos, operaciones Git, algunos scripts/tests livianos, trabajos definidos que se ejecuten efectivamente en el nodo. **No** modelos enormes ni múltiples builds pesados por defecto. **No** virtualización compleja o Kubernetes desde el inicio.

**Seguridad:** SSH con llaves, firewall, red privada cifrada, credenciales segregadas, backups, límites de recursos y sin exponer dashboards administrativos directamente a internet.

**Limitación esencial:** una sesión iniciada exclusivamente en el Windows principal no continúa al apagarlo. El trabajo debe nacer o migrarse explícitamente a un nodo con repo, dependencias y auth compatibles; no suponer migración mágica.

## K. Mobile Companion

- Diseño móvil de **supervisión**, no editor de código de escritorio comprimido.
- Ver tareas y progreso, mensajes de agentes, autorizaciones, errores y estado de servicios.
- Enviar nuevas instrucciones a sesiones compatibles y arrancar tareas predefinidas.
- Aprobaciones seguras que muestren acción, destino y riesgos.
- Estado coherente con el nodo que realmente está ejecutando la tarea.
- PWA/web privada como opción exploratoria; app nativa no fue requerida.

---

# 5. Flujo ideal completo — Caso Averyn (historia de referencia)

Este flujo integra el caso concreto relatado y la **visión objetivo**. Los pasos avanzados son aspiraciones sujetas a pruebas de integración.

1. **Abrir Rascal** en Windows. Seleccionar workspace `Averyn`. Recuperar distribución de paneles.
2. **Ver proyecto**: archivos, rama actual, cambios Git, roadmap Markdown y tareas recientes. No navegar múltiples ventanas para reunir lo básico.
3. **Preparar entorno**: desde `Services`, iniciar frontend y API, usando scripts/órdenes configurados. Rascal muestra estado, logs y puertos, sin reiniciar Docker/WSL innecesariamente.
4. **Elegir tarea**: encontrar una tarea con ID, prioridad, dependencias, aceptación y archivos esperados.
5. **Comprobar coherencia**: si el roadmap dice pendiente pero existe implementación, Rascal avisa de discrepancia y ofrece una revisión, no marca hecho a ciegas.
6. **Planear y delegar**: elegir agente o aceptar sugerencia. Identificar trabajo independiente para ejecutar en paralelo y trabajo dependiente para secuenciar.
7. **Aislar cambios**: utilizar worktree/rama según política para evitar escritura concurrente en mismo árbol.
8. **Ver ejecuciones**: las sesiones de Claude y Codex muestran actividad, bloqueos, eventos y tareas asociadas; no hace falta monitorear ventanas independientes todo el tiempo.
9. **Transferir resultados**: el agente A devuelve diff, archivos relevantes, decisiones, tests y pendientes. El agente B recibe esa evidencia para revisión, sin depender de copiar conversación completa.
10. **QA**: ejecutar verificaciones relevantes. Para login, aprovechar cuentas de prueba y estados autenticados de Playwright si la aplicación lo admite; los dispositivos biométricos se tratan aparte.
11. **Corregir**: fallos generan observaciones y, con permisos acotados, una nueva iteración. No declarar éxito por insistencia de la IA.
12. **Revisar**: mostrar diff, pruebas, capturas e impacto. Preparar commit/PR; usuario aprueba según política.
13. **Actualizar roadmap**: pasar tarea a estado final solo si se cumplieron criterios, conservando la reconciliación con Markdown.
14. **Notificar**: al terminar/bloquearse una etapa, informar sin spam.
15. **Recuperar**: si la app se cierra, conservar eventos, artefactos y procesos conocidos, describiendo lo que el proveedor no permita reanudar.

**El MVP NO exige implementar necesariamente los 15 pasos de forma completa a la vez; SÍ exige elegir explícitamente un corte vertical que demuestre valor real sin fingir capacidades.**

---

# 6. Flujo ideal completo — Caso Dantur / diseño de interfaz

Este segundo caso demuestra por qué limitar Rascal a “coding agents” perdería parte de la idea original.

1. Abrir workspace de un proyecto web de cliente.
2. Guardar referencias de Behance, Dribbble, Pinterest, Mobbin, sitios y componentes en biblioteca del proyecto; reutilizar algunas referencias globales.
3. Anotar objetivos comerciales, restricciones visuales y componentes deseados.
4. Analizar referencia con website-forensics/inspección permitida: estructura DOM/CSS, spacing, tipografía, proporciones, interacciones y capturas.
5. Crear paquete de contexto para Claude o Codex con enlaces y criterios visuales concretos, sin copiar recursos ilegales.
6. Agente implementa componente/página Next.js, siguiendo reglas del proyecto.
7. Iniciar preview desde Services y capturar viewport comparable.
8. Comparar capturas y señalar diferencias observables: ritmo, jerarquía, responsive, tipografía, etc.
9. Enviar correcciones justificadas al agente, conservar historia de decisiones.
10. QA visual y técnico; el usuario da aprobación estética final.

**Esto corresponde a diferenciación de producto que podría tomar más tiempo, pero fue una de las motivaciones centrales desde la primera entrevista.**

---

# 7. Qué debería verse en Rascal (especificación funcional de UX, no mockup aprobado)

## 7.1 Pantalla de inicio

- Selector de proyectos recientes, rutas y estados.
- Indicadores de sesiones activas, aprobaciones pendientes, errores y tareas próximas.
- Reabrir workspace sin lanzar procesos silenciosos.

## 7.2 Workspace de proyecto

Distribución sugerida **[PROPUESTA, NO DECISIÓN FINAL]**:

```text
┌ Rascal ─ Proyecto: Averyn ────────────────────────────────────────────┐
│ Actividades: Build | Review | Design*                 Notificaciones │
├─────────────┬───────────────────────────────┬────────────────────────┤
│ Proyecto    │ Área principal               │ Contexto / Actividad   │
│ Files       │ Agent session / Task /       │ Tarea activa            │
│ Tasks       │ Diff / Preview               │ Dependencias           │
│ Git         │                              │ QA / Aprobaciones      │
│ Knowledge   │                              │                        │
├─────────────┴───────────────────────────────┴────────────────────────┤
│ Services: Frontend ● API ● Worker ○   Terminales / Logs / Alerts    │
└──────────────────────────────────────────────────────────────────────┘
* Design corresponde a visión completa; cronograma por decidir.
```

No convertir este dibujo en mandato de pixeles. La intención es **paneles útiles y reordenables**, sin saturar. Por defecto priorizar tarea/agente y estado del proyecto.

## 7.3 Task detail

- ID, descripción, objetivo, criterios, estado, dependencias y responsable.
- Contexto y archivos vinculados.
- Sesión(es) de agente, cambios, rama/worktree.
- Evidencia: resultados de tests, capturas, diff, PR, notas.
- Aprobaciones y auditoría de decisiones.

## 7.4 Agent Hub

- Sesiones por proveedor y tarea, nombre y estados claramente distinguibles.
- Instrucciones, eventos relevantes, parada y respuesta a aprobación **solo si el adaptador lo soporta**.
- Handoff a otro proveedor; respuesta y artefactos asociados.
- Alertas de inactividad, bloqueos, finalización.

## 7.5 Terminal & Services

- Servicio con nombre, estado, logs, puerto y controles.
- Terminal interactiva independiente o asociada a un agente.
- Diferencia entre proceso gestionado por Rascal y proceso externo detectado.
- No suponer que todo proceso externo puede terminarse de modo seguro.

## 7.6 Git & Review

- Branch/worktree, archivos, diff, conflictos y PR.
- Botones con confirmación según riesgo.
- Pruebas visibles al lado del diff que respaldan.

## 7.7 Diseño visual del producto

**[USUARIO CONFIRMÓ]** desea un producto visualmente exigente, no “AI slop”. Interfaz sobria, profesional, con densidad razonable, buena tipografía, jerarquía, contraste, estados y coherencia.

**[NO APROBADO]** detalles finales de fuentes, colores de la interfaz, layout definitivo, librería de docking, iconografía y microanimaciones. No imponer morado o cualquier color por herencia de ilustraciones descartadas.

---

# 8. Modelo conceptual y eventos de dominio (propuesta para especificación)

No imponer este modelo sin ADR; sirve para que el equipo haga preguntas correctas.

```text
Project
  ├── WorkspaceLayout
  ├── ServiceDefinition → ProcessRun → ProcessEvent
  ├── KnowledgeDocument / DecisionRecord
  ├── Task → TaskDependency
  │     ├── AcceptanceCriterion
  │     ├── AgentAssignment → AgentSession → AgentEvent
  │     ├── Worktree / Branch / Commit / PullRequest
  │     ├── CheckRun → Artifact
  │     └── ApprovalRequest
  └── Notifications
```

### 8.1 Ejemplo de entidad tarea

```yaml
id: AVE-124
project: Averyn
title: Automatizar validación de login con cuenta de prueba
status: in_qa
owner: agent-session-001
priority: high
depends_on: [AVE-119]
acceptance:
  - El usuario de prueba inicia sesión correctamente
  - Se bloquea un acceso con credenciales inválidas
  - La prueba no expone credenciales ni cookies
checks:
  - playwright-auth
artifacts:
  - test-report-001
  - screenshot-001
approval_required: true
```

**Ejemplo ilustrativo, no tarea real existente en Averyn.**

### 8.2 Handoff entre agentes

```json
{
  "taskId": "AVE-124",
  "roleFrom": "implementer",
  "roleTo": "reviewer",
  "goal": "Revisar implementación y evidencia de login",
  "contextRefs": ["docs/architecture.md", "src/auth/"],
  "codeRef": "branch-or-commit-id",
  "artifacts": ["diff-id", "test-report-id"],
  "acceptanceCriteria": ["auth-success", "auth-failure"],
  "knownIssues": [],
  "allowedActions": ["read", "run-approved-tests"]
}
```

**Es un contrato lógico propuesto**. La transferencia real depende de las interfaces oficiales de proveedores. No asumir un bus bidireccional nativo de chats que no exista.

### 8.3 Eventos útiles

`TaskCreated`, `TaskReady`, `TaskStarted`, `TaskBlocked`, `TaskSubmittedForReview`, `TaskChecksPassed`, `TaskChecksFailed`, `TaskApproved`, `TaskCompleted`, `AgentSessionStarted`, `AgentApprovalRequested`, `AgentStopped`, `ProcessHealthChanged`, `GitConflictDetected`, `ArtifactAttached`.

Eventos críticos deben tener proyecto, tarea, emisor, fecha y correlación. No se requiere event sourcing exhaustivo desde el día uno.

### 8.4 Cierre de tarea

No cerrar si faltan checks obligatorios; si los checks están `inconclusive`, mostrarlo explícitamente. Un usuario autorizado podrá cerrar excepcionalmente con justificación registrada, según política que se acuerde.

---

# 9. Seguridad y autoridad humana: requisitos imprescindibles

**[USUARIO CONFIRMÓ]** quiere automatización potente, pero no permitir borrar archivos clave, manipular bases de datos o arruinar Docker/WSL y recursos sensibles sin supervisión.

## 9.1 Operaciones de bajo riesgo potencialmente automáticas

- Leer archivos y documentación dentro de permisos del proyecto.
- Ejecutar checks locales permitidos.
- Generar capturas y reportes dentro de rutas autorizadas.
- Preparar commits para revisión.
- Crear/actualizar tareas conforme a reglas y evidencias.

## 9.2 Operaciones restringidas por defecto

- Cambiar código fuera de scope explícito.
- Borrar/mover archivos críticos.
- Modificar secretos, credenciales o configuración privilegiada.
- Migraciones con datos reales y operaciones de producción.
- `git reset --hard`, force push, merge irreversible.
- Iniciar/reiniciar Docker/WSL o servicios de alto impacto sin confirmar.
- Ejecutar scripts desconocidos o comandos shell arbitrarios fuera de allowlist.

## 9.3 Requisitos de diseño de seguridad

- Permisos **fuera del control del modelo**; agente no puede cambiar sus propias reglas.
- Mostrar en aprobación qué acción se solicita, sobre qué recursos y con qué riesgo.
- Diferenciar sandbox/entorno de prueba de máquina host.
- Guardar secretos en almacén seguro o mecanismo OS adecuado, no en Markdown ni logs.
- Evitar inyección de instrucciones en documentos/referencias web no confiables.
- Reversibilidad, backups y trazas para acciones relevantes.

## 9.4 Fallos previsibles

- Agente cae o se queda sin cuota: tarea bloqueada o fallida, progreso conservado.
- App se cierra: recuperar estado persistido, aclarar qué sesiones no son reanudables.
- Dos ramas entran en conflicto: bloquear merge automático.
- Sin internet: proyectos, archivos, tareas y servicios locales deben seguir accesibles; funciones del proveedor mostrar desconexión.
- Archivo de roadmap cambia fuera de Rascal: detectar y reconciliar; no sobrescribir silenciosamente.

---

# 10. Integraciones: deseo, evidencia y prioridades

**No confundir deseo de UX con existencia de API.**

| Integración | Para qué se desea | Estado que debe verificarse |
|---|---|---|
| Claude Code | Implementar/diseñar, recibir tareas, reportar eventos | Autenticación, SDK/CLI, stream, interrupción, permisos, reanudación, condiciones de uso |
| Codex | Implementación, lógica, revisión cruzada, tareas | Interfaces oficiales, sesiones, eventos, permisos, diferencias con app de escritorio |
| OpenCode | Proveedor adicional intercambiable | Disponibilidad y madurez del adaptador; no hace falta prometerlo en v0.1 |
| VS Code | Abrir archivos/proyecto y editar manualmente | Protocolos de apertura e integración mínima |
| Git | Estado, diff, ramas, worktrees, commits | Comportamiento local, permisos y operaciones peligrosas |
| GitHub | PR, comentarios, checks, enlaces | Autenticación/permisos y mejor canal de integración |
| Docker/Compose | Estado de servicios/containers y operaciones autorizadas | Diferencias Docker Desktop/WSL/daemon, garantías de start/stop |
| Playwright | E2E y capturas, auth de test | Entornos/cuentas de prueba, requisitos de navegador, aislamiento |
| website-forensics | Análisis de referencias de diseño | Cómo se invoca skill/script y qué outputs reales produce |
| Behance / Dribbble / Pinterest / Mobbin | Buscar y capturar referencias visuales desde un navegador controlado | Términos de uso de cada sitio (scraping, descarga, cuenta de pago en Mobbin), sesión del usuario, límites de automatización |
| React Bits / Canvas UI / Radix | Componentes e ideas con URL fuente | Licencias, APIs reales, compatibilidad de código |
| Figma/Canva | Insumos, diseños, flujos creativos | APIs/permiso/conectores: **NO ASEGURADOS** |
| Linux Worker | Jobs y supervisión remota | Hardware, stack, redeploy, auth, acceso a código, continuidad real |
| Teléfono | Estado, aprobaciones, comandos limitados | Conectividad segura, notificaciones y sesiones soportadas |

**Costos:** suscripción ChatGPT/Claude, API por consumo y trabajo local son conceptos distintos. No dar por gratuito ni incluido un método de integración por el hecho de que el usuario pague una suscripción.

---

# 11. Stack y arquitectura: lo discutido y lo que NO está decidido

## 11.1 Stack sugerido, no definitivo

- **Desktop:** Tauri 2 + React + TypeScript.
- **Core/local runtime:** Node.js/TypeScript como proceso auxiliar si facilita PTY, integración de CLI y servicios largos.
- **Capacidades nativas:** Rust donde Tauri/Windows lo justifiquen.
- **Persistencia estructurada:** SQLite local, sujeto a decidir fuente canónica de tareas.
- **Terminal:** PTY real con soporte probado en Windows.
- **Ejecución:** procesos hijos controlados, logs y healthchecks.
- **Git:** CLI + worktrees; no reimplementar Git.
- **QA:** runners locales de pruebas y artifacts.
- **Node remoto posterior:** Debian o Ubuntu Server LTS, stack ligero.
- **Móvil posterior:** web responsive/PWA, si seguridad y conectividad lo permiten.

## 11.2 No decidido

- Tauri frente a Electron o web local como primer shell.
- Node sidecar exacto, protocolo IPC, lifecycle y proceso de empaquetado.
- Librería de docking y terminal que cumpla UX/performance de Windows.
- Canonical source de Task: roadmap Markdown existente o DB y método de sincronización.
- Adaptador de agente primero; mecanismos documentados disponibles hoy.
- Política de concurrencia y worktrees por tareas.
- Persistencia de terminales y recuperación de sesiones del proveedor.
- Perfil y limites de QA según cambios.
- Calendario preciso de Research & Design vs nodo Linux/móvil.

## 11.3 Arquitectura conceptual propuesta

```text
                    RASCAL DESKTOP — Windows
          ┌────────────────────────────────────────┐
          │ Workspace  • Tasks   • Agents          │
          │ Git        • Terminal • QA             │
          │ Files      • Preview • Knowledge       │
          └──────────────────────┬─────────────────┘
                                 │ IPC / API local
                     RASCAL CORE (local)
          ┌──────────────────────┴─────────────────┐
          │ Project/Task registry                  │
          │ Agent adapters + orchestrator          │
          │ Permission/Approval engine             │
          │ Process/Terminal manager               │
          │ Git/Worktree service                   │
          │ QA/artifact store                      │
          │ Knowledge/context builder              │
          │ Durable state / events                 │
          └───────────────┬────────────────────────┘
                          │ opcional y posterior
                 RASCAL NODE — Linux
          ┌───────────────┴────────────────────────┐
          │ Job runner • limited capacity         │
          │ Secure communication • logs/results    │
          └───────────────┬────────────────────────┘
                          │
                REMOTE COMPANION — móvil
```

**[PROPUESTA]** arquitectura modular tipo *modular monolith*, no una red de microservicios prematura. Definir límites lógicos entre módulos sin poner HTTP, broker y contenedores donde no se necesitan.

---

# 12. ¿Qué ES un MVP de Rascal y qué NO es?

## 12.1 El error a evitar: llamar MVP a dos horas de scaffolding

**[USUARIO CONFIRMÓ]** una experiencia con Codex comprimió la visión a un resultado muy mediocre en aproximadamente dos horas. El usuario considera que una primera versión útil podría requerir **dos o tres semanas** y no quiere reducir la idea hasta que deje de solucionar su flujo real.

**Criterio:** el número de horas no demuestra por sí mismo calidad ni falta de calidad. Un prototipo de dos horas puede ser excelente como *spike* o prueba técnica; **no debe presentarse como MVP terminado** si carece de flujos reales, validaciones y utilidad diaria. La ventana de 2–3 semanas es **expectativa de planificación**, no compromiso garantizado: depende de disponibilidad, integraciones y definición cerrada del alcance.

## 12.2 Diferenciar cuatro entregables

1. **Mockup/UI prototype:** pantallas y navegación sin integraciones reales. Útil para validar UX; NO es Rascal funcional.
2. **Technical spike:** demostrar PTY, adaptador Claude/Codex, eventos, cancelación, worktrees o seguridad. Puede ser feo; NO es MVP.
3. **Vertical slice:** una tarea real pasa de roadmap a agente, pruebas y estado. Puede tener alcance pequeño; valida arquitectura y valor.
4. **MVP de uso personal:** una versión que el usuario puede abrir en su trabajo cotidiano para centralizar servicios, tareas, agentes y QA, con fallos conocidos documentados y permisos efectivos.

## 12.3 Corte mínimo valioso acordado a nivel de intención

**Necesidades no negociables en la experiencia inicial:**

- Rascal agrupa un **proyecto real** y varias actividades que hoy exigen ventanas separadas.
- Se pueden lanzar y observar frontend/API y terminales desde un mismo lugar.
- Existe un roadmap/tarea real y sus dependencias visibles, sin duplicado sin sincronización.
- Se demuestra coordinación utilizable entre **dos proveedores**, aunque sea inicialmente una implementación seguida de revisión de otro proveedor.
- Existe trazabilidad de cambios y una primera capa de pruebas verificables.
- No se permite actividad sensible sin políticas/confirmación adecuada.

**Tensión aún por resolver:** el blueprint anterior propone una ruta de entrega primero con un solo adaptador y luego el segundo. **Eso es aceptable como secuencia de implementación, pero el valor diferencial de Rascal para el usuario depende de llegar a dos agentes coordinados.** No renombrar al primer adaptador “MVP multiagente” si no lo es.

## 12.4 Funciones de la visión completa que no deben desaparecer del backlog

- Research & Design library (global/proyecto).
- Website-forensics y componentes de UI.
- Visual comparison y estándares de experiencia.
- Orquestación con sugerencias, dependencias y handoffs complejos.
- Memoria de proyecto y reglas reutilizables.
- Worker Linux doméstico + Mobile Companion.
- QA de seguridad/rendimiento/revisión cruzada más profundo.

Pueden diseñarse/entregarse después; deben **permanecer explicitadas en roadmap** y con criterios de decisión para priorizarlas. No eliminarlas como si nunca hubieran sido solicitadas.

---

# 13. Plan de desarrollo recomendado: una hipótesis de tres semanas, NO promesa

No se aprobó todavía un calendario ni un esfuerzo por horas. La siguiente división es **[PROPUESTA]** para dar densidad al MVP sin pretender que todo el producto cabe en tres semanas.

## Semana 1 — Fundamentos utilizables y riesgos comprobados

**Objetivo:** Rascal no es solo una maqueta; puede abrir un proyecto y manejar procesos reales.

- Recorrer uso actual de Averyn y medir preparación del entorno/cambio entre aplicaciones.
- Decidir fuente canónica de tareas inicial y la estrategia de no perder roadmaps.
- Spike de UI desktop + backend local/IPC, PTY, lifecycle, cancelación y logs.
- Registrar proyecto, layouts, servicios y acciones explícitas start/stop.
- Vista de proyecto + archivos + tareas + primer Git status/diff.
- Probar adaptador simulado con eventos reales de interfaz (marcado como mock).
- Comprobar **una** integración real de proveedor antes de invertir en Agent Hub completo.

**Entregable verificable:** Rascal abre Averyn, lee tareas sin sobrescribirlas y arranca sus servicios mostrando logs, sin abrir terminales externas. Primer agente real o spike documentado de bloqueo.

## Semana 2 — Coordinación de agentes y tareas con evidencia

**Objetivo:** dejar de ser un terminal aggregator.

- Integrar proveedor real 1 con inicio/estado/cancelación y aprobaciones soportadas.
- Integrar proveedor real 2; identificar honestamente diferencias y capacidades faltantes.
- Task detail con ID, dependencias, estado, criterios de aceptación, sesiones y artifacts.
- Handoff inicial de implementador a revisor con diff y contexto acotado.
- Git worktrees o mecanismo de aislamiento probado si se ejecuta en paralelo.
- Auditoría de eventos críticos y recuperación del estado local.
- Notificaciones de escritorio para estados relevantes.

**Entregable verificable:** una tarea se asigna a proveedor A, el resultado y diff pasan a proveedor B para revisión, y ambos reportan resultado dentro de Rascal sin copiar/pegar manualmente. Si el segundo proveedor no tiene ruta técnica compatible, registrar fallo del spike y redefinir el alcance con el usuario, no falsificar integración.

## Semana 3 — QA, coherencia del roadmap y uso diario real

**Objetivo:** el flujo produce cambios verificables y reduce trabajo manual.

- Runner de lint/typecheck/unitarias/integración por comandos aprobados.
- Playwright E2E si el proyecto piloto tiene entorno y credenciales de prueba disponibles.
- Adjuntar artefactos, capturas y reportes a tarea y versión de código.
- Política de cierre `done` basada en aceptación/QA y revisión humana definida.
- Resolver discrepancias con roadmap, import/sync seguro.
- Git review/PR links y preparación de commits con aprobación.
- Pruebas de fallos, regresión, cierre/reapertura de app, secretos/logs, Docker/WSL.
- Comparación real de tiempos/pasos de uso antes/después.
- Documentación de limitaciones, backlog del siguiente incremento.

**Entregable verificable:** el usuario trabaja en una funcionalidad real de Averyn desde un único workspace, observa dos agentes y pruebas, y ve el estado del roadmap actualizado de forma coherente y justificada.

### Condiciones que pueden alterar este plan

- La compatibilidad real de Claude/Codex y su autenticación programática.
- Estado de pruebas y automatización existente en Averyn.
- Calidad del PTY y packaging en Windows.
- Elección de fuente canónica Markdown/DB.
- Disponibilidad del usuario para evaluar UX y tomar decisiones.

Ninguna fase debe declararse completa por “se generaron los archivos”; se necesita demo ejecutable, tests y evidencia.

---

# 14. Preguntas críticas que quedaron ABIERTAS y no deben inventarse

Aunque se realizaron tres rondas, **no está resuelta la totalidad de decisiones técnicas**. Estas preguntas deben alimentar la entrevista de Product Architect y los ADR.

1. **Fuente canónica de tareas:** ¿roadmap Markdown ya existente, SQLite u otro? ¿Qué ocurre con cambios desde VS Code mientras Rascal está abierto? ¿Cómo resolver conflictos?
2. **Proveedor inicial:** ¿Claude o Codex primero, según qué soporte oficial verificable se necesita? ¿La autenticación reutiliza suscripciones? ¿Cuáles son límites/condiciones?
3. **Handoff real:** ¿qué interfaces permiten eventos, inicio/parada, aprobación, reanudación y contextualización? ¿Qué no se podrá ofrecer sin API de pago?
4. **Desktop shell:** ¿Tauri 2 es estable para PTY/sidecar y packaging en Windows? ¿Hay alternativa más sencilla sin sacrificar valor?
5. **Concurrencia:** ¿worktree por tarea o proceso? ¿Cómo evitar dos agentes en mismo archivo? ¿Quién integra cambios y con qué criterio?
6. **Política de escritura:** ¿qué cambios puede hacer el agente sin consentimiento por archivo cuando se le asigna una tarea? El usuario solo explicitó lecturas, pruebas, preparar commits, capturas y cambios de estado como acciones automáticamente permitidas.
7. **Automatización de QA:** ¿qué suites existen en Averyn? ¿Cómo probar login sin exponer credenciales? ¿Qué tareas de biometría quedan fuera de Playwright?
8. **Gestión de procesos:** ¿cómo se representan `.bat`, npm scripts, Docker Compose, servicios y estado real de Docker/WSL?
9. **Experiencia de workspace:** ¿qué paneles deben ser persistentes? ¿Cuáles se abren por actividad? ¿Se necesita preview web embebida en v0.1?
10. **Durabilidad:** ¿qué significa recuperar sesiones/agentes tras cerrar la UI? ¿Qué es solo recuperable como log/evento?
11. **Research & Design:** ¿qué mini-flujo aporta más valor inicialmente sin construir un navegador completo? ¿Cuándo entra al roadmap?
12. **Nodo Linux:** ¿CPU, RAM exacta, disco, red y energía? ¿Qué puede ejecutarse con PC principal apagado?
13. **Seguridad:** ¿allowlist de paths/commands, credenciales, límites de proceso y approvals? ¿Cómo auditar?
14. **Rendimiento:** ¿qué baseline de memoria, CPU y arranque se considera aceptable en su PC?
15. **Métricas:** ¿qué mejora concreta en número de ventanas, tiempo y sincronización debe medirse en Averyn?

**No completar estos puntos mediante conjeturas o herramientas seleccionadas por costumbre.** Formular una pregunta a la vez si es una decisión bloqueante.

---

# 15. Historias de usuario detalladas (borrador para SPECS)

## RAS-001 — Abrir un proyecto real

**Dado** que tengo un proyecto Averyn registrado con ruta local y repositorio válido, **cuando** lo abro en Rascal, **entonces** se restauran su workspace, servicios configurados, rama Git y roadmap consultable; no se ejecutan scripts sin permiso. Debo poder pasar a otro proyecto y regresar sin perder la distribución.

## RAS-002 — Dejar de abrir seis terminales

**Dado** que frontend y backend tienen comandos aprobados, **cuando** pulso `Start`, **entonces** Rascal inicia los procesos con directorio correcto, muestra estado, logs y puertos, me permite pararlos y no reinicia Docker/WSL por iniciativa propia.

## RAS-003 — Vincular código y tarea

**Dada** una tarea con ID, dependencias y criterio de aceptación, **cuando** un agente comienza, **entonces** la sesión queda vinculada a esa tarea; un estado de “terminó de escribir” no se confunde con `done` validado.

## RAS-004 — Dos proveedores que colaboran

**Dada** una tarea apta para implementar y revisar, **cuando** asigno proveedor A como implementador y B como revisor, **entonces** el revisor recibe un paquete estructurado de contexto y evidencia, su resultado vuelve a la tarea y no necesito copiar un chat entero entre aplicaciones. Soporte real por proveedor debe demostrarse.

## RAS-005 — Dos tareas independientes paralelas

**Dadas** tareas sin dependencia, **cuando** se ejecutan al mismo tiempo, **entonces** cada agente dispone de aislamiento para cambios y Rascal alerta de conflictos antes de integrar. No aceptar cambios concurrentes conflictivos silenciosamente.

## RAS-006 — QA antes de `done`

**Dado** un cambio con checks obligatorios, **cuando** el agente solicita cierre, **entonces** Rascal ejecuta o presenta los checks pertinentes, registra resultados vinculados al código y bloquea `done` si hay fallos, o requiere excepción humana explícita.

## RAS-007 — Login automatizado en QA

**Dado** un usuario de prueba y entorno de test autorizado, **cuando** corro Playwright, **entonces** se prueban escenarios predefinidos de acceso sin exponer secretos en logs, screenshots públicos o git.

## RAS-008 — Revisión de cambios

**Dado** un diff producido por agente, **cuando** lo reviso, **entonces** puedo ver cambios, pruebas, warnings y PR enlazado antes de un commit, push o merge según permisos.

## RAS-009 — Estándares de diseño persistentes

**Dada** una referencia visual y una decisión de producto aprobada, **cuando** un agente trabaja en una pantalla, **entonces** recibe criterios de composición, tipografía, responsive y calidad desde documentación del proyecto; Rascal conserva la fuente para su revisión. Comparación visual automatizada puede llegar por fases.

## RAS-010 — Recuperar contexto al volver

**Dado** un cierre de Rascal o regreso tras varias horas, **cuando** reabro, **entonces** veo tarea, eventos y procesos conocidos, fallos y aprobaciones pendientes sin inventar sesiones reanudadas que no existan.

## RAS-011 — Supervisar desde teléfono (posterior)

**Dado** un nodo accesible y autenticado ejecutando un trabajo, **cuando** entro desde móvil, **entonces** veo estado, puedo aprobar o responder de forma limitada y rastrear decisiones. Si el trabajo solo existe en Windows suspendido, no se presenta como activo.

## RAS-012 — Investigar para diseñar (posterior)

**Dado** un sitio de referencia permitido, **cuando** lo guardo para un proyecto, **entonces** quedan URL, capturas, notas y análisis accesibles a la tarea y utilizables para comparar mi implementación con criterios verificables, sin copiar activos ajenos de forma no autorizada.

---

# 16. Métricas de valor: lo que debemos medir antes de decir que sirve

El usuario busca mejorar productividad personal, no una demo de marketing.

| Métrica | Qué compara | Por qué importa |
|---|---|---|
| Ventanas/aplicaciones alternadas | Flujo Averyn antes vs Rascal | Fricción principal |
| Tiempo de arranque | Frontend+API+herramientas | Terminales y scripts dispersos |
| Intervenciones manuales para coordinar agentes | Copiar/pegar, abrir chats, pedir revisión | Diferenciación multiagente |
| Tareas con estado coherente | Roadmap vs código+QA | Dolor real experimentado |
| Evidencias de QA | Checks válidos y vinculados | Evitar “ya quedó” sin pruebas |
| Tiempo hasta advertir bloqueo | Fin/fallo de agente y notificación | Supervisión |
| Conflictos de worktree | Cambios paralelos incompatibles | Seguridad de concurrencia |
| Tiempo corrigiendo UI genérica | Referencia vs implementación | Dolor de diseño; fase completa |
| CPU/RAM y estabilidad | Carga de Rascal en reposo y en ejecución | Valor del stack |

No prometer ahorros del 50 % ni objetivos cuantitativos sin baseline y experimentos.

---

# 17. Identidad de Rascal: decisiones de branding que NO deben invadir ingeniería

- **Nombre provisional:** Rascal. Elegido para desarrollo personal, sin inversión necesaria en registro de marca ahora.
- **Símbolo conceptual:** mapache astuto, explorador, con personalidad de inventor, pero original y no derivado gráficamente de Rocket Raccoon.
- **Idea visual explorada:** mapache en perfil con bolsa de objetos/herramientas, inspirado en iconografía simple de apps como Docker, con pocas formas y buen contraste.
- **Última preferencia explícita:** isotipo **monocromático, geométrico, de silueta compacta**, sin iconos genéricos `< />`, sin anime, sin personaje demasiado detallado; adaptable a fondos claros/oscuros.
- **Sin cierre definitivo:** la última exploración generó variaciones de fondo; no se debe asumir que un archivo de imagen generado equivale a un logotipo vectorial definitivo o a un kit de marca aprobado.
- **Producto primero:** el branding debe permitir sustituir la denominación sin reescribir clases, namespaces, esquemas o arquitectura.

---

# 18. Advertencias explícitas para Codex/Claude u otro agente que reciba el documento

## 18.1 No comprimir a “dashboard con 2 chats y Kanban”

Eso **no** satisface la razón de ser de Rascal. Se necesita trazabilidad entre tareas, agentes, cambios y evidencias, al menos en un corte vertical útil.

## 18.2 No confundir fase de implementación con exclusión de visión

La biblioteca de diseño, website-forensics, comparaciones visuales y acceso remoto son parte de la idea. Pueden estar después de v0.1, pero deben mantenerse documentados y explicitar por qué no se construyen aún.

## 18.3 No declarar features reales solo porque la UI las muestra

Si la integración usa mocks, marcar **MOCK**. Si se desconoce si un SDK permite retomar una sesión, marcar **NO VERIFICADO**. Si el sistema necesita API paga, decirlo antes de elegir una arquitectura irreversible.

## 18.4 No sustituir roadmap Markdown sin consentimiento

El usuario ya trabaja con tareas identificadas y dependencias dentro de documentación. Si se propone SQLite, explicar importación, edición externa, resolución de conflictos y decisión canónica.

## 18.5 No ejecutar operaciones sensibles para “mejorar la DX”

El usuario ha tenido incidentes con Docker/WSL. Seguridad y approvals tienen prioridad sobre automatización total.

## 18.6 No vender una demo de dos horas como MVP final

Una entrega rápida puede mostrar visión, stub y pruebas de integración; reportar honestamente cobertura, pruebas y limitaciones. Los hitos se aceptan por **resultado comprobado**, no por cantidad de componentes o porcentaje de TODOs marcados.

## 18.7 No cambiar el producto por una recomendación arquitectónica del agente

Tauri, Node, Rust, Go, SQLite, worktrees y layouts son medios, no fines. El objetivo es el flujo cotidiano. Si una elección técnica hace inviable coordinar dos agentes dentro del plazo, exponerlo con evidencias y alternativas.

---

# 19. Qué pedirle ahora a un arquitecto o implementador

Antes de escribir cientos de archivos, exigir estos resultados:

1. **Mapa de evidencia:** por cada requisito, mostrar si proviene del usuario, blueprint, recomendación o spike comprobado.
2. **Brechas del resultado previo:** comparar estado real del repositorio Codex con este documento. No asumir cumplimiento porque hay pantallas, carpetas o mocks.
3. **Decisiones bloqueantes, UNA pregunta a la vez:** fuente de tareas, primer proveedor/capacidades reales, alcance de corte vertical, stack/PTY, seguridad y concurrencia.
4. **BRIEF.md:** problema, usuario, promesa, scope/outs, métricas; acordado expresamente.
5. **SPEC por flujo, no por menú:** ejemplo “abrir Averyn → servicios → tarea → agente A/B → QA → cierre”. Cada spec define entradas, eventos, errores y pruebas.
6. **ADR por decisión real:** estado `Propuesto` hasta aceptación expresa; comparar opciones y riesgos.
7. **Spikes ejecutables con evidencia:** no ensayos hipotéticos de una API.
8. **Backlog de 2–3 semanas como hipótesis revisable:** vertical slices verificables, demo, tests, incidencias y honestidad sobre pendiente.
9. **Lista explícita de visión posterior:** ningún requerimiento desaparece solo porque no quepa en la primera entrega.

## Texto de arranque para pegar junto a este archivo

> **Lee `RASCAL_VISION_ORIGINAL_DETALLADA.md` y `RASCAL_PRODUCT_BLUEPRINT.md` en su totalidad. La versión detallada preserva la intención y las respuestas del usuario; el blueprint anterior contiene propuestas de arquitectura, modelo de datos y fases, no decisiones irrevocables. Antes de escribir código, evalúa qué del repositorio actual es real, mock, parcial o incompatible con la visión. No reduzcas Rascal a un dashboard de chats. No declares un MVP terminado sin ejecutar el flujo de valor en un proyecto real. Conserva el backlog de visión completa y hazme solo la pregunta bloqueante más importante, con 2–3 alternativas y recomendación. Todo supuesto debe quedar marcado y toda capacidad de proveedor verificada mediante fuente oficial o spike.**

---

# 20. Cierre: qué es Rascal en una sola frase, sin perder la idea

**Rascal es el centro de operaciones personal de un desarrollador full-stack y diseñador que trabaja con agentes: un lugar para investigar, planear, ejecutar, coordinar, revisar, validar y continuar proyectos de software, reduciendo la fragmentación entre herramientas sin entregar a la IA el control de decisiones sensibles.**

La primera versión debería probar **una parte completa** de esa promesa, no caricaturizarla. La visión entera debe seguir guiando la arquitectura y el roadmap, incluso si algunas capacidades se implementan más adelante.

---

# 21. Aclaraciones del usuario (20 de noviembre de 2026)

Estas aclaraciones se recogieron tras revisar la v1.0 de este documento y el resultado de Codex. Corrigen omisiones y tienen la misma precedencia que las rondas de la §2.

## 21.1 Fuentes de referencias visuales y navegador

**[USUARIO CONFIRMÓ]** El usuario usa Behance, Dribbble, Pinterest y Mobbin, entre otras fuentes de referencias visuales. Dribbble se mencionó en las entrevistas originales, pero no quedó registrado en la v1.0. El usuario escribió "Mobi"; se interpreta como **Mobbin** (por confirmar).

**[VISIÓN DEL USUARIO]** Rascal debería poder abrir un navegador y automatizar el proceso que hoy hace a mano: buscar, navegar, capturar, guardar y etiquetar referencias, y asociarlas a un proyecto o a la biblioteca global.

**[POR VALIDAR]** Cada sitio tiene términos de uso propios. Algunos restringen el scraping o la descarga, y Mobbin requiere cuenta de pago. La propuesta es un navegador controlado con la sesión del propio usuario, que capture lo que el usuario ve, en lugar de un scraper masivo. Validar los términos de cada sitio antes de automatizar.

## 21.2 Stack: pedir opciones, no limitarse a lo documentado

**[USUARIO CONFIRMÓ]** Next.js nunca se propuso para Rascal. Es el framework de los proyectos que Rascal ayuda a construir. El usuario pide que los agentes **siempre presenten opciones con recomendación** y no se limiten al stack documentado. Rust se mencionó por su bajo consumo de memoria. Ver §22.

## 21.3 Proveedores de agentes y rol de Claude

**[USUARIO CONFIRMÓ]**

- **Codex:** el usuario solo cuenta con unos 20 días de suscripción. La fecha exacta de vencimiento está por confirmar.
- **Claude:** hoy usa la aplicación de escritorio. No ha validado si Claude Code en terminal comparte la misma autenticación. Espera tener suscripción de Claude Code en unas dos semanas (aprox. principios de diciembre de 2026). Claude es su **herramienta principal de desarrollo**.
- **OpenCode:** lo usa para tareas pequeñas.

**[VISIÓN DEL USUARIO]** A futuro, **Claude es el cerebro**: planifica, descompone el trabajo y entrega paquetes de tarea detallados para que modelos más pequeños o económicos (vía OpenCode u otros) implementen con el resultado esperado.

**Implicaciones:**

- El rol `planner` y la calidad del paquete de tarea (objetivo, contexto, archivos, restricciones, criterios, checks) son funciones centrales, no un extra.
- Orden probable de adaptadores: Codex primero mientras dure la suscripción, Claude Code cuando llegue la suscripción y OpenCode como implementador económico. El contrato `AgentAdapter` debe ser neutral desde el primer día, para que Codex no condicione el diseño.
- **[POR VALIDAR]** Si Claude Code CLI con la suscripción del usuario puede controlarse desde Rascal (por ejemplo, salida `stream-json`) para uso personal, sin facturación API adicional.

## 21.4 Deska y Orca

**[USUARIO CONFIRMÓ]** Deska y Orca son herramientas de desarrollo que automatizan el trabajo con agentes: varios agentes a la vez, abrir navegadores y controlar sesiones de forma remota. Son referencias funcionales. Rascal no debe clonarlas. Su diferencia es abarcar todo el flujo del usuario: investigación, diseño, tareas, servicios, QA y coordinación entre proveedores.

**Revisión del 20/11/2026 (fuentes: orca.dev, github.com/stablyai/orca, deska.dev):**

- **Orca** (Stably AI, MIT, código abierto): Electron + React 19 + Tailwind 4 + shadcn/ui sobre Radix + xterm.js/node-pty. Tiene worktrees paralelos, un agente coordinador que reparte trabajo, navegador con "Design Mode", diffs y PR, apps móviles iOS/Android, servidores remotos por SSH y unos 27 agentes.
- **Deska**: app de escritorio local-first con lienzo infinito de paneles, "Dex" como orquestador, Inbox de aprobaciones, worktree por tarea, artefactos, marketplace y 10 agentes integrados (Claude Code, Codex, OpenCode, entre otros). Su framework de escritorio **no está publicado**. El acceso móvil (Beta) usa un relay TLS con cifrado de extremo a extremo, sin abrir puertos, la web app.deska.dev, un APK de Android y push vía Expo. Ese acceso es de pago (Pro, 9 USD/mes); en el plan gratuito el teléfono solo ve el estado.
- **Hueco que cubre Rascal:** biblioteca de referencias de diseño conectada a tareas y a comparación visual, roadmap que solo pasa a `done` con evidencia, QA obligatorio, flujo Claude-planifica → modelos pequeños implementan, y acceso remoto propio sin relay de terceros (§23).

## 21.5 Nodo Linux: hardware real

**[USUARIO CONFIRMÓ]** Hay dos equipos disponibles:

| Equipo | CPU | RAM | Almacenamiento | Uso |
|---|---|---|---|---|
| PC 1 | Procesador antiguo de 2 núcleos (modelo por confirmar) | 4 GB | 400 GB | Servidor de prueba inicial |
| PC 2 | Intel Celeron, algo más rápido | Por confirmar | Por confirmar | Servidor definitivo si la prueba en PC 1 funciona |

**Implicaciones:** el nodo debe ser un binario ligero, sin GUI y sin servicios pesados siempre activos. Evitar Docker si no es indispensable. No ejecutar builds de Next.js, Playwright ni varios agentes pesados en paralelo en PC 1. Este límite favorece un runtime de bajo consumo para el nodo (ver §22).

## 21.6 Canvas UI

**[USUARIO CONFIRMÓ]** Canvas UI es una librería o herramienta de componentes de interfaz de un creador al que el usuario sigue (nombre indicado: "David Hans"). Confirmar autor exacto, URL y licencia antes de integrarla.

---

# 22. Opciones de stack para Rascal (propuesta del 20/11/2026)

**[PROPUESTA]** Ninguna opción está aceptada. Cada una requiere spike en Windows antes de un ADR. Las cifras de memoria son órdenes de magnitud típicos, no mediciones en el equipo del usuario.

## 22.1 Requisitos que deciden el stack

1. Terminal PTY real en Windows (ConPTY).
2. Varios procesos y agentes supervisados, con cancelación fiable (Job Objects en Windows).
3. Navegador controlable para referencias de diseño, previews y QA visual.
4. Bajo consumo de memoria en Windows y, sobre todo, en el nodo Linux de 4 GB.
5. Integración con CLIs de agentes: Codex App Server (JSON-RPC por stdio), Claude Code CLI (`stream-json`) y OpenCode (servidor HTTP/SDK).
6. Entregar un MVP útil en 2–3 semanas.

## 22.2 Opciones

| Opción | Composición | A favor | En contra |
|---|---|---|---|
| **A. Tauri 2 + núcleo Rust** | UI React + Vite + TypeScript. Núcleo en Rust: PTY (`portable-pty`), procesos y Job Objects (crate `windows`), SQLite (`rusqlite`), Git por CLI | Menor RAM (WebView2 del sistema, sin runtime Node siempre activo). El mismo núcleo compila como binario headless para el nodo Linux. Job Objects nativos | Curva de Rust e iteración más lenta. El Claude Agent SDK es TS/Python, así que se usaría la CLI. El código JS de Codex no se reutiliza tal cual |
| **B. Tauri 2 + sidecar Node** (blueprint) | UI React + Vite + TS. Sidecar Node/TS con `node-pty` | Reutiliza el código y los aprendizajes de Codex. Acceso directo a SDKs TS de agentes. Iteración rápida | Dos runtimes. El sidecar suma memoria y complica el empaquetado. Peor opción para el nodo de 4 GB |
| **C. Electron + React + TS** | Todo en Node/Chromium | Terminal más madura (`xterm.js` + `node-pty`, como VS Code). Navegador Chromium embebido y automatizable: el mejor encaje para Behance/Dribbble/Pinterest y QA visual | Mayor consumo de RAM. Contradice el objetivo de ligereza |
| **D. Web local Node** (lo que hizo Codex) | Servidor Node + página en navegador | El más simple | Sin ventana propia ni navegador embebible: Behance y similares bloquean iframes. Notificaciones limitadas. No resuelve "un solo entorno" |
| **E. Wails (Go)** | UI web + núcleo Go | Binario ligero, también apto para el nodo Linux | Ecosistema PTY y Windows menos probado que Rust o Node. Go no se mencionó como preferencia |

**Next.js para Rascal: no recomendado.** Su valor es SSR y rutas de servidor, que una app de escritorio no necesita. Con Tauri obliga a exportación estática. Vite + React cubre la UI con menos peso. Next.js podría servir más adelante para el Companion PWA, si aporta algo.

## 22.3 Recomendación

**Opción A, con salidas acotadas:**

- Shell Tauri 2 con UI React + Vite + TypeScript. Núcleo en Rust para PTY, procesos, Job Objects, SQLite, Git y eventos.
- Adaptadores de agentes que lanzan las CLIs oficiales desde Rust. No hace falta Node para eso.
- **Navegador de referencias y QA:** Playwright con Chromium y perfil persistente del usuario, lanzado bajo demanda como herramienta y no como servicio siempre activo. Sirve igual con A, B o C.
- Nodo Linux: el mismo núcleo Rust en modo headless.
- Lo que Codex resolvió (Job Object por intento, huella del diff, bloqueo persistido de worktree, frontera loopback) se conserva como diseño y se porta a Rust.

**Criterio de salida:** si el spike de la semana 1 muestra que PTY en ConPTY o la integración de CLIs en Rust bloquea el plazo, pasar a la opción B y mantener la misma UI.

**Spikes requeridos antes del ADR:** PTY con `portable-pty` en Windows; `codex app-server` y `claude -p --output-format stream-json` controlados desde Rust; Playwright con perfil persistente abriendo Behance y Dribbble; consumo de RAM en reposo de A frente a C.

---

# 23. Acceso desde el teléfono (propuesta del 20/11/2026)

**[USUARIO CONFIRMÓ]** Desde el teléfono quiere: ver tareas y progreso, leer y responder a agentes, aprobar o rechazar acciones, iniciar tareas, recibir alertas de errores y revisar servicios (§2, Ronda 2, P10). Editar código en el móvil no es prioridad.

## 23.1 Opciones de conexión

| Opción | Cómo funciona | A favor | En contra |
|---|---|---|---|
| **A. Tailscale + PWA servida por Rascal** | El núcleo Rust expone HTTPS/WebSocket solo en la IP de la red privada Tailscale. El teléfono abre la PWA dentro de esa red | Sin servidores de terceros que vean datos. Sin abrir puertos. Plan personal gratuito. Rápido de construir | Requiere la app Tailscale en el teléfono. Si el PC duerme, no hay nada que ver |
| **B. Nodo Linux como hub** | Rascal Desktop se conecta hacia fuera al nodo Linux. El teléfono se conecta al nodo, también dentro de Tailscale | El nodo siempre encendido guarda el último estado, encola aprobaciones y envía avisos aunque el PC duerma | Depende de que el nodo exista y esté estable |
| C. Cloudflare Tunnel + Access | URL pública protegida con login | No necesita app VPN en el teléfono | Superficie expuesta a internet. Dependencia de Cloudflare |
| D. Relay propio en la nube (como Deska) | Servidor intermedio con cifrado de extremo a extremo | La mejor experiencia sin VPN | Hay que construir y mantener un servicio en la nube. Contradice "personal primero" |
| E. App nativa (Expo/React Native) | App instalada | Push nativo e integración con el sistema | Mucho trabajo extra. No hace falta al inicio |

## 23.2 Recomendación

**A ahora, B cuando exista el nodo Linux. C, D y E no.**

1. **Fase móvil 1 (después del MVP de escritorio):** el núcleo Rust (`axum`) sirve una API y una PWA responsive que reutiliza componentes de la UI React. El servidor escucha solo en la interfaz Tailscale; nunca en `0.0.0.0` ni en internet.
2. **Emparejamiento:** código QR mostrado en Rascal Desktop. El teléfono recibe un token por dispositivo, revocable desde el escritorio. Cada acción queda auditada con el dispositivo que la hizo.
3. **Avisos push:** `ntfy` autoalojado en el nodo Linux (o ntfy.sh al inicio), con enlace directo a la tarea. Web Push de la PWA como alternativa. **POR VALIDAR:** en iOS, Web Push solo funciona con la PWA instalada en la pantalla de inicio.
4. **Fase móvil 2:** el nodo Linux hace de hub. El teléfono ve el último estado aunque el PC duerma, y el trabajo que corre en el nodo sigue activo. Un trabajo que solo existía en Windows aparece como pausado, nunca como activo.

## 23.3 Qué se puede hacer desde el teléfono

| Acción | Fase 1 | Condición |
|---|---|---|
| Ver tareas, estados, agentes, servicios y logs | Sí | Solo lectura |
| Aprobar o rechazar una solicitud de agente | Sí | Muestra qué, dónde, riesgo y comando o diff. Caduca |
| Responder a un agente | Sí | Solo si el adaptador admite enviar mensajes a la sesión |
| Iniciar una tarea | Sí | Solo tareas ya definidas, con su política de permisos |
| Reiniciar un servicio | Sí | Solo servicios configurados. Nunca Docker/WSL |
| Terminal interactiva | No, posterior | Requiere confirmación extra y una política propia |
| Editar código o hacer merge/push | No | Fuera de alcance móvil |

## 23.4 Dependencias por validar

- Que cada adaptador permita pausar a la espera de aprobación y reanudar con la respuesta. Codex App Server lo permite (S1). Claude Code CLI: **POR VALIDAR** (`--permission-prompt-tool` u otro mecanismo).
- Rendimiento de Tailscale y de la PWA en el teléfono del usuario.
- Recursos del nodo de 4 GB para hub + ntfy + núcleo Rascal headless.

---

# 24. Decisiones del usuario del 20/11/2026

Respuestas del usuario a las preguntas abiertas de la §14. Son decisiones aceptadas. Cambiarlas requiere un ADR nuevo.

| # | Tema | Decisión | Resuelve §14 |
|---|---|---|---|
| 1 | Fuente de tareas | **Roadmap Markdown canónico.** Rascal lo lee, lo edita con un formato fijo y detecta cambios hechos fuera (VS Code). SQLite guarda solo evidencia, sesiones, eventos y logs. Reemplaza [ADR-002](ADR-002.md) | P1 |
| 2 | Escritura de agentes | **Libre dentro del worktree de la tarea.** Requieren aprobación: salir del worktree, borrar fuera de él, secretos, migraciones, red y comandos peligrosos | P6, P13 |
| 3 | Integración | **Rascal prepara, el usuario aprueba.** Rascal muestra diff y checks, detecta conflictos y prepara commit y merge (o PR). Se ejecuta solo con un clic del usuario | P5 |
| 4 | Piloto | **Clon aislado de Averyn**, sin remoto de push. Averyn real no se toca hasta después de su feria | P15 |
| 5 | Servicios del piloto | Arrancan con `.bat`, scripts npm/pnpm y Docker Compose. Rascal debe importar los tres | P8 |
| 6 | Pruebas disponibles | Lint y TypeScript, unitarias y Playwright E2E | P7 |
| 7 | Repositorio | `git init` en `C:\tools\rascal`. El código de Codex queda en la rama `legacy-codex`. `main` empieza limpio con Tauri y los docs. Repo privado en GitHub | — |
| 8 | Layout | **Paneles acoplables por actividad**, con opción de sacar un panel flotante. No lienzo infinito | P9 |
| 9 | Identidad visual | **Tokens básicos antes del spike 1**: paleta, tipografía, espaciado y radios. La v0.1 se descartó por parecerse a Orca. Dirección definida por el usuario en [`docs/brand/DESIGN_DIRECTION.md`](../brand/DESIGN_DIRECTION.md) (visual Raycast, jerarquía Linear, paneles Zed, terminal Warp). **Tokens v0.3 aprobados** (vidrio translúcido con luz contenida) en tres niveles (primitivos, semánticos, componentes) en [`docs/brand/tokens.css`](../brand/tokens.css), con vista previa en [`docs/brand/preview.html`](../brand/preview.html) | — |
| 10 | Segundo agente | **OpenCode desde la semana 2**, para probar la revisión cruzada antes de que venza Codex. Claude Code entra como planner cuando llegue la suscripción | P2, P3 |
| 11 | Docker | **Lectura libre.** `docker compose up/down` del proyecto solo con aprobación. Nunca iniciar ni reiniciar Docker Desktop o WSL | P8, P13 |
| 12 | Cierre sin checks | Permitido solo por el usuario, con justificación escrita. Queda marcado "cerrada con excepción" | — |
| 13 | Reparación automática | **Hasta 2 intentos** dentro del worktree. Al tercer fallo se bloquea y notifica con la evidencia | P7 |
| 14 | Preview | **Panel embebido** en el MVP | P9 |
| 15 | Nodo Linux | **Debian estable sin GUI** en el PC de 2 núcleos y 4 GB | P12 |

## 24.1 Logo candidato

**[USUARIO ENVIÓ]** El 20/11/2026 compartió un isotipo: mapache en silueta, color crema cálido sobre un cuadrado negro con esquinas redondeadas, monocromático y geométrico. Encaja con la última preferencia explícita (§17).

**Estado:** candidato, no aprobado como definitivo. Pendiente:

- Vectorizar a SVG. La imagen recibida es raster.
- Probar legibilidad a 16, 24 y 32 px. El antifaz y las rayas de la cola pueden empastarse a tamaño pequeño, así que puede hacer falta una variante simplificada para el icono.
- Comprobar versiones sobre fondo claro y oscuro.

Los tokens de color del spike 1 parten de su paleta: negro casi puro y crema cálido como color de contenido, con superficies de grises neutros intermedios.

## 24.2 Siguen abiertas (no bloquean el spike 1)

- Fecha exacta de vencimiento de Codex.
- Si Claude Code CLI comparte la autenticación de la app de escritorio.
- Confirmar Mobbin, y autor y URL de Canvas UI.
- Especificaciones del PC 2 (Celeron): RAM y disco.
- Formato exacto del roadmap Markdown de Averyn (se lee del clon en la semana 1).
- Baseline aceptable de RAM y tiempo de arranque de Rascal (se mide en el spike 7).
