/**
 * Phase 2 — AI gateway (direct tests, no real provider). Covers the retry policy (backoff + jitter, Retry-After,
 * deadline), provider health (threshold, cooldown, one recovery probe, no retry storm), per-provider timeouts,
 * fallback tracing, per-task routing, cost estimation, the three usage limit levels and idempotency.
 * Uses fake in-memory providers and the isolated test database started by tests/security/run.mjs.
 */
import assert from "node:assert/strict";
import { after, beforeEach, describe, test } from "node:test";

import { prisma } from "@/lib/prisma";
import { AiError } from "@/server/ai/errors";
import { acquire, healthState, recordFailure, recordSuccess, resetHealth } from "@/server/ai/gateway/health";
import { backoffDelay, parseRetryAfter, retryDelay } from "@/server/ai/gateway/retry";
import { createFallbackProvider, resetProviderCoolDowns } from "@/server/ai/providers";
import type { AiProvider, ProviderEvent, ProviderName } from "@/server/ai/types";

after(() => prisma.$disconnect());

type Code = ConstructorParameters<typeof AiError>[0];

const done: ProviderEvent = { type: "done", usage: { inputTokens: 10, outputTokens: 5, source: "provider" }, stopReason: "end_turn", model: "m" };

/** A fake provider that runs a script: each call takes the next step ("ok", an error code, "hang" or "cut"). */
function scripted(name: ProviderName, steps: Array<"ok" | "hang" | "cut" | Code>, options: { retryAfterMs?: number } = {}) {
  let calls = 0;
  const provider: AiProvider & { calls: () => number } = {
    name,
    model: `${name}-model`,
    calls: () => calls,
    async *stream(request) {
      const step = steps[Math.min(calls, steps.length - 1)];
      calls += 1;
      if (step === "ok") {
        yield { type: "text", text: `answer from ${name}` };
        yield done;
        return;
      }
      if (step === "hang") {
        await new Promise<void>((resolve) => request.signal.addEventListener("abort", () => resolve(), { once: true }));
        throw new AiError("ai-cancelled");
      }
      if (step === "cut") {
        yield { type: "text", text: "half" };
        throw new AiError("ai-stream-interrupted", "cut");
      }
      throw new AiError(step, `${name} ${step}`, { retryAfterMs: options.retryAfterMs });
    }
  };
  return provider;
}

async function run(provider: AiProvider, signal = new AbortController().signal) {
  let text = "";
  let resets = 0;
  for await (const event of provider.stream({ system: "s", messages: [{ role: "user", content: "q" }], maxOutputTokens: 100, signal })) {
    if (event.type === "text") text += event.text;
    if (event.type === "reset") {
      resets += 1;
      text = "";
    }
  }
  return { text, resets };
}

beforeEach(() => resetHealth());

describe("Retry policy: backoff with jitter, Retry-After, deadline", () => {
  test("backoff grows exponentially, is jittered and capped", () => {
    assert.equal(backoffDelay(0, undefined, () => 1), 500);
    assert.equal(backoffDelay(2, undefined, () => 1), 2000);
    assert.equal(backoffDelay(10, undefined, () => 1), 8000, "capped");
    assert.equal(backoffDelay(3, undefined, () => 0), 0, "full jitter can be zero");
    assert.equal(backoffDelay(0, 3000, () => 0.1), 3000, "never shorter than the provider's Retry-After");
  });

  test("Retry-After in seconds or as an HTTP date", () => {
    assert.equal(parseRetryAfter("2"), 2000);
    const now = Date.parse("2026-12-05T00:00:00Z");
    assert.equal(parseRetryAfter("Sat, 05 Dec 2026 00:00:10 GMT", now), 10_000);
    assert.equal(parseRetryAfter("soon"), undefined);
  });

  test("retries only transient errors, before text, within limits", () => {
    const later = Date.now() + 60_000;
    const base = { streamed: false, deadlineAt: later, probe: false };
    assert.notEqual(retryDelay(new AiError("ai-provider-unavailable"), 0, base), null, "outage: retry");
    assert.notEqual(retryDelay(new AiError("ai-provider-busy", "", { retryAfterMs: 1000 }), 0, base), null, "short rate limit: retry");
    assert.equal(retryDelay(new AiError("ai-provider-busy"), 0, base), null, "quota without a wait: switch, don't wait");
    assert.equal(retryDelay(new AiError("ai-provider-busy", "", { retryAfterMs: 600_000 }), 0, base), null, "long wait: switch");
    assert.equal(retryDelay(new AiError("ai-refused"), 0, base), null, "refusal: never");
    assert.equal(retryDelay(new AiError("ai-provider-auth"), 0, base), null, "bad key: never");
    assert.equal(retryDelay(new AiError("ai-provider-unavailable"), 0, { ...base, streamed: true }), null, "text already sent: never");
    assert.equal(retryDelay(new AiError("ai-provider-unavailable"), 0, { ...base, probe: true }), null, "recovery probe: never");
    assert.equal(retryDelay(new AiError("ai-provider-unavailable"), 2, base), null, "bounded (default 2 retries)");
    assert.equal(retryDelay(new AiError("ai-provider-unavailable"), 0, { ...base, deadlineAt: Date.now() + 500 }), null, "past the deadline: stop");
  });
});

