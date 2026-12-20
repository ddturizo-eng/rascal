/**
 * Recomendación de modelo según el tipo de tarea: lógica pura, sin tokens (ver
 * `recommend.test.ts`). Rascal clasifica la petición por palabras clave y propone, de los
 * modelos disponibles (catálogo de Claude Code y `opencode models`), los que mejor rinden en
 * ese tipo de trabajo según evaluaciones independientes.
 *
 * Fuentes y fecha en `docs/product/RECOMENDACION-MODELOS.md`. Las tablas cambian cada pocas
 * semanas: revisar al menos una vez al mes. Se prefieren las evaluaciones independientes
 * (Artificial Analysis, Epoch, Code Arena) a las cifras que publica cada laboratorio.
 */

export type TaskKind = "plan" | "ui" | "bug" | "terminal" | "tests" | "mechanical";

export interface Source {
  label: string;
  url: string;
  /** `independiente`: evaluación de terceros. `guías`: experiencia publicada, menos fiable. */
  kind: "independiente" | "guías";
}

export const SOURCES = {
  aaTerminal: {
    label: "Artificial Analysis · Terminal-Bench 4.0 (oct. 2026)",
    url: "https://artificialanalysis.ai/models/comparisons/kimi-k3-1-pro-vs-glm-5-3-flash",
    kind: "independiente",
  },
  epochSwe: {
    label: "SWE-bench Verified, tablero de Epoch (dic. 2026)",
    url: "https://www.benchleader.com/benchmarks/swe_bench_verified_epoch",
    kind: "independiente",
  },
  arenaWebdev: {
    label: "Code Arena · WebDev, votos de desarrolladores (dic. 2026)",
    url: "https://arena.ai/leaderboard/code/webdev/frontend",
    kind: "independiente",
  },
  budget: {
    label: "Guías de coste para agentes de código (oct.–nov. 2026)",
    url: "https://codingfleet.com/blog/most-cost-effective-ai-models-for-coding-in-2026-the-complete-budget-ranking/",
    kind: "guías",
  },
} satisfies Record<string, Source>;

/** Un modelo candidato: en qué agente, cómo reconocerlo en el catálogo y por qué. */
interface Candidate {
  agent: "claude" | "opencode";
  /** Nombre corto para mostrar. */
  name: string;
  /** Reconoce el id en el catálogo (`opus`, `claude-opus-5-5`, `opencode-go/kimi-k3.1-pro`…). */
  match: RegExp;
  why: string;
}

interface Rule {
  kind: TaskKind;
  label: string;
  /** Palabras que delatan el tipo de tarea (sin tildes, en minúsculas). */
  words: RegExp;
  candidates: Candidate[];
  sources: Source[];
}

const OPUS: Candidate = { agent: "claude", name: "Claude Opus", match: /(^opus$|claude-opus)/, why: "" };
const SONNET: Candidate = { agent: "claude", name: "Claude Sonnet", match: /(^sonnet$|claude-sonnet)/, why: "" };
const KIMI: Candidate = { agent: "opencode", name: "Kimi K3.1 Pro", match: /kimi-k3\.1-pro$/, why: "" };
const DS_PRO: Candidate = { agent: "opencode", name: "DeepSeek V4 Pro", match: /deepseek-v4-pro$/, why: "" };
const DS_FREE: Candidate = { agent: "opencode", name: "DeepSeek V4.1 Flash (gratis)", match: /deepseek-v4\.1-flash-free$/, why: "" };
const DS_FLASH: Candidate = { agent: "opencode", name: "DeepSeek V4.1 Flash", match: /(deepseek\/deepseek-flash|deepseek-v4\.1-flash)$/, why: "" };
const GPT_ASTRA: Candidate = { agent: "opencode", name: "GPT-6.3 Astra", match: /^openai\/gpt-6\.3-astra$/, why: "" };

const c = (base: Candidate, why: string): Candidate => ({ ...base, why });

