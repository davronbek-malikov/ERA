import { Prisma, type AiAgent, type AiUsageStatus } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { assertRateLimit, getUserRateLimitKeyParts } from "@/lib/rate-limit";
import { retryOnDatabaseFailure } from "@/lib/server-data";
import { aiLimits, getModelPrice } from "@/server/ai/config";
import { AiError } from "@/server/ai/errors";
import { AGENT_TASK, type AgentKind, type AiTask, type GatewayTrace, type ProviderName, type ProviderUsage } from "@/server/ai/types";

/*
 * Usage and cost tracking (docs/ERA_AI_USAGE_TRACKING.md). Every record is created by the server from the
 * provider's own response; nothing a client sends is used. Cost is computed only from provider-reported
 * tokens and a known price, otherwise it is stored as null.
 */

function startOfUtcDay() {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/**
 * Server-side limits, checked before any provider call (three levels):
 *  1. per minute: N requests per user (in-memory, per instance);
 *  2. per day: requests per user and agent, optional requests per user and task (database);
 *  3. budget: provider-reported tokens per user, estimated USD per user and for the whole platform (database).
 * Throws RateLimitError (1) or AiError("ai-limit-reached") (2, 3). Also returns the providers that are over their
 * own daily token budget, so the gateway skips them.
 */
export async function assertUsageAllowed(userId: string, agent: AgentKind, agentEnum: AiAgent, task: AiTask = AGENT_TASK[agent]): Promise<{ skipProviders: Set<ProviderName> }> {
  await assertRateLimit({
    scope: `ai-${agent}`,
    maxAttempts: aiLimits.perMinute(),
    windowMs: 60_000,
    cooldownMs: 60_000,
    keyParts: getUserRateLimitKeyParts(userId)
  });

  const since = startOfUtcDay();
  const taskLimit = aiLimits.taskDailyRequests(task);
  const userCostLimit = aiLimits.dailyCostUsd(agent);
  const platformCostLimit = aiLimits.platformDailyCostUsd();
  const providerBudgets = (["anthropic", "openai", "gemini", "groq", "ollama"] as const)
    .map((provider) => ({ provider, limit: aiLimits.providerDailyTokens(provider) }))
    .filter((entry): entry is { provider: ProviderName; limit: number } => entry.limit !== null);

  const [requests, totals, taskRequests, platformCost, providerTotals] = await retryOnDatabaseFailure(() =>
    Promise.all([
      prisma.aiUsageEvent.count({ where: { userId, agent: agentEnum, createdAt: { gte: since }, status: { not: "BLOCKED" } } }),
      prisma.aiUsageEvent.aggregate({ where: { userId, createdAt: { gte: since } }, _sum: { inputTokens: true, outputTokens: true, estimatedCostUsd: true } }),
      taskLimit === null ? Promise.resolve(0) : prisma.aiUsageEvent.count({ where: { userId, task, createdAt: { gte: since }, status: { not: "BLOCKED" } } }),
      platformCostLimit > 0 ? prisma.aiUsageEvent.aggregate({ where: { createdAt: { gte: since } }, _sum: { estimatedCostUsd: true } }) : Promise.resolve(null),
      providerBudgets.length
        ? prisma.aiUsageEvent.groupBy({
            by: ["provider"],
            where: { createdAt: { gte: since }, provider: { in: providerBudgets.map((entry) => entry.provider) } },
            _sum: { inputTokens: true, outputTokens: true }
          })
        : Promise.resolve([])
    ])
  );
  const usedTokens = (totals._sum.inputTokens ?? 0) + (totals._sum.outputTokens ?? 0);
  const usedCost = Number(totals._sum.estimatedCostUsd ?? 0);
  const platformUsed = Number(platformCost?._sum.estimatedCostUsd ?? 0);

  let reason: string | null = null;
  if (requests >= aiLimits.dailyRequests(agent)) reason = `daily requests: ${requests}`;
  else if (usedTokens >= aiLimits.dailyTokens()) reason = `daily tokens: ${usedTokens}`;
  else if (taskLimit !== null && taskRequests >= taskLimit) reason = `daily ${task} requests: ${taskRequests}`;
  else if (userCostLimit > 0 && usedCost >= userCostLimit) reason = `daily cost: ${usedCost.toFixed(4)} of ${userCostLimit} USD`;
  else if (platformCostLimit > 0 && platformUsed >= platformCostLimit) reason = `platform daily cost: ${platformUsed.toFixed(4)} of ${platformCostLimit} USD`;
  if (reason) throw new AiError("ai-limit-reached", reason);

  const skipProviders = new Set<ProviderName>();
  for (const row of providerTotals) {
    const budget = providerBudgets.find((entry) => entry.provider === row.provider);
    if (budget && (row._sum.inputTokens ?? 0) + (row._sum.outputTokens ?? 0) >= budget.limit) skipProviders.add(budget.provider);
  }
  return { skipProviders };
}

export function estimateCostUsd(model: string, usage: ProviderUsage, provider?: string): Prisma.Decimal | null {
  if (usage.source !== "provider" || usage.inputTokens === null || usage.outputTokens === null) return null;
  const price = getModelPrice(model, provider);
  if (!price) return null;
  const cost = (usage.inputTokens * price.input + usage.outputTokens * price.output) / 1_000_000;
  return new Prisma.Decimal(cost.toFixed(6));
}

export async function recordUsage(event: {
  userId: string;
  agent: AiAgent;
  provider: string;
  model: string;
  conversationId: string | null;
  usage: ProviderUsage | null;
  durationMs: number;
  status: AiUsageStatus;
  errorCode?: string;
  /** The gateway's trace for this request (task, request id, retries, fallbacks, first-token time). */
  trace?: GatewayTrace;
  task?: AiTask;
}) {
  const trace = event.trace;
  try {
    await prisma.aiUsageEvent.create({
      data: {
        userId: event.userId,
        agent: event.agent,
        provider: event.provider,
        model: event.model,
        conversationId: event.conversationId,
        inputTokens: event.usage?.inputTokens ?? null,
        outputTokens: event.usage?.outputTokens ?? null,
        usageSource: event.usage?.source ?? "unavailable",
        estimatedCostUsd: event.usage ? estimateCostUsd(event.model, event.usage, event.provider) : null,
        durationMs: Math.max(0, Math.round(event.durationMs)),
        status: event.status,
        errorCode: event.errorCode ?? null,
        task: trace?.task ?? event.task ?? null,
        requestId: trace?.requestId ?? null,
        retryCount: trace?.retries ?? 0,
        fallbackCount: trace?.fallbacks ?? 0,
        providerPath: trace?.attempts.length ? trace.attempts.map((attempt) => `${attempt.provider}:${attempt.outcome}`).join(">").slice(0, 500) : null,
        firstTokenMs: trace?.firstTokenMs ?? null
      }
    });
  } catch (error) {
    // Usage logging must never break an answer the user already received.
    console.error(`[ai-usage] could not record usage: ${error instanceof Error ? error.name : "unknown"}`);
  }
}