describe("Provider health: threshold, cooldown, one recovery probe", () => {
  test("transient failures open the circuit only at the threshold; quota opens it at once", () => {
    const now = 1_000_000;
    recordFailure("a:m", "ai-provider-unavailable", {}, now);
    recordFailure("a:m", "ai-provider-unavailable", {}, now);
    assert.equal(healthState("a:m", now), "closed");
    recordFailure("a:m", "ai-provider-unavailable", {}, now);
    assert.equal(healthState("a:m", now), "open");
    recordFailure("b:m", "ai-provider-busy", {}, now);
    assert.equal(healthState("b:m", now), "open");
    recordSuccess("a:m");
    assert.equal(healthState("a:m", now), "closed");
  });

  test("after the cooldown exactly one caller probes; a failed probe doubles the cooldown", () => {
    const now = 1_000_000;
    recordFailure("p:m", "ai-provider-busy", {}, now);
    assert.equal(acquire("p:m", now + 1000), "no", "still cooling down");
    const after = now + 5 * 60_000 + 1;
    assert.equal(acquire("p:m", after), "probe");
    assert.equal(acquire("p:m", after), "no", "only one probe at a time");
    recordFailure("p:m", "ai-provider-busy", { probe: true }, after);
    assert.equal(healthState("p:m", after + 9 * 60_000), "open", "10 minutes after a failed probe");
    assert.equal(healthState("p:m", after + 10 * 60_000 + 1), "half-open");
  });

  test("no retry storm: 5 concurrent requests send only ONE probe to a recovering provider", async () => {
    const recovering = scripted("anthropic", ["ok"]);
    const backup = scripted("openai", ["ok"]);
    recordFailure("anthropic:anthropic-model", "ai-provider-busy", {}, Date.now() - 6 * 60_000);
    const results = await Promise.all(Array.from({ length: 5 }, () => run(createFallbackProvider([recovering, backup]))));
    assert.equal(recovering.calls(), 1, "one probe");
    assert.equal(backup.calls(), 4, "the others used the next provider");
    assert.ok(results.every((result) => /answer from/.test(result.text)));
    assert.equal(healthState("anthropic:anthropic-model"), "closed", "probe succeeded → closed");
  });
});

