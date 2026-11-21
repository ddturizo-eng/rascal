# RASCAL — Product Blueprint

> **Versión:** 0.1 · **Estado:** Documento fundacional para planificación y desarrollo  
> **Producto:** Rascal (nombre provisional de uso personal)  
> **Categoría:** AI-native Development Workspace / entorno de ingeniería asistida por agentes  
> **Plataformas previstas:** escritorio Windows inicialmente; nodo Linux y acompañante móvil posteriormente  
> **Principio:** *Múltiples herramientas y agentes. Un espacio de trabajo. Tú mantienes el control.*

---

## 0. Resumen ejecutivo

**Rascal es una aplicación de escritorio local-first que reúne proyectos de software, agentes de IA, tareas, archivos, Git, terminales, procesos, documentación y validación de calidad en un mismo espacio de trabajo.** Su función más importante es **coordinar agentes compatibles —inicialmente Claude Code y Codex— mediante tareas estructuradas, dependencias, resultados verificables y aprobaciones humanas**.

No pretende ser otro editor de código, ni reemplazar los motores de IA, ni un chatbot con una terminal adjunta. Busca reducir la fragmentación de trabajo: hoy un desarrollador debe alternar continuamente entre IDE, navegadores, agentes, GitHub, Docker, capturas, roadmap y consola. Rascal hace visible y operable ese flujo desde una única interfaz.

La visión completa incluye **investigación visual, biblioteca de referencias y componentes, automatización de QA, trabajo paralelo con Git worktrees, transferencia de contexto, memoria de decisiones y supervisión remota**. Es una herramienta personal primero; **no está diseñada inicialmente para venta o multitenencia SaaS**. El naming comercial y el registro marcario quedan fuera del MVP.

**Resultado principal que debe demostrar la primera versión:** abrir un proyecto real (por ejemplo, Averyn), iniciar sus servicios, ver el roadmap, asignar tareas independientes a dos agentes compatibles, observar eventos y logs, ejecutar las pruebas correspondientes y aprobar los cambios sin tener que reorganizar manualmente muchas ventanas.

---

## 1. Problema que resuelve

### 1.1 Situación actual

- La investigación comienza con ChatGPT, navegadores, búsquedas de referencias y, en proyectos comerciales, análisis de competencia.
- El diseño puede requerir Behance, inspección web, capturas, extracción de HTML/CSS/recursos, búsqueda en React Bits y bibliotecas de componentes, y posterior implementación en Next.js.
- Se usan Claude y Codex —potencialmente OpenCode— con distintas fortalezas, pero las tareas y los avances están dispersos entre aplicaciones.
- Las terminales para frontend, API, workers, scripts y pruebas se abren por separado; el arranque del entorno puede depender de archivos `.bat`.
- El roadmap incluye identificador de tarea, responsable, dependencias y estado; los agentes pueden terminar código sin actualizar las tareas.
- Git, ramas, PR, documentación y pruebas se revisan en superficies separadas.
- Los criterios de arquitectura, mantenimiento, rendimiento y calidad visual se deben repetir a los agentes.
- Las pruebas de login u otros escenarios se hacen manualmente cuando no existe un entorno E2E configurado.
- Cuando un agente termina o se bloquea, puede que no se advierta inmediatamente; interesa recibir notificaciones también en el teléfono.

### 1.2 Costos y síntomas

- Interrupciones por cambiar de aplicación y buscar archivos o sesiones.
- Copiar/pegar contexto y enlaces constantemente.
- Duplicar trabajo, estados de tareas incorrectos y entregas sin evidencia.
- Conflictos entre agentes que tocan archivos compartidos.
- QA irregular; resultados visualmente mediocres o técnicamente incompletos.
- Difícil continuidad del trabajo fuera del PC principal.

### 1.3 Tesis

**El cuello de botella no es únicamente producir código, sino gestionar el trabajo alrededor del código y coordinar agentes con control y calidad.** Rascal es la capa de coordinación y observabilidad entre el desarrollador y sus herramientas existentes.

---

## 2. Público, contexto y posicionamiento

### 2.1 Usuario primario

Desarrollador full-stack individual que también realiza diseño de producto, investigación, infraestructura y entrega. Trabaja habitualmente en Windows, con proyectos web modernos (frecuentemente Next.js), backends, bases de datos, Docker, GitHub y agentes de IA. Puede ejecutar un worker en un PC antiguo con Debian/Ubuntu Server.

### 2.2 Usuarios futuros posibles (no requisitos del MVP)

- Freelancers con múltiples proyectos.
- Pequeños estudios digitales.
- Equipos de ingeniería que requieran permisos, auditoría, sincronización y colaboración humana.

### 2.3 Propuesta de valor

**De una intención a cambios verificables, con agentes coordinados y supervisión humana.**

### 2.4 No objetivos

