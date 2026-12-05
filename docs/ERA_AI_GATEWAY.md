# ERA AI Gateway (Phase 2)

**Audience:** engineers working on ERA's AI features.

Every AI call in ERA goes through one gateway:

```
feature (tutor, assistants, study room) → getProvider(task) → task route → provider adapters → stream
```

Features never import a provider SDK. Code: `src/server/ai/providers/index.ts` and `src/server/ai/gateway/`.

## Tasks

| Task | Used by | Deadline |
|---|---|---|
| `student-tutor` | Lesson tutor (`/api/era/chat`) | 150 s |
| `teacher-assistant` | Teacher assistant (`/api/ai/chat`) | 170 s |
| `admin-assistant` | Admin assistant (`/api/ai/chat`) | 170 s |
| `study-guide` | Study guide generation | 280 s |
| `study-ask` | Study room "Ask" | 90 s |
| `study-grade` | Grading written answers | 90 s |

## What happens on a failure

| Failure | Same provider again? | Next provider? |
|---|---|---|
| Outage, 5xx, cut stream, empty answer | Yes, up to 2 retries, backoff 0.5 s → 8 s with full jitter | Yes, after the retries |
| Rate limit with a short Retry-After (≤ 20 s) | Yes, after the Retry-After | Yes, after the retries |
| Quota or long rate limit | No | Yes, at once |
| Timeout (no first event, or silent too long) | No | Yes |
| Bad key / not configured | No | Yes |
| Refusal, cancellation, usage limit | No | No |

Rules:
- Retries happen only before any text reached the user.
- After text was sent, a failure sends `reset`. The client drops the partial answer and the next provider answers from the start. Nothing partial is saved.
- One overall deadline per request; no retry starts past it.

## Provider health (per server instance)

- A provider's circuit opens (cooldown) after 3 transient failures in a row (`ERA_AI_FAILURE_THRESHOLD`).
- One quota or auth failure opens it at once.
- Cooldowns: quota 5 min, auth/config 30 min, others 2 min. A longer Retry-After wins.
- After the cooldown exactly one request probes the provider; concurrent requests use the next provider.
- A failed probe doubles the cooldown (max 60 min). A successful one closes the circuit.
- If every provider is cooling down, the first one gets a single last-resort attempt.

## Limits (three levels)

| Level | Setting | Default |
|---|---|---|
| Per minute | `ERA_AI_REQUESTS_PER_MINUTE` | 8 per user |
| Per day | `ERA_AI_DAILY_REQUESTS_STUDENT` / `_TEACHER` / `_ADMIN` | 100 / 200 / 200 |
| Per day, per task | `ERA_AI_DAILY_REQUESTS_<TASK>` (e.g. `_STUDY_GRADE`) | off |
| Tokens | `ERA_AI_DAILY_TOKENS_PER_USER` | 500,000 |
| Cost per user | `ERA_AI_DAILY_COST_USD_STUDENT` / `_TEACHER` / `_ADMIN` | $2 / $5 / $10 (0 = off) |
| Cost, whole platform | `ERA_AI_DAILY_COST_USD_TOTAL` | off |
| Tokens per provider | `ERA_AI_DAILY_TOKENS_<PROVIDER>` | off (over it, the provider is skipped) |

Cost counts only calls with a known price: Claude models are built in; other providers need `ERA_AI_PRICE_<PROVIDER>_INPUT_PER_MTOK` and `_OUTPUT_PER_MTOK`.

## Routing and timeouts

| Setting | Example | Effect |
|---|---|---|
| `ERA_AI_ROUTE_<TASK>` | `ERA_AI_ROUTE_STUDY_GRADE="groq, anthropic:claude-haiku-5-5"` | Own provider order and models for one task |
| `ERA_AI_TIMEOUT_<PROVIDER>_MS` | `ERA_AI_TIMEOUT_ANTHROPIC_MS=90000` | Wait for the provider's first event |
| `ERA_AI_IDLE_TIMEOUT_MS` | `60000` | Longest silence between events |
| `ERA_AI_DEADLINE_<TASK>_MS` | `ERA_AI_DEADLINE_STUDENT_TUTOR_MS=120000` | Whole request |
| `ERA_AI_MAX_RETRIES` | `2` | Retries on the same provider |

## Idempotency (`ai_requests` table)

| Request | Key | Repeat while running | Repeat after it finished |
|---|---|---|---|
| Tutor / assistant question with `requestId` | user + requestId | 409 `ai-duplicate-request` | Saved answer replayed, no model call |
| Study answer with `requestId` | user + requestId | 409 | First grade replayed, no second attempt |
| Study guide generation | lesson | 409 | Runs again (regenerate) |

- The browser reuses a question's `requestId` when the same question is sent again after a failure (`src/lib/ai/request-id.ts`).
- A failed request can run again. A running claim older than 10 minutes can be taken over.

## Observability

Each AI call's usage row (`ai_usage_events`) records:
- provider, model, task, request id;
- latency, time to first token;
- input/output tokens, estimated cost;
- retry count, fallback count;
- provider path (e.g. `anthropic:provider-busy>openai:ok`);
- final status and error code.

The server log gets one `[ai-gateway]` JSON line per request with the same facts. Prompts, answers and keys are never logged.

## Migration

`prisma/migrations/15_ai_gateway`: new columns on `ai_usage_events`, the `ai_requests` table (RLS enabled). Additions only; the rollback SQL is in the file header.
