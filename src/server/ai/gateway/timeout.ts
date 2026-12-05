import { AiError } from "@/server/ai/errors";
import type { AiProvider, ProviderEvent, ProviderRequest } from "@/server/ai/types";

/*
 * Per-provider timeouts. A provider must send its first event within `firstEventMs` and then never stay silent
 * longer than `idleMs`; the whole request also stops at `deadlineAt`. A timeout becomes `ai-timeout` (the gateway
 * may switch providers); the user's own cancel stays `ai-cancelled`.
 */
export async function* streamWithTimeouts(
  provider: AiProvider,
  request: ProviderRequest,
  limits: { firstEventMs: number; idleMs: number; deadlineAt: number },
  onFirstEvent?: () => void
): AsyncGenerator<ProviderEvent> {
  const controller = new AbortController();
  let timedOut: string | null = null;
  const forward = () => controller.abort();
  if (request.signal.aborted) controller.abort();
  request.signal.addEventListener("abort", forward, { once: true });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (ms: number, reason: string) => {
    clearTimeout(timer);
    const wait = Math.max(0, Math.min(ms, limits.deadlineAt - Date.now()));
    timer = setTimeout(() => {
      timedOut = wait < ms ? "deadline" : reason;
      controller.abort();
    }, wait);
  };

  arm(limits.firstEventMs, "first-event");
  let first = true;
  try {
    for await (const event of provider.stream({ ...request, signal: controller.signal })) {
      if (first) {
        first = false;
        onFirstEvent?.();
      }
      arm(limits.idleMs, "idle");
      yield event;
    }
  } catch (error) {
    if (timedOut && !request.signal.aborted) throw new AiError("ai-timeout", `${provider.name} ${timedOut} timeout`);
    throw error;
  } finally {
    clearTimeout(timer);
    request.signal.removeEventListener("abort", forward);
  }
  if (timedOut && !request.signal.aborted) throw new AiError("ai-timeout", `${provider.name} ${timedOut} timeout`);
}