- No construir un IDE completo como VS Code.
- No entrenar ni hospedar modelos grandes localmente como requisito.
- No suplantar las apps oficiales de Claude/Codex ni automatizarlas mediante hacks de pantalla si no existe integración soportada.
- No sustituir Docker, GitHub, Figma o el navegador: integrarlos donde aporte valor.
- No permitir que agentes operen con permisos ilimitados.
- No intentar automatizar completamente el criterio de diseño o garantizar “cero bugs”.
- No crear desde el inicio un SaaS comercial, cobros, organizaciones, roles complejos o infraestructura distribuida pesada.

---

## 3. Principios de diseño del producto

1. **Local-first:** proyectos y estado disponibles sin un servidor central; funciones remotas opcionales.
2. **Unificado, no abarrotado:** información centralizada con paneles acoplables y layouts por actividad, no todas las ventanas visibles a la vez.
3. **Agentes reemplazables:** adaptar proveedores mediante contratos; no depender de un solo modelo.
4. **Humano como autoridad:** el orquestador propone y ejecuta solo dentro de permisos explícitos.
5. **Estado verificable:** completar una tarea requiere evidencia definida, no la afirmación del agente.
6. **Mínimo privilegio:** scopes por proyecto, directorio, herramienta y acción.
7. **Reversibilidad:** worktrees, diffs, checkpoints, revisión antes de integrar.
8. **Observabilidad desde el inicio:** logs, eventos, responsables, errores y tiempos.
9. **Documentación como código:** Markdown en repositorios más índice local reconstruible.
10. **Extender lo existente:** aprovechar Git, Playwright, CLI oficiales, skills, scripts y librerías ya probadas.
11. **Rendimiento pragmático:** medir antes de agregar Rust/Go a todo; evitar servicios siempre activos innecesarios.
12. **No fingir autonomía:** declarar claramente cuándo una operación depende de presencia humana, credenciales o hardware.

---

## 4. Experiencia de usuario e información

### 4.1 Modelo mental

**Workspace → Proyecto → Actividad → Tarea → Ejecución → Evidencia → Aprobación**.

Cada proyecto es un espacio de trabajo independiente y persistente (layouts, servicios, ramas, sesiones, tareas, documentación). No se pierde el estado al cambiar de proyecto.

### 4.2 Pantallas principales

| Pantalla / panel | Contenido | MVP |
|---|---|---|
| Inicio / proyectos | proyectos recientes, ruta local, estado resumido | Sí |
| Workspace | paneles acoplables, actividad, avisos, selector de proyecto | Sí |
| Task Board | ID, descripción, estado, responsable, dependencias, aceptación | Sí |
| Agent Hub | sesiones, proveedor, tarea, estado, salida, aprobaciones, transferencias | Sí, base |
| Terminal & Services | terminal PTY, procesos, acciones rápidas, logs, puertos | Sí |
| Files | árbol y lectura/abrir en editor, búsqueda simple | Sí, base |
| Git & Review | rama, diff, cambios, worktrees, PR enlazado | Sí, base |
| QA | comandos, resultados, adjuntos y evidencias | Sí, base |
| Knowledge | Markdown, reglas y decisiones indexadas | Básico en MVP |
| Research Library | referencias, capturas, URL, etiquetas, colecciones | Posterior |
| Design Review | referencias vs capturas, responsive, revisión visual | Posterior |
| Remote Companion | seguimiento, aprobación, notificaciones, comandos restringidos | Posterior |
| Settings & Security | perfiles, políticas, integraciones, credenciales, almacenamiento | Sí |

### 4.3 Layouts de actividad

- **Build:** explorador + agente principal + terminal/servicios + preview opcional.
- **Review:** task board + diff + QA + comentario/revisor independiente.
- **Design (posterior):** referencias + navegador/preview + capturas + agente.

Los layouts son persistentes y editables. Atajos para cambiar actividad; pestañas por sesión/proceso dentro de cada panel. El explorador no sustituye al editor: abrir archivo en VS Code u otro editor preferido.

### 4.4 Notificaciones

Eventos útiles: tarea terminada, bloqueo, aprobación requerida, test fallido, servicio caído, conflicto de integración. Evitar notificar cada token o cambio trivial. Avisos de escritorio en MVP; notificaciones móviles posteriormente.

### 4.5 Diseño visual / identidad

- **Nombre de trabajo:** Rascal (provisional; no iniciar registro comercial todavía).
- **Personalidad:** ingenioso, resolutivo, curioso y ligeramente travieso, sin apariencia infantil.
- **Símbolo:** mapache original; la bolsa de “hallazgos” representa la habilidad para reunir herramientas y recursos, no el robo literal ni un símbolo genérico de código.
- **Logo de aplicación:** extremadamente simple; máximo unas pocas masas claras, reconocible a 16–32 px. No tratar una ilustración compleja como icono final.
- **Mascota:** separada del isotipo; puede ser más expresiva para documentación/estados.
- **Prohibiciones:** anime/avatar gaming, múltiples paneles flotantes, `< />` como relleno, degradados excesivos, accesorios evidentes de personajes conocidos o imitaciones de Docker/Marvel.
- **Paleta y tipografía:** pendientes de validación. Preferir dark neutral y tipografía funcional para densidad de información. No consolidar como definitiva ninguna imagen generada durante exploración.

