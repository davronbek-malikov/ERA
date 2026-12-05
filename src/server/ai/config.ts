import type { AgentKind, AiTask, ProviderName } from "@/server/ai/types";

/*
 * AI configuration, read from environment variables on the server only (docs/ERA_AI_PROVIDER_CONFIGURATION.md).
 * No key is ever hardcoded, logged or sent to the browser.
 */

function env(name: string) {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

/** A non-negative decimal (money). Missing or invalid → fallback. */
function moneyEnv(name: string, fallback: number) {
  const raw = env(name);
  const parsed = raw === undefined ? Number.NaN : Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 100_000 ? parsed : fallback;
}

function intEnv(name: string, fallback: number, min: number, max: number) {
  const raw = env(name);
  const parsed = raw === undefined ? Number.NaN : Number(raw);
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

/** Default model per provider. Only Claude has a safe built-in default; others must be named explicitly. */
const DEFAULT_MODELS: Partial<Record<ProviderName, string>> = {
  anthropic: "claude-opus-5-5",
  // Groq (OpenAI-compatible API): an open-weight model with tool calling. Override with ERA_MODEL_NAME.
  groq: "openai/gpt-oss-120b"
};

/** Models used when a provider serves as a FALLBACK (override with ERA_MODEL_ANTHROPIC / _OPENAI / _GEMINI / _GROQ). */
const FALLBACK_MODELS: Record<Exclude<ProviderName, "ollama">, string> = {
  anthropic: "claude-opus-5-5",
  openai: "gpt-4.1-mini",
  gemini: "gemini-2.5-flash",
  groq: "openai/gpt-oss-120b"
};

const AUTO_ORDER: Array<Exclude<ProviderName, "ollama">> = ["anthropic", "openai", "gemini", "groq"];

function hasKey(provider: ProviderName) {
  switch (provider) {
    case "anthropic":
      return Boolean(env("ANTHROPIC_API_KEY") ?? env("ANTHROPIC_AUTH_TOKEN"));
    case "openai":
      return Boolean(env("OPENAI_API_KEY") ?? env("ERA_API_KEY"));
    case "gemini":
      return Boolean(env("GEMINI_API_KEY") ?? env("GOOGLE_API_KEY"));
    case "groq":
      return Boolean(env("GROQ_API_KEY"));
    case "ollama":
      return true;
  }
}

function modelFor(provider: ProviderName) {
  const specific = env(`ERA_MODEL_${provider.toUpperCase()}`);
  if (specific) return specific;
  return provider === "ollama" ? env("OLLAMA_MODEL") : FALLBACK_MODELS[provider];
}

export type ProviderChain = { ok: true; providers: Array<{ provider: ProviderName; model: string }> } | { ok: false; reason: string };

/**
 * The provider used first (ERA_LLM_PROVIDER) and the ones ERA switches to when it runs out of tokens, is rate
 * limited or is down. ERA_LLM_FALLBACKS="openai,gemini,groq" sets the order; when it isn't set, every other
 * provider that has an API key is used, in the order Anthropic → OpenAI → Gemini → Groq. "none" turns it off.
 */
export function getProviderChain(): ProviderChain {
  const primary = getProviderConfig();
  if (!primary.ok) return primary;
  const providers = [{ provider: primary.provider, model: primary.model }];
  const raw = env("ERA_LLM_FALLBACKS")?.toLowerCase();
  if (raw === "none" || raw === "off") return { ok: true, providers };
  const wanted = raw
    ? raw.split(/[\s,]+/).filter(Boolean).map((name) => (name === "claude" ? "anthropic" : name))
    : AUTO_ORDER.filter((name) => hasKey(name));
  for (const name of wanted) {
    if (!["anthropic", "openai", "gemini", "groq", "ollama"].includes(name)) continue;
    const provider = name as ProviderName;
    if (providers.some((entry) => entry.provider === provider) || !hasKey(provider)) continue;
    const model = modelFor(provider);
    if (model) providers.push({ provider, model });
  }
  return { ok: true, providers };
}

const PROVIDER_NAMES: readonly ProviderName[] = ["anthropic", "openai", "gemini", "groq", "ollama"];

function envName(task: AiTask) {
  return task.toUpperCase().replace(/-/g, "_");
}

/**
 * The provider chain for one task. `ERA_AI_ROUTE_<TASK>` (e.g. ERA_AI_ROUTE_STUDY_GRADE="groq, anthropic:claude-haiku-5-5")
 * sets its own order and models; providers without a key are left out. Without it, the global chain is used.
 */
export function getTaskChain(task: AiTask): ProviderChain {
  const raw = env(`ERA_AI_ROUTE_${envName(task)}`);
  if (!raw) return getProviderChain();
  const providers: Array<{ provider: ProviderName; model: string }> = [];
  for (const part of raw.split(",").map((item) => item.trim()).filter(Boolean)) {
    const [rawName, ...modelParts] = part.split(":");
    const name = (rawName.trim().toLowerCase() === "claude" ? "anthropic" : rawName.trim().toLowerCase()) as ProviderName;
    if (!PROVIDER_NAMES.includes(name) || !hasKey(name) || providers.some((entry) => entry.provider === name)) continue;
    const model = modelParts.join(":").trim() || modelFor(name);
    if (model) providers.push({ provider: name, model });
  }
  return providers.length ? { ok: true, providers } : getProviderChain();
}

type TaskTiming = { firstEventMs: number; idleMs: number; deadlineMs: number };

/** Defaults per task. Study guides write long answers (the route allows 300 s); chat must feel responsive. */
const TASK_TIMING: Record<AiTask, TaskTiming> = {
  "student-tutor": { firstEventMs: 90_000, idleMs: 60_000, deadlineMs: 150_000 },
  "teacher-assistant": { firstEventMs: 90_000, idleMs: 60_000, deadlineMs: 170_000 },
  "admin-assistant": { firstEventMs: 90_000, idleMs: 60_000, deadlineMs: 170_000 },
  "study-guide": { firstEventMs: 180_000, idleMs: 90_000, deadlineMs: 280_000 },
  "study-ask": { firstEventMs: 60_000, idleMs: 45_000, deadlineMs: 90_000 },
  "study-grade": { firstEventMs: 60_000, idleMs: 45_000, deadlineMs: 90_000 }
};

/**
 * Timeouts for one task and provider. Overrides: ERA_AI_DEADLINE_<TASK>_MS (whole request),
 * ERA_AI_TIMEOUT_<PROVIDER>_MS (first event from that provider), ERA_AI_IDLE_TIMEOUT_MS (silence between events).
 */
export function taskTiming(task: AiTask, provider?: ProviderName): TaskTiming {
  const base = TASK_TIMING[task];
  return {
    deadlineMs: intEnv(`ERA_AI_DEADLINE_${envName(task)}_MS`, base.deadlineMs, 5_000, 900_000),
    firstEventMs: provider ? intEnv(`ERA_AI_TIMEOUT_${provider.toUpperCase()}_MS`, base.firstEventMs, 1_000, 900_000) : base.firstEventMs,
    idleMs: intEnv("ERA_AI_IDLE_TIMEOUT_MS", base.idleMs, 1_000, 900_000)
  };
}

export type ProviderConfig =
  | { ok: true; provider: ProviderName; model: string }
  | { ok: false; reason: string };

/** Which provider and model serve requests. Decided server-side; clients cannot choose. */
export function getProviderConfig(): ProviderConfig {
  const raw = env("ERA_LLM_PROVIDER")?.toLowerCase();
  if (!raw) return { ok: false, reason: "ERA_LLM_PROVIDER is not set" };
  const provider = raw === "claude" ? "anthropic" : raw;
  if (provider !== "anthropic" && provider !== "openai" && provider !== "gemini" && provider !== "groq" && provider !== "ollama") {
    return { ok: false, reason: `ERA_LLM_PROVIDER "${raw}" is not supported` };
  }
  const model = env("ERA_MODEL_NAME") ?? DEFAULT_MODELS[provider];
  if (!model) return { ok: false, reason: `ERA_MODEL_NAME is required for ${provider}` };
  return { ok: true, provider, model };
}

export const aiLimits = {
  /** Upper bound for one answer (includes the model's thinking on Claude). */
  maxOutputTokens: () => intEnv("ERA_AI_MAX_OUTPUT_TOKENS", 8000, 256, 64000),
  /** Earlier turns sent with each request. */
  maxHistoryMessages: () => intEnv("ERA_AI_MAX_HISTORY_MESSAGES", 12, 0, 50),
  /** Requests per user per UTC day, by agent. */
  dailyRequests: (agent: AgentKind) =>
    intEnv(
      agent === "student" ? "ERA_AI_DAILY_REQUESTS_STUDENT" : agent === "teacher" ? "ERA_AI_DAILY_REQUESTS_TEACHER" : "ERA_AI_DAILY_REQUESTS_ADMIN",
      agent === "student" ? 100 : 200,
      0,
      100_000
    ),
  /** Provider-reported tokens (input + output) per user per UTC day, all agents together. */
  dailyTokens: () => intEnv("ERA_AI_DAILY_TOKENS_PER_USER", 500_000, 0, 100_000_000),
  /** Requests per user per minute (burst protection, in-memory). */
  perMinute: () => intEnv("ERA_AI_REQUESTS_PER_MINUTE", 8, 1, 600),
  /**
   * Level 3 (money): estimated USD per user per UTC day, by agent. 0 turns it off. Only calls with a known price
   * count (see getModelPrice); the token limit above covers the rest.
   */
  dailyCostUsd: (agent: AgentKind) =>
    moneyEnv(
      agent === "student" ? "ERA_AI_DAILY_COST_USD_STUDENT" : agent === "teacher" ? "ERA_AI_DAILY_COST_USD_TEACHER" : "ERA_AI_DAILY_COST_USD_ADMIN",
      agent === "student" ? 2 : agent === "teacher" ? 5 : 10
    ),
  /** Estimated USD for the whole platform per UTC day. 0 (default) = off. */
  platformDailyCostUsd: () => moneyEnv("ERA_AI_DAILY_COST_USD_TOTAL", 0),
  /** Optional requests per user per day for one task (e.g. ERA_AI_DAILY_REQUESTS_STUDY_GRADE=60). null = off. */
  taskDailyRequests: (task: AiTask): number | null => {
    const value = intEnv(`ERA_AI_DAILY_REQUESTS_${envName(task)}`, -1, 0, 100_000);
    return value < 0 ? null : value;
  },
  /** Optional tokens per provider per day for the whole platform (e.g. ERA_AI_DAILY_TOKENS_ANTHROPIC). Over it, the provider is skipped. */
  providerDailyTokens: (provider: ProviderName): number | null => {
    const value = intEnv(`ERA_AI_DAILY_TOKENS_${provider.toUpperCase()}`, -1, 0, 1_000_000_000);
    return value < 0 ? null : value;
  }
};

/** Claude request options. `ERA_AI_EFFORT=""` (empty) omits effort for models that don't support it. */
export const anthropicOptions = {
  effort: (): "low" | "medium" | "high" | "xhigh" | "max" | null => {
    const raw = process.env.ERA_AI_EFFORT;
    if (raw !== undefined && raw.trim() === "") return null;
    const value = (raw ?? "medium").trim().toLowerCase();
    return value === "low" || value === "medium" || value === "high" || value === "xhigh" || value === "max" ? value : "medium";
  },
  /** Server-side refusal fallback ("default" routing). Set ERA_AI_ANTHROPIC_FALLBACKS=off to disable. */
  fallbacksEnabled: () => (env("ERA_AI_ANTHROPIC_FALLBACKS") ?? "default").toLowerCase() !== "off"
};

/*
 * Prices in USD per million tokens. Claude prices are Anthropic's published first-party rates at the time
 * of writing (verify at https://www.anthropic.com/pricing before relying on them). Other providers have no
 * built-in price: set ERA_AI_PRICE_INPUT_PER_MTOK / ERA_AI_PRICE_OUTPUT_PER_MTOK, otherwise cost is recorded
 * as null — never guessed.
 */
const PRICE_TABLE: Record<string, { input: number; output: number }> = {
  "claude-opus-5-5": { input: 4, output: 20 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5 }
};

export function getModelPrice(model: string, provider?: string): { input: number; output: number } | null {
  // Per provider (e.g. ERA_AI_PRICE_GROQ_INPUT_PER_MTOK / _OUTPUT_PER_MTOK), so fallbacks are priced too.
  if (provider) {
    const name = provider.toUpperCase();
    const providerInput = env(`ERA_AI_PRICE_${name}_INPUT_PER_MTOK`);
    const providerOutput = env(`ERA_AI_PRICE_${name}_OUTPUT_PER_MTOK`);
    if (providerInput && providerOutput && Number.isFinite(Number(providerInput)) && Number.isFinite(Number(providerOutput))) {
      return { input: Number(providerInput), output: Number(providerOutput) };
    }
  }
  const input = Number(env("ERA_AI_PRICE_INPUT_PER_MTOK"));
  const output = Number(env("ERA_AI_PRICE_OUTPUT_PER_MTOK"));
  if (Number.isFinite(input) && Number.isFinite(output) && env("ERA_AI_PRICE_INPUT_PER_MTOK") && env("ERA_AI_PRICE_OUTPUT_PER_MTOK")) {
    return { input, output };
  }
  return PRICE_TABLE[model] ?? null;
}

export function providerEnv() {
  return {
    openaiApiKey: env("OPENAI_API_KEY") ?? env("ERA_API_KEY"),
    openaiBaseUrl: (env("OPENAI_BASE_URL") ?? "https://api.openai.com/v1").replace(/\/+$/, ""),
    groqApiKey: env("GROQ_API_KEY"),
    geminiApiKey: env("GEMINI_API_KEY") ?? env("GOOGLE_API_KEY"),
    geminiBaseUrl: (env("GEMINI_BASE_URL") ?? "https://generativelanguage.googleapis.com/v1beta/openai").replace(/\/+$/, ""),
    groqBaseUrl: (env("GROQ_BASE_URL") ?? "https://api.groq.com/openai/v1").replace(/\/+$/, ""),
    ollamaBaseUrl: (env("OLLAMA_BASE_URL") ?? "http://127.0.0.1:11434").replace(/\/+$/, "")
  };
}
