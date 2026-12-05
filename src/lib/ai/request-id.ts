/*
 * Client request ids for AI calls (Phase 2 idempotency). A question gets one id; if the same question is sent
 * again after a failure (lost connection, timeout, "Try again"), the SAME id is reused, so the server replays an
 * answer it already finished instead of running the model twice. A finished request frees its id.
 */
const pending = new Map<string, string>();
const MAX_PENDING = 20;

function newId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

/** The id for this exact request (URL + body); reused until `settleRequestId` is called. */
export function requestIdFor(url: string, body: unknown): { key: string; id: string } {
  const key = `${url}|${JSON.stringify(body)}`;
  let id = pending.get(key);
  if (!id) {
    id = newId();
    if (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value as string);
    pending.set(key, id);
  }
  return { key, id };
}

/** Call when the request finished (answered) or was cancelled by the user. */
export function settleRequestId(key: string) {
  pending.delete(key);
}