---

## 5. Modelo de tareas y orquestación

### 5.1 Entidad `Task`

Campos sugeridos:

```text
id (p. ej. AVE-124)
project_id
title, description
status: backlog | ready | running | blocked | in_review | in_qa | changes_requested | done | cancelled
priority
assignee: human | agent_instance_id
dependencies: task_id[]
acceptance_criteria[]
allowed_paths[] / denied_paths[]
required_checks[]
branch / worktree_id
artifacts[] (diffs, commits, capturas, logs, reportes, PR)
created_at, updated_at, completed_at
human_approval_status
```

El sistema puede importar/adaptar roadmaps Markdown existentes. **No mantener dos fuentes de verdad sin estrategia:** definir cuál es canónica (por defecto base local estructurada) y ofrecer sincronización explícita a Markdown. Para repositorios que usan Markdown como fuente canónica, implementar más adelante un adaptador de reconciliación bidireccional con detección de conflictos.

### 5.2 Estados y transiciones

`backlog → ready → running → in_review → in_qa → done`; ramas `blocked`, `changes_requested`, `cancelled`. Las transiciones tienen reglas: no ejecutar tarea con dependencias incompletas; no pasar a `done` si faltan verificaciones obligatorias o aprobación requerida.

### 5.3 Planificación paralela

- Construir grafo acíclico de dependencias (DAG).
- Sugerir tareas independientes para ejecución concurrente.
- Detectar rutas de archivo potencialmente conflictivas.
- Limitar concurrencia por CPU/RAM, proveedor, permiso y presupuesto de uso.
- Aislar trabajo de escritura con ramas/worktrees por tarea o agente.
- Registrar reasignaciones y motivos.

### 5.4 Coordinación entre agentes

**No se comunican mediante mensajes informales sin estado.** El orquestador intercambia paquetes estructurados:

```json
{
  "task_id": "AVE-124",
  "goal": "Implementar y validar un flujo de login de prueba",
  "context_refs": ["docs/architecture.md", "src/auth/"],
  "constraints": ["No modificar migraciones", "No usar datos reales"],
  "expected_artifacts": ["diff", "test_report", "notes"],
  "acceptance_criteria": ["Pruebas E2E en cuenta de prueba"]
}
```

Roles *por tarea*, no fijos por proveedor: `planner`, `implementer`, `reviewer`, `qa`, `researcher`. La plataforma puede recomendar un agente según capacidades observadas y disponibilidad, pero la recomendación no implica que el proveedor admita todas las funciones. Un agente distinto revisa cambios, con pruebas deterministas como evidencia principal.

### 5.5 Transferencia de contexto

El handoff incluye **objetivo, decisión tomada, estado, archivos relevantes, diff, errores, verificaciones, restricciones y pendientes**. Evitar copiar historiales completos por defecto. Cada paquete tiene versión, procedencia, timestamp y referencias a artefactos.

### 5.6 Aprobaciones

- Acciones de solo lectura: generalmente permitidas.
- Tests y reportes dentro del sandbox: permitidos si están en allowlist.
- Preparar commits: permitido; ejecutar commit, push o merge según política explícita.
- Editar archivos: aprobación o permiso delimitado por tarea y rutas.
- Borrar archivos, tocar secretos, bases de datos, migraciones, producción, despliegues o comandos peligrosos: aprobación explícita; ciertas acciones prohibidas por defecto.
- Solicitudes expiran y muestran **qué**, **dónde**, **riesgo**, **comando/diff** y **consecuencias**.

---

## 6. Integraciones y adaptadores

### 6.1 Estrategia

Priorizar **interfaces oficiales soportadas**, con adaptadores intercambiables. La existencia de apps de escritorio con una suscripción no garantiza acceso programático a todas sus sesiones. Separar siempre autenticación del proveedor, API de pago, SDK/CLI y app de escritorio. No suponer reutilización automática de una suscripción en todas las integraciones.

### 6.2 Contrato mínimo `AgentAdapter`

```typescript
interface AgentAdapter {
  id: string;
  capabilities(): Promise<AgentCapabilities>;
  startSession(ctx: SessionContext): Promise<AgentSession>;
  send(sessionId: string, instruction: AgentInstruction): Promise<void>;
  events(sessionId: string): AsyncIterable<AgentEvent>;
  requestStop(sessionId: string): Promise<void>;
  respondToApproval?(requestId: string, decision: ApprovalDecision): Promise<void>;
}
```