/** En orden de prioridad cuando una petición encaja en varios tipos con el mismo peso. */
export const RULES: Rule[] = [
  {
    kind: "plan",
    label: "Planificar o decidir",
    words: /\b(arquitectura|disen[ao]r?|planifica|plan(ea|ifica)?|propon|propuesta|estrategia|adr|evalua|compara|investiga|que (deberia|conviene)|architecture|design|trade-?offs?)\b/,
    candidates: [
      c(OPUS, "Decidir y planificar es donde más rinde un modelo de frontera: un plan malo hace fallar a todos los ejecutores. Primero en SWE-bench Verified entre los que evalúa Epoch."),
      c(SONNET, "Casi la calidad de Opus en código con menos uso de tu plan."),
    ],
    sources: [SOURCES.epochSwe],
  },
  {
    kind: "ui",
    label: "Interfaz y frontend",
    words: /\b(ui|ux|interfaz|frontend|front-end|css|estilos?|tailwind|componentes?|react|vue|svelte|pantallas?|maqueta|landing|responsive|animaci\w*|layout|boton(es)?|modal|formulario)\b/,
    candidates: [
      c(OPUS, "Entre los dos primeros de Code Arena WebDev (votos de desarrolladores en tareas de frontend)."),
      c(GPT_ASTRA, "Primero en Code Arena WebDev en diciembre. Va con tu clave de OpenAI en OpenCode."),
      c(SONNET, "Buena alternativa a Opus con menos uso del plan."),
    ],
    sources: [SOURCES.arenaWebdev],
  },
  {
    kind: "bug",
    label: "Arreglar un fallo",
    words: /\b(bug|error(es)?|falla|fallo|arregla|corrige|depura|debug|crash|excepcion|no funciona|roto|rompe|traceback|stack ?trace|regresion)\b/,
    candidates: [
      c(KIMI, "El modelo abierto más fuerte en tareas de agente con terminal (≈67 % en Terminal-Bench 4.0, por encima de Claude Sonnet 5.5 con 64 %). Reproduce, prueba y corrige."),
      c(SONNET, "Si Kimi no lo resuelve en dos intentos con el check, sube a Claude."),
    ],
    sources: [SOURCES.aaTerminal],
  },
  {
    kind: "terminal",
    label: "Configurar, scripts, CI o migraciones",
    words: /\b(instala\w*|configura\w*|ci|pipeline|docker\w*|deploy|despliega\w*|scripts?|migraci\w*|build|compila\w*|dependencias?|entorno|terminal|comandos?|github actions|setup|npm|pnpm|cargo)\b/,
    candidates: [
      c(KIMI, "Líder entre los abiertos en Terminal-Bench 4.0 (≈67 %): tareas largas de shell, instalar y configurar."),
      c(SONNET, "Alternativa de frontera con calidad parecida en terminal (64 %)."),
    ],
    sources: [SOURCES.aaTerminal],
  },
  {
    kind: "tests",
    label: "Escribir pruebas",
    words: /\b(tests?|pruebas?|cobertura|coverage|specs?|unitari\w*|e2e|testing)\b/,
    candidates: [
      c(DS_PRO, "≈78 % en SWE-bench Verified (tablero de Epoch), cerca de los mejores, a una fracción del precio. Las pruebas tienen criterio claro: el check dice si están bien."),
      c(KIMI, "Si las pruebas exigen montar entorno o ejecutar mucho en terminal."),
    ],
    sources: [SOURCES.epochSwe, SOURCES.aaTerminal],
  },
  {
    kind: "mechanical",
    label: "Cambio mecánico o de texto",
    words: /\b(renombra\w*|rename|formatea\w*|format|typos?|ortografi\w*|comentarios?|documenta\w*|readme|docs?|traduce\w*|boilerplate|crud|mueve|reordena|lint|textos?|copys?)\b/,
    candidates: [
      c(DS_FREE, "Gratis y suficiente para cambios acotados; las guías de coste lo señalan como el modelo barato por defecto."),
      c(DS_FLASH, "La misma familia por API, muy barata, si el gratuito está saturado."),
    ],
    sources: [SOURCES.budget, SOURCES.aaTerminal],
  },
];

/** Sin tildes y en minúsculas, para comparar palabras. */
export function normalize(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

/** Tipo de tarea con más coincidencias; empate: el primero de `RULES`. `null` si no encaja. */
export function classify(text: string): Rule | null {
  const t = normalize(text);
  let best: Rule | null = null;
  let score = 0;
  for (const r of RULES) {
    const n = (t.match(new RegExp(r.words.source, "g")) ?? []).length;
    if (n > score) {
      best = r;
      score = n;
    }
  }
  return best;
}

/** Proveedores de OpenCode en orden de preferencia: suscripción plana, directo, agregadores. */
export const PROVIDER_ORDER = ["opencode-go", "opencode", "deepseek", "moonshotai", "openrouter", "nvidia", "github-copilot", "google", "openai"];

const providerRank = (id: string) => {
  const p = id.split("/")[0];
  const i = PROVIDER_ORDER.indexOf(p);
  return i < 0 ? PROVIDER_ORDER.length : i;
};

export interface Pick {
  agent: "claude" | "opencode";
  /** Valor exacto del catálogo de ese agente. */
  value: string;
  name: string;
  why: string;
}

export interface Recommendation {
  kind: TaskKind;
  label: string;
  picks: Pick[];
  sources: Source[];
}

/**
 * Modelos recomendados para `text` entre los disponibles: `claude` son los valores del
 * selector de Claude (alias o ids), `opencode` los de `opencode models`. Solo `agents` (en un
 * intento abierto, el suyo). `null` si el texto no encaja o no hay ninguno disponible.
 */
export function recommend(text: string, available: { claude: string[]; opencode: string[] }, agents: ("claude" | "opencode")[] = ["claude", "opencode"]): Recommendation | null {
  if (normalize(text).trim().length < 8) return null;
  const rule = classify(text);
  if (!rule) return null;
  const picks: Pick[] = [];
  for (const cand of rule.candidates) {
    if (!agents.includes(cand.agent)) continue;
    const pool = cand.agent === "claude" ? available.claude : available.opencode;
    const hits = pool.filter((id) => cand.match.test(id)).sort((a, b) => providerRank(a) - providerRank(b) || a.length - b.length);
    if (hits.length) picks.push({ agent: cand.agent, value: hits[0], name: cand.name, why: cand.why });
  }
  return picks.length ? { kind: rule.kind, label: rule.label, picks, sources: rule.sources } : null;
}

/** Nombre legible de un modelo de OpenCode si es uno de los que la tabla conoce («DeepSeek V4 Pro»). */
export function knownName(id: string): string | null {
  for (const r of RULES) for (const c of r.candidates) if (c.agent === "opencode" && c.match.test(id)) return c.name;
  return null;
}
