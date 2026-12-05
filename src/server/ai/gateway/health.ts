import type { AiErrorCode } from "@/server/ai/errors";

/*
 * Provider health (circuit breaker), per server instance. It resets on a new deployment, which is fine: it only
 * decides which provider to try first, never whether a user may use AI.
 *
 *   closed ──(failures ≥ threshold, or one quota/auth failure)──► open (cooldown) ──(cooldown over)──► half-open
 *   half-open: exactly ONE request may probe the provider; the others keep using the next provider.
 *   probe succeeds → closed.   probe fails → open again with a longer cooldown (doubled, capped).
 */

export type HealthState = "closed" | "open" | "half-open";

type Entry = {
  failures: number;
  openUntil: number;
  /** Cooldown used last time, so a failed probe can double it. */
  cooldownMs: number;
  /** A probe in flight (lease end), so concurrent requests don't all hit a recovering provider. */
  probeUntil: number;
  lastError: AiErrorCode | null;
};

/** One failure of these opens the circuit at once: retrying them soon won't help. */
const IMMEDIATE: ReadonlySet<AiErrorCode> = new Set<AiErrorCode>(["ai-provider-busy", "ai-provider-auth", "ai-not-configured"]);

const COOLDOWN_MS: Partial<Record<AiErrorCode, number>> = {
  "ai-provider-busy": 5 * 60_000,
  "ai-provider-auth": 30 * 60_000,
  "ai-not-configured": 30 * 60_000
};
const DEFAULT_COOLDOWN_MS = 2 * 60_000;
const MAX_COOLDOWN_MS = 60 * 60_000;
/** A probe that never reports back (crashed request) frees the provider again after this long. */
const PROBE_LEASE_MS = 3 * 60_000;

function threshold() {
  const value = Number(process.env.ERA_AI_FAILURE_THRESHOLD);
  return Number.isInteger(value) && value >= 1 && value <= 20 ? value : 3;
}

const entries = new Map<string, Entry>();

function entry(key: string): Entry {
  let value = entries.get(key);
  if (!value) {
    value = { failures: 0, openUntil: 0, cooldownMs: 0, probeUntil: 0, lastError: null };
    entries.set(key, value);
  }
  return value;
}

export function healthState(key: string, now = Date.now()): HealthState {
  const value = entries.get(key);
  if (!value || value.openUntil === 0) return "closed";
  return now < value.openUntil ? "open" : "half-open";
}

/**
 * May this request use the provider now? Closed: yes. Open: no. Half-open: only the first caller (the probe).
 * Returns "probe" for that caller, so the gateway knows not to retry it.
 */
export function acquire(key: string, now = Date.now()): "yes" | "probe" | "no" {
  const state = healthState(key, now);
  if (state === "closed") return "yes";
  if (state === "open") return "no";
  const value = entry(key);
  if (value.probeUntil > now) return "no";
  value.probeUntil = now + PROBE_LEASE_MS;
  return "probe";
}

export function recordSuccess(key: string) {
  entries.delete(key);
}

/** Counts a failure; opens the circuit when needed. `retryAfterMs` (provider's own wait) lengthens the cooldown. */
export function recordFailure(key: string, code: AiErrorCode, options: { retryAfterMs?: number; probe?: boolean } = {}, now = Date.now()) {
  const value = entry(key);
  value.failures += 1;
  value.lastError = code;
  value.probeUntil = 0;
  if (!options.probe && !IMMEDIATE.has(code) && value.failures < threshold()) return;
  const base = COOLDOWN_MS[code] ?? DEFAULT_COOLDOWN_MS;
  const cooldown = Math.min(MAX_COOLDOWN_MS, Math.max(options.probe ? value.cooldownMs * 2 : base, base, options.retryAfterMs ?? 0));
  value.cooldownMs = cooldown;
  value.openUntil = now + cooldown;
}

/** Releases a probe lease without a verdict (for example the user cancelled). */
export function releaseProbe(key: string) {
  const value = entries.get(key);
  if (value) value.probeUntil = 0;
}

/** For logs and the usage trace: providers currently cooling down. */
export function coolingDown(now = Date.now()) {
  return [...entries.entries()].filter(([, value]) => value.openUntil > now).map(([key, value]) => ({ key, until: value.openUntil, lastError: value.lastError }));
}

export function resetHealth() {
  entries.clear();
}