`AgentCapabilities` declara soporte real de: sesiones, reanudación, archivos, herramientas, worktrees, aprobación, stream, cancelación, límites de contexto, uso remoto. **Nunca mostrar controles no soportados por el adaptador.**

### 6.3 Orden de integración

1. Adaptador de agente simulado para validar UI y eventos.
2. Un proveedor real, con ejecución y cancelación fiables.
3. Segundo proveedor real, con revisión cruzada y handoff.
4. OpenCode u otros proveedores vía adaptadores independientes.

### 6.4 Otras integraciones

- Git CLI local desde proceso controlado.
- GitHub: enlaces y metadata de PR en MVP; API/connector y revisiones enriquecidas posteriormente.
- VS Code: abrir ruta/archivo/linea en editor, sin replicar IDE.
- Docker Compose: mostrar estado y ejecutar comandos explícitamente habilitados; **no reiniciar Docker Desktop/WSL autónomamente**.
- Playwright: proyectos de prueba y evidencia.
- Browser/website-forensics, React Bits, bibliotecas de componentes, Figma/Canva: integraciones posteriores para investigación y diseño.

---

## 7. Terminal, procesos y entornos

### 7.1 Process Manager

- Configurar servicios por proyecto: `name`, `cwd`, `command`, `env_profile`, `ports`, `healthcheck`, `startup_order`, `shutdown_signal`.
- Botones Start/Stop/Restart con permisos.
- Logs por servicio, filtros, errores, estado y consumo básico de recursos.
- Detectar puertos ocupados y healthchecks fallidos.
- Presets importables desde scripts existentes (`.bat`, npm scripts, Compose), inicialmente manuales.
- No ejecutar instrucciones arbitrarias de agentes con permisos del usuario sin confirmación/política.

### 7.2 Terminal

PTY real para uso humano, pestañas por proceso/sesión, scrollback, copia y búsqueda, estado persistido. No tratar la captura del texto de una terminal como fuente confiable de estados de tareas: integrar eventos de adaptadores cuando existan.

### 7.3 Docker en Windows

Debido a problemas previos con Docker Desktop/WSL, no iniciarlo o finalizarlo en segundo plano por defecto. Usar `docker info`/healthchecks como lectura; cambios solo mediante acción explícita. Separar errores de WSL, Docker Engine y contenedores de proyecto.

---

## 8. Quality Engine: QA verificable

### 8.1 Modelo de QA

- **Nivel 1 — determinista:** typecheck, lint, unitarias, build, pruebas de integración/API.
- **Nivel 2 — funcional/visual:** Playwright E2E, capturas comparables, responsive, pruebas de accesibilidad automatizables.
- **Nivel 3 — análisis asistido:** agente revisor independiente para detectar riesgos, sugerir casos, revisar arquitectura, seguridad y diseño con referencias a evidencia.

Ninguna IA puede demostrar ausencia total de bugs. Definir **criterios y cobertura**, no “QA experto” como garantía vaga.

### 8.2 Selección de tests basada en cambios

Perfiles por tipo de tarea (`frontend`, `backend`, `auth`, `database`, `infra`, `design`). Ejecutar checks adecuados y bloquear cierre solo cuando sean obligatorios; una ejecución completa en cada cambio sería costosa y lenta.

### 8.3 Autenticación y datos de prueba

Playwright debe utilizar usuarios de prueba, estados autenticados protegidos y entornos aislados. Nunca guardar tokens, cookies o credenciales en evidencia compartida o commits. Las interacciones con biometría, hardware, dispositivos físicos o sistemas productivos requieren protocolos específicos y pueden permanecer manuales.

### 8.4 Ciclo de reparación

`ejecución → fallo → evidencia → tarea correctiva → reejecución`, con límites de intentos y tiempo. Tras varios fallos, escalar al usuario. Nunca entrar en bucles autónomos ilimitados.

### 8.5 Artefactos

Cada ejecución adjunta reportes estructurados, duración, salida, capturas (si aplica), commit o hash de código probado y estado `passed/failed/skipped/inconclusive`.

---

## 9. Investigación y diseño (fase posterior, arquitectura prevista)

### 9.1 Biblioteca global y por proyecto

- Guardar URL, título, tags, capturas, notas, procedencia y condiciones de uso.
- Colecciones reutilizables globales y referencias específicas del proyecto.
- Componentes de UI con enlaces a fuente oficial, ejemplos y compatibilidad de framework.
- Diferenciar referencias públicas de recursos que pueden reutilizarse legalmente: **referenciar no otorga permiso para copiar código, imágenes o marca**.

### 9.2 Flujo de diseño esperado

Investigar → capturar → analizar estructura visual y componentes → seleccionar dirección → implementar → comparar capturas → corregir → aprobar.

### 9.3 website-forensics