describe("Gateway: retries, fallback, timeouts, trace", () => {
  test("a transient outage is retried on the same provider (no fallback)", async () => {
    const flaky = scripted("anthropic", ["ai-provider-unavailable", "ok"]);
    const backup = scripted("openai", ["ok"]);
    const gateway = createFallbackProvider([flaky, backup], { task: "study-grade", requestId: "req-test-1" });
    const { text } = await run(gateway);
    assert.equal(text, "answer from anthropic");
    assert.equal(backup.calls(), 0);
    assert.equal(gateway.trace?.retries, 1);
    assert.equal(gateway.trace?.fallbacks, 0);
    assert.equal(gateway.trace?.requestId, "req-test-1");
    assert.equal(gateway.trace?.task, "study-grade");
    assert.deepEqual(gateway.trace?.attempts.map((attempt) => attempt.outcome), ["provider-unavailable", "ok"]);
    assert.ok((gateway.trace?.firstTokenMs ?? -1) >= 0);
  });

  test("quota/rate limit switches provider at once and is recorded as a fallback", async () => {
    const out = scripted("anthropic", ["ai-provider-busy"]);
    const backup = scripted("groq", ["ok"]);
    const gateway = createFallbackProvider([out, backup]);
    const { text } = await run(gateway);
    assert.equal(text, "answer from groq");
    assert.equal(out.calls(), 1, "no waiting on a quota error");
    assert.equal(gateway.trace?.fallbacks, 1);
    assert.equal(gateway.name, "groq");
  });

  test("a partial answer is discarded with `reset` before the next provider answers", async () => {
    const gateway = createFallbackProvider([scripted("gemini", ["cut"]), scripted("openai", ["ok"])]);
    const { text, resets } = await run(gateway);
    assert.equal(resets, 1);
    assert.equal(text, "answer from openai");
  });

  test("a provider that never answers times out (ai-timeout) and the next one answers", async () => {
    const saved = process.env.ERA_AI_TIMEOUT_ANTHROPIC_MS;
    process.env.ERA_AI_TIMEOUT_ANTHROPIC_MS = "1000";
    try {
      const silent = scripted("anthropic", ["hang"]);
      const gateway = createFallbackProvider([silent, scripted("openai", ["ok"])]);
      const started = Date.now();
      const { text } = await run(gateway);
      assert.equal(text, "answer from openai");
      assert.ok(Date.now() - started < 15_000, "bounded wait");
      assert.ok(gateway.trace?.attempts.some((attempt) => attempt.outcome === "timeout"));
    } finally {
      if (saved === undefined) delete process.env.ERA_AI_TIMEOUT_ANTHROPIC_MS;
      else process.env.ERA_AI_TIMEOUT_ANTHROPIC_MS = saved;
    }
  });

  test("the user's own cancel is not retried and not counted against the provider", async () => {
    const controller = new AbortController();
    const silent = scripted("anthropic", ["hang"]);
    const pending = run(createFallbackProvider([silent, scripted("openai", ["ok"])]), controller.signal);
    setTimeout(() => controller.abort(), 50);
    await assert.rejects(pending, (error: unknown) => (error as AiError).code === "ai-cancelled");
    assert.equal(healthState("anthropic:anthropic-model"), "closed");
  });

  test("a refusal is final: no retry, no other provider", async () => {
    const refusing = scripted("anthropic", ["ai-refused"]);
    const backup = scripted("openai", ["ok"]);
    await assert.rejects(run(createFallbackProvider([refusing, backup])), (error: unknown) => (error as AiError).code === "ai-refused");
    assert.equal(refusing.calls(), 1);
    assert.equal(backup.calls(), 0);
  });

  test("every provider failing ends with a safe error, not an endless loop", async () => {
    const a = scripted("anthropic", ["ai-provider-unavailable"]);
    const b = scripted("openai", ["ai-provider-unavailable"]);
    await assert.rejects(run(createFallbackProvider([a, b])), (error: unknown) => (error as AiError).code === "ai-provider-unavailable" && !/anthropic|openai/.test((error as AiError).message));
    assert.equal(a.calls(), 3, "first try + 2 retries");
    assert.equal(b.calls(), 3);
  });
});

describe("Task routing and cost", () => {
  test("ERA_AI_ROUTE_<TASK> gives one task its own provider order and model", async () => {
    const { getTaskChain } = await import("@/server/ai/config");
    const names = ["ERA_LLM_PROVIDER", "ERA_MODEL_NAME", "ERA_LLM_FALLBACKS", "ERA_AI_ROUTE_STUDY_GRADE", "GROQ_API_KEY", "ANTHROPIC_API_KEY"] as const;
    const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
    try {
      process.env.ERA_LLM_PROVIDER = "anthropic";
      process.env.ERA_LLM_FALLBACKS = "none";
      process.env.ANTHROPIC_API_KEY = "k";
      process.env.GROQ_API_KEY = "k";
      process.env.ERA_AI_ROUTE_STUDY_GRADE = "groq, anthropic:claude-haiku-5-5, unknown";
      const grade = getTaskChain("study-grade");
      assert.deepEqual(grade.ok && grade.providers, [
        { provider: "groq", model: "openai/gpt-oss-120b" },
        { provider: "anthropic", model: "claude-haiku-5-5" }
      ]);
      const tutor = getTaskChain("student-tutor");
      assert.deepEqual(tutor.ok && tutor.providers.map((entry) => entry.provider), ["anthropic"], "other tasks keep the global chain");
    } finally {
      for (const name of names) {
        if (saved[name] === undefined) delete process.env[name];
        else process.env[name] = saved[name];
      }
    }
  });

  test("cost: Claude has a built-in price; other providers only when their price is configured", async () => {
    const { estimateCostUsd } = await import("@/server/ai/usage");
    const usage = { inputTokens: 1_000_000, outputTokens: 1_000_000, source: "provider" as const };
    assert.equal(estimateCostUsd("claude-opus-5-5", usage, "anthropic")?.toString(), "24");
    assert.equal(estimateCostUsd("openai/gpt-oss-120b", usage, "groq"), null);
    process.env.ERA_AI_PRICE_GROQ_INPUT_PER_MTOK = "0.15";
    process.env.ERA_AI_PRICE_GROQ_OUTPUT_PER_MTOK = "0.75";
    try {
      assert.equal(estimateCostUsd("openai/gpt-oss-120b", usage, "groq")?.toString(), "0.9");
    } finally {
      delete process.env.ERA_AI_PRICE_GROQ_INPUT_PER_MTOK;
      delete process.env.ERA_AI_PRICE_GROQ_OUTPUT_PER_MTOK;
    }
  });
});

