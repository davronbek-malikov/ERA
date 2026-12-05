import { randomUUID } from "node:crypto";

import { getTaskChain, taskTiming } from "@/server/ai/config";
import { AiError } from "@/server/ai/errors";
import { acquire, recordFailure, recordSuccess, releaseProbe, resetHealth } from "@/server/ai/gateway/health";
import { SWITCH_ON, retryDelay, sleep } from "@/server/ai/gateway/retry";
import { streamWithTimeouts } from "@/server/ai/gateway/timeout";
import { createAnthropicProvider } from "@/server/ai/providers/anthropic";
import { createOllamaProvider } from "@/server/ai/providers/ollama";
import { createOpenAiProvider } from "@/server/ai/providers/openai";
import type { AiProvider, AiTask, GatewayTrace, ProviderEvent, ProviderName, ProviderRequest } from "@/server/ai/types";

/*
 * ERA AI gateway (Phase 2, docs/ERA_AI_GATEWAY.md).
 *
 *   feature (tutor, assistants, study room) → getProvider(task) → task route → provider adapters → stream
 *
 * Per request it: tries the task's providers in order, skipping ones that are cooling down (gateway/health.ts);
 * retries the same provider for transient failures with backoff + jitter before any text was sent
 * (gateway/retry.ts); applies per-provider timeouts and one overall deadline (gateway/timeout.ts); switches
 * provider on quota, outage, auth or timeout; and records a trace (no content) for usage records and logs.
 *
 * After text already reached the user, a provider failure is NOT hidden: the gateway sends `reset` (the client
 * discards the partial answer) and the next provider answers from the start. Nothing partial is ever saved.
 */

function createProvider(provider: ProviderName, model: string): AiProvider {
  switch (provider) {
    case "anthropic":
      return createAnthropicProvider(model);
    case "openai":
      return createOpenAiProvider(model);
    case "gemini":
      return createOpenAiProvider(model, "gemini");
    case "groq":
      return createOpenAiProvider(model, "groq");
    case "ollama":
      return createOllamaProvider(model);
  }
}

/** Kept for existing callers and tests: clears every provider's health state. */
export function resetProviderCoolDowns() {
  resetHealth();
}

const healthKey = (provider: AiProvider) => `${provider.name}:${provider.model}`;

function logTrace(trace: GatewayTrace, result: string, startedAt: number) {
  // One line per request for operators: providers, outcomes, timings. Never prompts, answers or keys.
  console.info(
    `[ai-gateway] ${JSON.stringify({
      requestId: trace.requestId,
      task: trace.task,
      result,
      ms: Date.now() - startedAt,
      firstTokenMs: trace.firstTokenMs,
      retries: trace.retries,
      fallbacks: trace.fallbacks,
      skipped: trace.skipped,
      attempts: trace.attempts.map((attempt) => `${attempt.provider}/${attempt.model}:${attempt.outcome}:${attempt.ms}ms`)
    })}`
  );
}

export type GatewayOptions = { task?: AiTask; requestId?: string; skipped?: string[] };