Integrar la capacidad ya utilizada de inspección/replicación con reportes de DOM/CSS y comparación visual, respetando licencias y términos de sitios. Los resultados deben describir estructura, tipografía, espaciado, jerarquía y comportamiento; no un generador genérico de UI.

### 9.4 Evaluación visual

Comparación de referencia e implementación con viewport fijo, checks de accesibilidad, responsive y diferencias visuales. El sistema puede detectar anomalías y sugerir mejoras; **calidad estética final requiere decisión humana**.

---

## 10. Knowledge & Memory

- Mantener documentación Markdown existente por repositorio (`README`, `docs/`, ADR, convenciones, roadmap).
- Indexar texto localmente con metadatos y referencias al archivo exacto.
- Registrar decisiones importantes (`ADR`), razones, alternativas rechazadas y fecha.
- Reglas reutilizables por tipo de proyecto: arquitectura, rendimiento, seguridad, estilo visual, pruebas.
- Contexto enviado a agentes en paquetes específicos de tarea, con tamaño limitado.
- Si el índice falla o se elimina, debe ser reconstruible desde archivos canónicos.
- Búsqueda semántica/embeddings opcionales y posteriores; empezar por búsqueda de texto/metadata.

---

## 11. Arquitectura de referencia

### 11.1 Decisión técnica sugerida (por validar con spikes)

- **Desktop:** Tauri 2 + React + TypeScript, UI modular.
- **Runtime local:** sidecar Node.js/TypeScript para orquestación e integraciones que requieran procesos largos; usar Rust nativo solo donde Tauri/OS lo justifique.
- **Persistencia:** SQLite local (WAL, migraciones, backups), datos de proyectos separados por IDs.
- **Terminal:** PTY compatible con Windows; abstracción multiplataforma más adelante.
- **Eventos:** bus tipado y persistencia de eventos importantes, no necesariamente event sourcing completo.
- **Procesos:** child processes aislados y supervisados.
- **Git:** worktrees y CLI; no implementar Git desde cero.
- **QA:** proceso runner con timeouts y logs.
- **Worker Linux posterior:** servicio Node/TypeScript o binario compatible, autenticación y políticas propias.
- **Móvil posterior:** web responsive/PWA de supervisión (no app nativa inicialmente).

**Alternativa pragmática:** comenzar con un prototipo Node + web local si Tauri añade fricción temprana; conservar límites claros para incorporar el shell desktop. No introducir Go o Rust en toda la base por una supuesta mejora de rendimiento sin medición.

### 11.2 Componentes

```text
Rascal Desktop (Tauri / React)
  ├── Workspace UI
  ├── Tasks / Agents / Terminal / Git / QA panels
  └── IPC API tipada
          ↓
Rascal Core (sidecar local)
  ├── Project Registry + Task Graph
  ├── Orchestrator + Approval Engine
  ├── Agent Adapter Registry
  ├── Process & Terminal Manager
  ├── Git / Worktree Service
  ├── Knowledge Index + Context Builder
  ├── QA Runner + Artifact Store
  └── SQLite + Event Journal
          ↓ (opcional, futuro)
Rascal Node (Linux, conexión cifrada y autenticada)
  ├── Job Runner con capacidades declaradas
  ├── Estado / Logs / Artefactos
  └── Cola y sincronización controlada
          ↕
Remote Companion (PWA móvil)
```

### 11.3 Estructura sugerida de monorepo

```text
rascal/
  apps/
    desktop/            # Tauri + React
    companion/          # futuro, web/PWA
  packages/
    core/               # dominio: proyectos, tareas, políticas, eventos
    agent-adapters/     # interfaces + implementaciones por proveedor
    process-manager/    # terminal/servicios/health
    git-service/        # diff, worktrees, PR metadata
    qa-engine/          # checks y reportes
    knowledge/          # indexación, contexto, ADR
    shared/             # schemas, tipos y validación
    ui/                 # componentes y tokens visuales
  services/
    worker/             # futuro, Linux
  docs/
    product/
    architecture/
    decisions/
    security/
  examples/
    sample-project/
  tests/
```

Evitar dividir en microservicios de red durante el MVP. Son módulos del mismo runtime local, con contratos claros.

### 11.4 Modelo de datos inicial

`Project`, `WorkspaceLayout`, `Task`, `Dependency`, `AgentProvider`, `AgentSession`, `AgentEvent`, `ApprovalRequest`, `ServiceDefinition`, `ProcessRun`, `Worktree`, `CheckDefinition`, `CheckRun`, `Artifact`, `KnowledgeDocument`, `DecisionRecord`, `Notification`.

Tablas con IDs estables, timestamps, `schema_version`, claves foráneas y auditoría mínima. Los artefactos grandes viven como archivos con referencias en DB; no llenar SQLite de capturas/videos.

---

## 12. Seguridad, privacidad y fallos

