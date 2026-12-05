import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { invalid } from "@/lib/validation";
import { AiError } from "@/server/ai/errors";
import type { AiTask } from "@/server/ai/types";

/*
 * Idempotency and job locks for AI work (Phase 2). Keys are built on the server and scoped to the user (or the
 * lesson, for generation jobs), so one user's key can never touch another user's request.
 *
 *  - replay: a request that already finished returns its saved result instead of calling the model again
 *    (a browser or network retry of the same question).
 *  - rerun:  a job that already finished may run again later (regenerate), but never twice at the same time.
 *
 * A RUNNING claim older than the lease (a crashed request) can be taken over.
 */

const REQUEST_ID = /^[A-Za-z0-9_-]{8,100}$/;
const DEFAULT_LEASE_MS = 10 * 60_000;

/** Optional client request id (one per question, reused when the browser retries). */
export function optionalRequestId(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !REQUEST_ID.test(value)) throw invalid("invalid-request-id", "requestId is not valid.");
  return value;
}

export type Claim = { kind: "run"; key: string } | { kind: "replay"; key: string; result: Prisma.JsonValue };

function isUniqueViolation(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

export async function claimAiRequest(
  key: string,
  owner: { userId: string; task: AiTask },
  mode: "replay" | "rerun",
  leaseMs = DEFAULT_LEASE_MS
): Promise<Claim> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await prisma.aiRequest.create({ data: { key, userId: owner.userId, task: owner.task, status: "RUNNING" } });
      return { kind: "run", key };
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
    const existing = await prisma.aiRequest.findUnique({ where: { key } });
    if (!existing) continue; // removed in between: try to create again
    if (existing.status === "DONE" && mode === "replay" && existing.userId === owner.userId) {
      return { kind: "replay", key, result: existing.result ?? null };
    }
    if (existing.status === "RUNNING" && existing.updatedAt.getTime() > Date.now() - leaseMs) {
      throw new AiError("ai-duplicate-request", `${owner.task} already running`);
    }
    // Finished (rerun), failed, or a stale RUNNING claim: take it over atomically (only one caller wins).
    const taken = await prisma.aiRequest.updateMany({
      where: { key, status: existing.status, updatedAt: existing.updatedAt },
      data: { status: "RUNNING", result: Prisma.DbNull, userId: owner.userId, task: owner.task }
    });
    if (taken.count === 1) return { kind: "run", key };
    throw new AiError("ai-duplicate-request", `${owner.task} claimed by another request`);
  }
  throw new AiError("ai-duplicate-request", "could not claim request");
}

/** Marks the claim finished. `result` is what a replay returns (the saved turn), never the prompt. */
export async function finishAiRequest(key: string, status: "DONE" | "FAILED", result?: Prisma.InputJsonValue) {
  try {
    await prisma.aiRequest.update({ where: { key }, data: { status, ...(result === undefined ? {} : { result }) } });
  } catch (error) {
    // The answer itself is already saved; a missing claim only means no replay later.
    console.error(`[ai-idempotency] could not finish ${status}: ${error instanceof Error ? error.name : "unknown"}`);
  }
}

export const aiRequestKey = {
  chat: (userId: string, requestId: string) => `chat:${userId}:${requestId}`,
  studyAnswer: (userId: string, requestId: string) => `study-answer:${userId}:${requestId}`,
  studyAsk: (userId: string, requestId: string) => `study-ask:${userId}:${requestId}`,
  /** One generation job per lesson at a time, whoever starts it. */
  studyGenerate: (lessonId: string) => `study-generate:${lessonId}`
};

/**
 * Runs `work` at most once per key. mode "replay": a finished key returns its stored result; "rerun": a finished
 * key runs again (never concurrently). The result must be small JSON (it is stored for replay).
 */
export async function runOnce<T>(key: string, owner: { userId: string; task: AiTask }, mode: "replay" | "rerun", work: () => Promise<T>): Promise<T> {
  const claim = await claimAiRequest(key, owner, mode);
  if (claim.kind === "replay") return claim.result as T;
  try {
    const result = await work();
    await finishAiRequest(key, "DONE", mode === "replay" ? (result as unknown as Prisma.InputJsonValue) : undefined);
    return result;
  } catch (error) {
    await finishAiRequest(key, "FAILED");
    throw error;
  }
}