describe("Three-level limits and idempotency (database)", async () => {
  const { assertUsageAllowed } = await import("@/server/ai/usage");
  const { claimAiRequest, finishAiRequest, runOnce } = await import("@/server/ai/idempotency");
  const user = await prisma.user.create({ data: { name: "Gateway Test", email: `gateway-${Date.now()}@example.com`, passwordHash: "x", role: "STUDENT", status: "ACTIVE" } });
  after(async () => {
    await prisma.aiRequest.deleteMany({ where: { userId: user.id } });
    await prisma.aiUsageEvent.deleteMany({ where: { userId: user.id } });
    await prisma.user.delete({ where: { id: user.id } });
  });
  const usageRow = (extra: Record<string, unknown> = {}) =>
    prisma.aiUsageEvent.create({
      data: { userId: user.id, agent: "STUDENT_TUTOR", provider: "anthropic", model: "claude-opus-5-5", usageSource: "provider", durationMs: 1, status: "SUCCESS", ...extra }
    });

  test("level 3: the daily cost budget per user blocks further AI calls", async () => {
    process.env.ERA_AI_DAILY_COST_USD_STUDENT = "0.5";
    try {
      await assertUsageAllowed(user.id, "student", "STUDENT_TUTOR");
      await usageRow({ estimatedCostUsd: "0.6", inputTokens: 10, outputTokens: 10 });
      await assert.rejects(assertUsageAllowed(user.id, "student", "STUDENT_TUTOR"), (error: unknown) => (error as AiError).code === "ai-limit-reached" && !/0\.6/.test((error as AiError).message));
    } finally {
      delete process.env.ERA_AI_DAILY_COST_USD_STUDENT;
      await prisma.aiUsageEvent.deleteMany({ where: { userId: user.id } });
    }
  });

  test("a per-task daily limit and a per-provider token budget", async () => {
    process.env.ERA_AI_DAILY_REQUESTS_STUDY_GRADE = "1";
    process.env.ERA_AI_DAILY_TOKENS_ANTHROPIC = "1000";
    try {
      await usageRow({ task: "study-grade", inputTokens: 600, outputTokens: 600 });
      await assert.rejects(assertUsageAllowed(user.id, "student", "STUDENT_TUTOR", "study-grade"), (error: unknown) => (error as AiError).code === "ai-limit-reached");
      const { skipProviders } = await assertUsageAllowed(user.id, "student", "STUDENT_TUTOR", "student-tutor");
      assert.ok(skipProviders.has("anthropic"), "anthropic is over its daily token budget → skipped");
    } finally {
      delete process.env.ERA_AI_DAILY_REQUESTS_STUDY_GRADE;
      delete process.env.ERA_AI_DAILY_TOKENS_ANTHROPIC;
      await prisma.aiUsageEvent.deleteMany({ where: { userId: user.id } });
    }
  });

  test("idempotency: a finished request is replayed, a running one is refused, a failed one may run again", async () => {
    const key = `chat:${user.id}:test-request-0001`;
    assert.equal((await claimAiRequest(key, { userId: user.id, task: "student-tutor" }, "replay")).kind, "run");
    await assert.rejects(claimAiRequest(key, { userId: user.id, task: "student-tutor" }, "replay"), (error: unknown) => (error as AiError).code === "ai-duplicate-request");
    await finishAiRequest(key, "DONE", { conversationId: null, messages: [] });
    const again = await claimAiRequest(key, { userId: user.id, task: "student-tutor" }, "replay");
    assert.equal(again.kind, "replay");

    const failedKey = `chat:${user.id}:test-request-0002`;
    await claimAiRequest(failedKey, { userId: user.id, task: "student-tutor" }, "replay");
    await finishAiRequest(failedKey, "FAILED");
    assert.equal((await claimAiRequest(failedKey, { userId: user.id, task: "student-tutor" }, "replay")).kind, "run");
  });

  test("runOnce: concurrent duplicates run the work once; a job (rerun) can run again after it finished", async () => {
    let runs = 0;
    const work = async () => {
      runs += 1;
      await new Promise((resolve) => setTimeout(resolve, 100));
      return { grade: 80 };
    };
    const key = `study-answer:${user.id}:test-request-0003`;
    const results = await Promise.allSettled([1, 2, 3].map(() => runOnce(key, { userId: user.id, task: "study-grade" }, "replay", work)));
    assert.equal(runs, 1);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    assert.deepEqual(await runOnce(key, { userId: user.id, task: "study-grade" }, "replay", work), { grade: 80 }, "replayed, not re-run");
    assert.equal(runs, 1);

    const job = `study-generate:test-lesson-${user.id}`;
    await runOnce(job, { userId: user.id, task: "study-guide" }, "rerun", work);
    await runOnce(job, { userId: user.id, task: "study-guide" }, "rerun", work);
    assert.equal(runs, 3, "a finished job may be generated again later");
  });
});

void resetProviderCoolDowns;