### 12.1 Límites de confianza

- El contenido de repositorios, documentación y páginas web es **dato no confiable**; puede incluir instrucciones maliciosas para agentes.
- Un agente no decide sus propios privilegios ni puede editar políticas/allowlists.
- Las herramientas tienen permisos explícitos por proyecto y tarea.
- Abrir proyectos no debe ejecutar automáticamente scripts arbitrarios.
- Evitar exponer puertos de administración a la internet pública.

### 12.2 Credenciales

- Guardar tokens y secretos en almacén seguro del sistema operativo cuando sea posible; nunca en Markdown ni registros de eventos.
- Separar credenciales locales, proveedores, GitHub, bases de datos y worker.
- Redactar secretos en logs/artifacts; establecer políticas de retención.
- Permitir revocación de conexiones y rotación de credenciales.

### 12.3 Operaciones de alto riesgo

Borrados, `rm -rf`, `git reset --hard`, force-push, migraciones, manipulación de datos reales, despliegues productivos, cambios de Docker/WSL o instalaciones privilegiadas no se ejecutan sin confirmación contextual. Para operaciones destructivas diseñar snapshots/backups y plan de rollback.

### 12.4 Disponibilidad

- Cierre inesperado de la app: recuperar sesiones conocidas, procesos en ejecución y tareas; **no asumir que se pueden reanudar conversaciones de proveedores si el adaptador no lo soporta**.
- Caída de un agente: marcar `blocked/failed`, preservar artefactos, permitir reintentar.
- Conflicto de worktrees: bloquear integración y solicitar resolución.
- Falla de QA: reportar y asociar evidencia; nunca marcar tarea como terminada automáticamente.
- Sin internet: funcionalidades locales siguen operativas; proveedores remotos muestran estado no disponible.

---

## 13. Worker Linux doméstico y acceso móvil (posterior)

### 13.1 Hardware disponible aproximado

PC antiguo con Intel Celeron, **4–8 GB RAM** y **256 GB almacenamiento**; se debe confirmar RAM real, arquitectura CPU y tipo de disco antes de dimensionar.

### 13.2 Función adecuada

Nodo para cola ligera, estado compartido, sincronización, notificaciones, tareas CLI ligeras y algunos checks. **No** alojar LLM grandes ni ejecutar múltiples builds pesadas de Next.js/E2E en paralelo. Evitar observabilidad pesada por defecto.

### 13.3 Sistema operativo y servicios

Debian estable u Ubuntu Server LTS (sin GUI), SSH con llaves, firewall, Docker Engine/Compose si realmente hace falta, backups y red privada (por ejemplo, Tailscale). Desplegar solo Rascal Node y dependencias indispensables. No publicar administración abierta en internet.

### 13.4 Modelo de ejecución

La tarea solo continúa si el worker posee **código, credenciales autorizadas, dependencias y capacidad de cómputo propios**. Suspender Windows interrumpe tareas que se ejecuten exclusivamente allí. No existe migración mágica de procesos en curso.

### 13.5 Remote Companion

Priorizar ver estado y logs, aprobar con contexto, enviar instrucciones a sesiones remotas compatibles, iniciar trabajos predefinidos y recibir avisos. Autenticación fuerte, sesiones revocables, permisos reducidos y registro de auditoría. No permitir shell remoto arbitrario desde una notificación sin control adicional.

---

## 14. Estrategia de implementación por fases

### Fase 0 — Spikes y decisiones (no sobreconstruir)

1. Prototipo Tauri + sidecar con eventos y un proceso local.
2. Probar PTY en Windows, cancelación de procesos y recuperación de logs.
3. Validar interfaz oficial de **un** proveedor con sesión/stream/aprobación reales.
4. Validar segundo proveedor y intercambio de paquetes de tareas.
5. Probar `git worktree` con dos tareas paralelas en repositorio de muestra.
6. Definir migraciones SQLite, permisos y retención.

**Salida:** matriz de capacidades confirmadas por adaptador y decisión técnica documentada.

### Fase 1 — MVP local usable

- Registro y apertura de proyectos; workspace persistente.
- Explorador/abrir en VS Code.
- Terminales reales, servicios con logs y estado.
- Task Board con dependencias y criterios de aceptación.
- Una sesión de agente integrada con eventos confiables.
- Segundo adaptador integrado; tarea independiente o review básico.
- Git status/diff y worktrees por tarea.
- QA runner (lint/typecheck/test, Playwright si el proyecto ya tiene suites).
- Aprobaciones para acciones sensibles y notificaciones de escritorio.
- Documentación Markdown enlazada.

**Caso de aceptación integral:** en Averyn, configurar frontend/API y ejecutar un ciclo de tarea con dos agentes y QA desde el workspace.

### Fase 2 — Diferenciación del producto

