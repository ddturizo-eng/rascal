# Recomendación de modelo por tipo de tarea

Revisado: 2026-12-20. Revisar cada mes: los rankings cambian cada pocas semanas.

## Qué hace

Mientras escribes la petición de un intento, Rascal la clasifica por palabras clave
(`ui/src/agent/recommend.ts`). Es código y no gasta tokens. Luego propone los modelos que
mejor rinden en ese tipo de trabajo, pero solo entre los que tienes disponibles: el catálogo de
Claude Code y `opencode models`.

- **Chip junto al selector** («Para «Arreglar un fallo»: Kimi K3.1 Pro»): un clic elige el
  modelo y, en un intento nuevo, también el agente.
- **Grupo «Recomendado para…»** arriba del selector de modelo. Cada modelo explica por qué.
- En un intento abierto, el agente queda fijo y solo se recomiendan los modelos de ese agente.

No decide por ti. Es un punto de partida, y el check del proyecto dice si funcionó.

## Tabla

| Tipo de tarea | Primero | Alternativa | Por qué |
|---|---|---|---|
| Planificar o decidir (arquitectura, diseño, comparar) | Claude Opus | Claude Sonnet | Un mal plan hace fallar todo lo que viene después; aquí rinde pagar el modelo de frontera. |
| Interfaz y frontend | Claude Opus | GPT-6.3 Astra (OpenCode), Claude Sonnet | Son los dos primeros de Code Arena WebDev, que se basa en votos de desarrolladores. |
| Arreglar un fallo | Kimi K3.1 Pro (OpenCode) | Claude Sonnet | Es el mejor modelo abierto en tareas de agente con terminal (≈67 % en Terminal-Bench 4.0). |
| Configurar, scripts, CI, migraciones | Kimi K3.1 Pro | Claude Sonnet (64 %) | Mismo motivo que la fila anterior. |
| Escribir pruebas | DeepSeek V4 Pro | Kimi K3.1 Pro | ≈78 % en SWE-bench Verified (Epoch), a una fracción del precio; el check dice si las pruebas valen. |
| Cambio mecánico o de texto | DeepSeek V4.1 Flash gratuito | DeepSeek V4.1 Flash por API | Gratis, y suficiente para cambios acotados. |

Si hay varios proveedores con el mismo modelo, el orden es: `opencode-go` (suscripción plana),
`opencode`, el proveedor directo y, al final, los agregadores.

## Fuentes y cautelas

Se prefieren las evaluaciones independientes a las cifras que publica cada laboratorio.

- [Artificial Analysis · Terminal-Bench 4.0](https://artificialanalysis.ai/models/comparisons/kimi-k3-1-pro-vs-glm-5-3-flash)
  (octubre de 2026):
  - Kimi K3.1 Pro ≈67 %, GLM-5.3-Flash ≈33 %, DeepSeek V4.1 Flash ≈34 %.
  - Vals AI confirma el orden: 63,6 % frente a 31,8 %.
- [SWE-bench Verified, tablero de Epoch](https://www.benchleader.com/benchmarks/swe_bench_verified_epoch)
  (diciembre de 2026):
  - Claude Opus 4.7 83,5 %, GLM 5.2 78,7 %, DeepSeek V4 Pro 77,6 %, Qwen3.7 Max 77,3 %,
    Kimi K2.6 76,7 %.
  - Epoch califica SWE-bench Verified de defectuoso por probable contaminación, y los resultados
    dependen mucho del scaffold.
- [Code Arena · WebDev](https://arena.ai/leaderboard/code/webdev/frontend) (diciembre de 2026):
  GPT-6.3 Astra y Claude Opus 5.5 primero y segundo; la posición cambia de una semana a otra.
- Guías de coste para agentes, como
  [CodingFleet](https://codingfleet.com/blog/most-cost-effective-ai-models-for-coding-in-2026-the-complete-budget-ranking/):
  - Coinciden en DeepSeek como el modelo barato por defecto.
  - Son blogs con precios y versiones inconsistentes: cuentan como experiencia, no como medida.

Lo que no se usó:

- **Cifras propias de cada laboratorio.** Por ejemplo, GLM-5.3 declara 88,2 en
  Terminal-Bench 2.1 y una ejecución independiente le da ≈41 %.
- **Modelos «coder» especializados.** En Code Arena, Qwen3-Coder-480B queda en el puesto 106,
  muy por debajo de los modelos generales.

## Lo que hay que validar

Esto es la hipótesis inicial. Lo que cuenta es tu uso: qué modelo pasa el check sin ayuda en
tus repos y en cuántos intentos. Si una fila falla de forma repetida, se cambia en
`RULES` de `recommend.ts`, junto con su prueba.