/** The gateway over an ordered list of providers. Also used directly by the tests. */
export function createFallbackProvider(providers: AiProvider[], options: GatewayOptions = {}): AiProvider {
  const task: AiTask = options.task ?? "student-tutor";
  let active = providers[0];
  let trace: GatewayTrace = { requestId: options.requestId ?? randomUUID(), task, attempts: [], retries: 0, fallbacks: 0, skipped: [...(options.skipped ?? [])], firstTokenMs: null };

  return {
    get name() {
      return active.name;
    },
    get model() {
      return active.model;
    },
    get trace() {
      return trace;
    },
    async *stream(request: ProviderRequest): AsyncGenerator<ProviderEvent> {
      const startedAt = Date.now();
      trace = { ...trace, attempts: [], retries: 0, fallbacks: 0, skipped: [...(options.skipped ?? [])], firstTokenMs: null };
      const deadlineAt = startedAt + taskTiming(task).deadlineMs;
      let lastError: AiError | null = null;

      // Providers that may be used now; a cooling-down one is skipped. If every provider is cooling down, the first
      // one gets a single attempt (last resort), so ERA never refuses only because of an old failure.
      const order: Array<{ provider: AiProvider; lastResort: boolean }> = providers.map((provider) => ({ provider, lastResort: false }));
      let attemptedAny = false;

      for (let index = 0; index < order.length || (!attemptedAny && index === order.length); index += 1) {
        const lastResort = index === order.length;
        const provider = lastResort ? providers[0] : order[index].provider;
        const key = healthKey(provider);
        const access = lastResort ? "yes" : acquire(key);
        if (access === "no") {
          trace.skipped.push(`${key}:cooldown`);
          continue;
        }
        const probe = access === "probe";
        if (attemptedAny && lastError) trace.fallbacks += 1;
        attemptedAny = true;
        active = provider;

        for (let attempt = 0; ; attempt += 1) {
          if (Date.now() >= deadlineAt - 250) {
            if (probe) releaseProbe(key);
            const error = new AiError("ai-timeout", "request deadline reached");
            logTrace(trace, error.code, startedAt);
            throw error;
          }
          const attemptStarted = Date.now();
          let streamed = false;
          const timing = taskTiming(task, provider.name);
          try {
            for await (const event of streamWithTimeouts(provider, request, { firstEventMs: timing.firstEventMs, idleMs: timing.idleMs, deadlineAt })) {
              if (event.type === "text") {
                streamed = true;
                if (trace.firstTokenMs === null) trace.firstTokenMs = Date.now() - startedAt;
              }
              yield event;
            }
            recordSuccess(key);
            trace.attempts.push({ provider: provider.name, model: provider.model, outcome: "ok", ms: Date.now() - attemptStarted });
            logTrace(trace, "ok", startedAt);
            return;
          } catch (caught) {
            const error = caught instanceof AiError ? caught : new AiError("ai-provider-unavailable", caught instanceof Error ? caught.message : "unknown");
            trace.attempts.push({ provider: provider.name, model: provider.model, outcome: error.code.replace(/^ai-/, ""), ms: Date.now() - attemptStarted });
            if (request.signal.aborted || error.code === "ai-cancelled") {
              if (probe) releaseProbe(key);
              logTrace(trace, "cancelled", startedAt);
              throw request.signal.aborted ? new AiError("ai-cancelled") : error;
            }
            if (!SWITCH_ON.has(error.code)) {
              // A refusal or a bad request is not the provider's health problem, and another provider won't help.
              if (probe) releaseProbe(key);
              logTrace(trace, error.code, startedAt);
              throw error;
            }
            const wait = lastResort ? null : retryDelay(error, attempt, { streamed, deadlineAt, probe });
            if (wait !== null) {
              trace.retries += 1;
              console.warn(`[ai-gateway] ${trace.requestId} ${key} ${error.code}${error.logDetail ? ` (${error.logDetail})` : ""}; retrying in ${wait} ms`);
              await sleep(wait, request.signal);
              continue;
            }
            recordFailure(key, error.code, { retryAfterMs: error.retryAfterMs, probe });
            console.warn(`[ai-gateway] ${trace.requestId} ${key} failed (${error.code}${error.logDetail ? `: ${error.logDetail}` : ""}); trying the next provider`);
            lastError = error;
            if (streamed) yield { type: "reset" };
            break;
          }
        }
      }

      const error = lastError ?? new AiError("ai-provider-unavailable", "no provider answered");
      logTrace(trace, error.code, startedAt);
      throw error;
    }
  };
}

/**
 * The gateway for one task (with retries, timeouts and fallbacks). `skip` removes providers that are over their
 * daily budget. Throws `ai-not-configured` (safe message) when no provider is set up.
 */
export function getProvider(task: AiTask = "student-tutor", options: { requestId?: string; skip?: ReadonlySet<ProviderName> } = {}): AiProvider {
  const chain = getTaskChain(task);
  if (!chain.ok) throw new AiError("ai-not-configured", chain.reason);
  const allowed = options.skip?.size ? chain.providers.filter((entry) => !options.skip!.has(entry.provider)) : chain.providers;
  if (!allowed.length) throw new AiError("ai-provider-busy", "every provider is over its daily token budget");
  const skipped = chain.providers.filter((entry) => !allowed.includes(entry)).map((entry) => `${entry.provider}:${entry.model}:budget`);
  return createFallbackProvider(
    allowed.map((entry) => createProvider(entry.provider, entry.model)),
    { task, requestId: options.requestId, skipped }
  );
}