- Orquestador con recomendaciones y DAG de dependencias.
- Handoff estructurado y revisión cruzada entre proveedores.
- Importación y sincronización segura de roadmap Markdown.
- Perfiles de QA por tipo de cambio; evidencia visual y reportes.
- Contexto/indexación de documentos y reglas reutilizables.
- Previews integradas y layouts Design/Review más potentes.

### Fase 3 — Research & Design

- Biblioteca de referencias global/por proyecto.
- Captura, análisis de estructuras, búsquedas de componentes.
- Comparación visual y asistencia a revisión de jerarquía/responsive.
- Integraciones opcionales con herramientas creativas según APIs reales y licencias.

### Fase 4 — Distributed & Mobile

- Worker Linux doméstico, cola confiable, sincronización y permisos de red.
- PWA móvil para notificaciones, aprobaciones y seguimiento.
- Reanudación de trabajos permitidos en nodo siempre encendido.

### Fase comercial eventual (fuera de alcance)

Naming final y verificación ante SIC clases 9/42, licencias, telemetría opt-in, actualización automática, distribución, soporte, multiusuario, permisos organizacionales y modelo de negocio.

---

## 15. Historias de usuario y criterios de aceptación

| ID | Historia | Criterio observable |
|---|---|---|
| RS-001 | Como usuario quiero abrir un proyecto y recuperar mi espacio | Reaparecen paneles y servicios configurados sin ejecutar comandos involuntarios |
| RS-002 | Quiero iniciar frontend y API sin abrir varias terminales | Ambos aparecen en Services con PID/estado/logs/puertos |
| RS-003 | Quiero asignar una tarea a un agente | Se registra proveedor, sesión, task ID y eventos |
| RS-004 | Quiero que dos agentes trabajen en paralelo | Dos worktrees independientes y detección de conflictos |
| RS-005 | Quiero una revisión independiente | Reviewer recibe diff, criterios y evidencia, no solo un mensaje informal |
| RS-006 | Quiero que el roadmap refleje la realidad | El estado cambia mediante reglas; `done` requiere checks y aprobación |
| RS-007 | Quiero ejecutar QA antes de cerrar | Resultado de checks enlazado a commit/tarea con logs |
| RS-008 | Quiero autorizar acciones peligrosas | Operaciones sensibles bloqueadas hasta una aprobación informada |
| RS-009 | Quiero recuperarme de un cierre inesperado | Estado y artefactos quedan persistidos; se muestra lo no recuperable |
| RS-010 | Quiero recibir una alerta cuando una tarea se bloquea | Notificación de escritorio con acción para abrir tarea |

---

## 16. Requisitos no funcionales (objetivos iniciales, medir y ajustar)

- La app puede abrirse y visualizar proyectos aunque el motor de IA esté desconectado.
- Sin procesos pesados ocultos al iniciar; opciones explícitas de autoarranque.
- El UI no bloquea durante streaming, pruebas o procesos largos.
- Terminal y logs con truncamiento/rotación para evitar crecimiento indefinido.
- SQLite con migraciones reversibles cuando sea factible; backup previo a cambios mayores.
- Cada proceso tiene cancelación, timeout y limpieza controlada.
- Cada acción importante tiene evento persistente y correlación por tarea.
- Permisos por proyecto y límites de path; no lectura fuera de rutas autorizadas.
- Logs sensibles y artefactos privados por defecto.
- El rendimiento se mide con una baseline de CPU/RAM/arranque; no inventar SLA antes de pruebas.
- Accesibilidad de teclado, foco visible y contraste suficiente.

---

## 17. Métricas para validar valor real

Medir un flujo actual **antes** de usar Rascal y repetirlo con el MVP:

1. Número de aplicaciones y ventanas alternadas para completar una tarea.
2. Minutos para iniciar frontend, backend y herramientas.
3. Intervenciones manuales de coordinación entre agentes.
4. Porcentaje de tareas con estado coherente respecto al código y checks.
5. Porcentaje de tareas con evidencias de QA válidas.
6. Tiempo transcurrido entre bloqueo de agente y detección por usuario.
7. Número de conflictos de cambios concurrentes.
8. CPU/RAM del entorno en reposo y bajo carga.
9. Tiempo invertido en corregir interfaces que no respetan referencias (fase Design).

No prometer porcentajes de ahorro sin datos.

---

## 18. Riesgos y mitigaciones

