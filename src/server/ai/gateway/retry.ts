import { AiError, type AiErrorCode } from "@/server/ai/errors";

/*
 * Retry policy of the AI gateway. Retries happen on the SAME provider only before any text reached the user,
 * only for transient failures, a bounded number of times, with exponential backoff and full jitter, never past
 * the request's overall deadline. Validation errors, refusals, auth and cancellations are never retried.
 */

/** Transient: the same provider may well answer if asked again shortly. */
// A timeout is not retried on the same (slow) provider: the next provider is tried instead.
const RETRY_ON: ReadonlySet<AiErrorCode> = new Set<AiErrorCode>(["ai-provider-busy", "ai-provider-unavailable", "ai-stream-interrupted", "ai-empty-response"]);

/** Failures where another provider may succeed (quota, outage, bad key, timeout). Refusal/cancel/limits are final. */
export const SWITCH_ON: ReadonlySet<AiErrorCode> = new Set<AiErrorCode>([
  "ai-provider-busy",
  "ai-provider-unavailable",
  "ai-provider-auth",
  "ai-not-configured",
  "ai-stream-interrupted",
  "ai-empty-response",
  "ai-timeout"
]);

const BASE_DELAY_MS = 500;
const MAX_DELAY_MS = 8_000;
/** A provider asking us to wait longer than this is treated as "busy": switch providers instead of waiting. */
export const MAX_RETRY_AFTER_MS = 20_000;

export function maxRetries() {
  const value = Number(process.env.ERA_AI_MAX_RETRIES);
  return Number.isInteger(value) && value >= 0 && value <= 5 ? value : 2;
}

/** Full jitter: random in [0, min(cap, base·2^attempt)], but never less than the provider's Retry-After. */
export function backoffDelay(attempt: number, retryAfterMs?: number, random: () => number = Math.random) {
  const ceiling = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** attempt);
  const jittered = Math.round(random() * ceiling);
  return Math.max(jittered, retryAfterMs ?? 0);
}

/**
 * Should the gateway try the same provider again? `attempt` counts retries already made (0 for the first failure).
 * Returns the wait in ms, or null to stop (switch provider or give up).
 */
export function retryDelay(error: AiError, attempt: number, options: { streamed: boolean; deadlineAt: number; probe: boolean }, now = Date.now(), random?: () => number): number | null {
  if (options.streamed || options.probe) return null;
  if (!RETRY_ON.has(error.code) || attempt >= maxRetries()) return null;
  if (error.retryAfterMs !== undefined && error.retryAfterMs > MAX_RETRY_AFTER_MS) return null;
  // A quota/rate limit without a short Retry-After usually lasts: switch instead of waiting.
  if (error.code === "ai-provider-busy" && error.retryAfterMs === undefined) return null;
  const wait = backoffDelay(attempt, error.retryAfterMs, random);
  return now + wait < options.deadlineAt - 1_000 ? wait : null;
}

export function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new AiError("ai-cancelled"));
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AiError("ai-cancelled"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Retry-After header → ms (seconds or an HTTP date). */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.ceil(Number(trimmed) * 1000);
  const date = Date.parse(trimmed);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}