| Riesgo | Mitigación |
|---|---|
| APIs/SDK no permiten administrar sesiones deseadas | Spikes tempranos, matriz de capacidades, fallback CLI soportado |
| Suscripción no cubre integraciones programáticas | Configurar cada proveedor y sus costos/condiciones explícitamente |
| Dos agentes modifican los mismos archivos | Worktrees, bloqueos, revisión de integración |
| Estado de tareas desincronizado | Fuente de verdad definida y reconciliación auditada |
| Agentes dan resultados “sloppy” | Criterios de aceptación, estándares por proyecto y QA medible |
| Agentes ejecutan acciones peligrosas | Permission engine independiente, sandbox, aprobaciones |
| Automatización de pruebas falsa confianza | Reportar cobertura/limitaciones; revisión humana |
| Tauri/sidecars se vuelven complejos | Prototipos pequeños; modular monolith |
| Servidor doméstico sobrecargado | Jobs ligeros, límites de concurrencia, profiling |
| Demasiadas funciones antes de usar el producto | MVP basado en flujo real de Averyn, hitos verticales |
| Dependencia de branding no definitivo | Rascal como nombre interno y assets reemplazables |

---

## 19. Primer backlog priorizado

### P0 — empezar aquí

- [ ] ADR-001: confirmar stack y límites proceso/UI.
- [ ] Crear monorepo, scripts de desarrollo, lint/typecheck/tests y CI básica.
- [ ] Modelos tipados de `Project`, `Task`, `AgentSession`, `Event`, `Approval`.
- [ ] Persistencia SQLite + migraciones y backups.
- [ ] Shell desktop con selector de proyectos y layouts.
- [ ] Process Manager con comando configurado, health y logs.
- [ ] PTY terminal y políticas mínimas de ejecución.
- [ ] Task Board y criterios de aceptación.
- [ ] Adaptador mock + visualización de eventos.
- [ ] Integrar proveedor real A y verificar cancelación/aprobación.
- [ ] Integrar proveedor real B y probar revisión cruzada.
- [ ] Git diff/status/worktrees.
- [ ] QA runner con reportes y bloqueo de `done`.
- [ ] Flujo end-to-end del proyecto piloto.

### P1 — siguiente incremento

- [ ] DAG/planificación de tareas concurrentes.
- [ ] Handoff estructurado y artefactos por agente.
- [ ] Sync/import de roadmap Markdown.
- [ ] Document index básico y ADRs.
- [ ] Notificaciones de escritorio bien filtradas.
- [ ] Visual review básico con Playwright.

### P2 — después de validar uso diario

- [ ] Biblioteca Research/Design.
- [ ] Website-forensics como plugin.
- [ ] Worker Linux y sincronización.
- [ ] Companion PWA.
- [ ] APIs externas adicionales, integraciones de diseño.

---

## 20. Decisiones abiertas que NO bloquean el inicio

1. Diseño final de isotipo y tipografía; el logo exploratorio no está aprobado.
2. Elegir herramientas precisas para paneles docking y terminal PTY.
3. Definir cuál de Claude/Codex se integra primero según capacidad oficial actual.
4. Definir si la fuente canónica de tareas inicial es DB o Markdown en cada proyecto.
5. Elegir esquema de scopes de filesystem y sandbox por proveedor/OS.
6. Elegir retención de logs/artifacts, tamaño máximo y respaldo.
7. Decidir cuándo agregar un worker Linux según mediciones reales.
8. Registrar nombre comercial: **fuera de alcance por ahora**.

---

## 21. Definición de “listo” para el MVP

Rascal v0.1 está listo para uso diario cuando:

- Se puede abrir un proyecto real y restaurar workspace/layout.
- Se pueden iniciar/detener servicios configurados y consultar sus logs.
- Dos adaptadores de agente compatibles pueden recibir instrucciones y reportar estado sin depender de copiar/pegar entre aplicaciones.
- Una tarea tiene responsable, dependencias, estado, diff y evidencias.
- Al menos una tarea se implementa y otra se revisa de forma independiente; las ejecuciones paralelas no pisan archivos.
- Se ejecutan pruebas relevantes y el resultado condiciona el cierre.
- Ninguna acción sensible se ejecuta sin la autorización que dicta la política.
- La sesión puede recuperarse después de cerrar la UI, con limitaciones declaradas.
- El flujo completo ahorra pasos frente al procedimiento actual, medidos con un proyecto piloto.

---

## 22. Instrucción de arranque para el equipo/agente desarrollador

> **Implementa Rascal por entregas verticales, no por módulos decorativos.** Empieza por el prototipo de escritorio y Process Manager, luego la integración de un agente oficial con eventos reales, la segunda integración, la gestión de tareas y el QA. Cada entrega debe incluir un flujo ejecutable, pruebas, documentación de decisiones, problemas conocidos y evidencia de funcionamiento. No presupongas acceso a APIs ni capacidades que aún no han sido verificadas. No implementes funciones de nube/móvil ni branding avanzado antes de validar el flujo local. Mantén aprobaciones para operaciones sensibles y evita sobreingeniería.

---

**Documento de trabajo:** deberá versionarse en `docs/product/PRODUCT_BLUEPRINT.md`; cualquier cambio significativo debe quedar reflejado en ADR y backlog. El producto seguirá evolucionando según la experiencia real de uso, no por acumulación de funcionalidades.
