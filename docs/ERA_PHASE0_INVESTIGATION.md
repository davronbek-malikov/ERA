# ERA Academy — Phase 0 Investigation Report

**Audience:** the ERA owner and the engineer who will implement Phases 1–9.
**Date:** 2026-12-05 · **Branch:** `phase-1-foundation` (commit `3f5cb8a`) · **Scope:** read-only investigation. No source files, database records or migrations were changed for this report.

---

## 1. Summary for the decision

ERA already contains much more of the planned portal than the plan assumes. Roughly:

| Plan phase | State today | Recommended work |
|---|---|---|
| 1. UI foundation | Design system exists (Inter, blue primary ≈ #1F4CAD, tokens, 17 UI components, workspace shell, mobile bottom bar). Student nav is thin (2 items). | **Improve**, don't rebuild: adjust tokens, add the missing student nav pages |
| 2. AI gateway | One shared engine with 4 providers + Ollama, automatic fallback, cooldown, 429 retry, streaming (SSE), usage + cost records, 3 guardrail levels except money | **Harden**: cost budget, failure counter, jittered backoff, request IDs, per-task routing table |
| 3. Learning materials | Two upload systems: Knowledge Base (pgvector, PDF/DOCX/TXT/MD, hashes, status, permissions) and Study-room materials | **Merge into one** library; add IPYNB, code files, GitHub refs |
| 4. Reading experience | Two lesson views: Classroom (video + notes + tutor) and Study room (full AI-written chapter, sections, checkpoints) | **Unify** into one reader; add TOC, code highlighting, Mermaid, reading position |
| 5. Summary / highlights / RAG | Summary tab, highlights + notes (private, anchored), Ask with BM25; separate pgvector RAG | **Mostly done**; add "My Highlights" page, re-anchoring, use one retriever |
| 6. Assessment engine | Study-room "Test yourself" 5/5/5 + checkpoints, AI-graded open answers with 1 follow-up; JS-only code practice in a browser worker | **Extend**: pass thresholds and level gating, rubric, attempts/idempotency, teacher override; coding needs a safe runner decision |
| 7. Assignments & feedback | Teacher-side homework checks (status per lesson, GitHub link, weekly rule, Telegram reminders). Students cannot submit in the app | **Extend** the existing HomeworkReview, don't add a second system |
| 8. Analytics | Teacher dashboards (payments, pace, behind/exam-ready). Student progress is basic | **Build** student progress + topic weakness from stored attempts |
| 9. Integration | ~310 automated security/integration tests in 8 suites | Extend the same suites |

**Biggest risks:** (1) duplicate systems already exist (two lesson views, two material uploads, two retrieval engines, two quiz models) — the plan's phases would add a third unless we merge; (2) per-lesson teacher locking does **not** exist on the server today; (3) safe Python code execution is not possible inside Vercel functions; (4) the production database and project are behind staging (migrations 11–14 only on staging).

---

## 2. Stack and structure

| Item | Today |
|---|---|
| Framework | Next.js 15 (App Router), React 19, TypeScript strict |
| Styling | Tailwind 3 + CSS variables (`src/app/globals.css`), `class-variance-authority`, Radix (dialog, dropdown, tabs, toast, tooltip) |
| Database | PostgreSQL on Supabase, Prisma 6, **pgvector enabled** (`extensions = [vector]`) |
| Storage | Supabase Storage, signed direct uploads, public and private buckets (`src/lib/storage.ts`) |
| Auth | Own: bcrypt + HMAC-signed `era_session` cookie (`src/lib/auth.ts`, `src/server/authz.ts`). No Supabase Auth |
| AI | `src/server/ai/*` engine; Anthropic SDK + OpenAI-compatible HTTP (OpenAI, Gemini, Groq), Ollama for local |
| Messaging | Telegram bot + teachers' own Telegram accounts (GramJS), email via nodemailer |
| Hosting | Vercel **Pro**; live site `https://eraai.app` = project `era-academy-staging` (aliases). Project `era-academy` (production) is stale |
| Tests | `npm run test:security` → 8 suites, ~310 tests (Node test runner, real production build, isolated local DB, fake AI/storage services) |

```
src/
  app/            (public) marketing + sign-up/sign-in · learn/ student · teacher/ · admin/(admin-only|studio) · api/
  components/     ui/ (17 primitives) · layout/ (app shell, workspace shell) · management/ · study/ · classroom/ · knowledge/ …
  server/         authz · management/ · ai/ · knowledge/ · study/ · telegram/ · registration …
  lib/            auth, storage, rate-limit, i18n (uz/en), ui-text, validation …
prisma/           schema.prisma + migrations 0–14
tests/security/   8 suites + fixtures + fake services
docs/             ~30 design/security/feature documents
```

## 3. Architecture diagram

```mermaid
flowchart LR
  subgraph Browser
    S[Student: /learn]
    T[Teacher: /teacher]
    A[Admin: /admin]
  end
  subgraph Vercel["Next.js on Vercel (eraai.app)"]
    MW[middleware: session cookie]
    PG[Server components / pages]
    API[/api/* route handlers/]
    AZ[authz + management actor<br/>scope + permissions]
    AI[AI engine<br/>fallback · cooldown · limits · SSE]
    KB[Knowledge base<br/>extract · chunk · embed · retrieve]
    ST[Study room service<br/>guide · ask · grade · annotations]
    TG[Telegram bot + accounts]
  end
  DB[(Supabase Postgres<br/>+ pgvector)]
  FS[(Supabase Storage)]
  LLM[(Anthropic · OpenAI · Gemini · Groq)]
  EMB[(Embedding provider<br/>voyage-3.5 default)]
  CRON[External scheduler] -->|Bearer CRON_SECRET| API
  S & T & A --> MW --> PG & API
  PG & API --> AZ --> DB
  API --> AI --> LLM
  API --> KB --> EMB
  KB --> DB
  API --> ST --> AI
  API --> FS
  Browser -.signed upload.-> FS
  API --> TG
```

## 4. Database (relevant entities)

```mermaid
erDiagram
  User ||--o{ Enrollment : "studies"
  User ||--o| Instructor : "teacher profile"
  Instructor ||--o{ Course : teaches
  Instructor ||--o| InstructorPermission : "granted by admin"
  Course ||--o{ Lesson : contains
  Course ||--o{ CourseModule : groups
  Lesson ||--o| LessonContent : "notes / objectives (text)"
  Lesson ||--o{ LessonQuizQuestion : "legacy quiz"
  Lesson ||--o{ PracticeExercise : "JS practice"
  Lesson ||--o| LessonStudyGuide : "study room (uz/en JSON)"
  Lesson ||--o{ LessonStudyMaterial : "study sources"
  Lesson ||--o{ StudyAttempt : answers
  Lesson ||--o{ StudyAnnotation : "highlights/notes"
  Enrollment ||--o{ PaymentTransaction : "append-only"
  Enrollment ||--o{ HomeworkReview : "per lesson"
  Enrollment ||--o{ EnrollmentAccessLog : audit
  Course ||--o{ ExamSchedule : exams
  ExamSchedule ||--o{ ExamParticipant : ""
  KnowledgeDocument ||--o{ KnowledgeChunk : "pgvector"
  User ||--o{ AiUsageEvent : "tokens/cost"
  User ||--o{ AiConversation : chats
  Instructor ||--o{ TelegramMessage : "scheduled"
```

**"Month" is not an entity.** Each month is its own `Course` (e.g. "LLM 3-oy", "Model Building 1-oy") and each student-month is an `Enrollment` with start/end dates, price, payment arrangement, access status, exam result and now `reservedAt` (Zahira). "Next course" moves a student to the next month. Recommendation: **keep this** (rule 3: no duplicate month system).

## 5. Existing workflows

**Student**
1. Self-registers (`/sign-up`) → status `PENDING`, no session (Prompt 01). *Approval UI does not exist; an admin can set the user to Active in Admin → Users.* Most students are created by the teacher ("Add student") with a temporary password.
2. Signs in → `/learn` (dashboard: courses, progress, "homework" placeholder) → `/learn/courses/[course]`.
3. Lesson page (Classroom): video (YouTube/Vimeo/uploaded file), notes, materials, AI tutor (knows the video time), JS practice lab.
4. Study room (`…/study`, when the teacher published a guide): full chapter in sections with checkpoints · Xulosa (summary) · Savol (Ask) · Test (5/5/5) · Izohlar (highlights & notes) · selection toolbar · uz/en.
5. Sees own payments/status read-only (`my-enrollments`).
6. Homework: done outside ERA (GitHub link); the teacher records the status.

**Teacher**
1. My students (dashboard: filters, payment status, homework pace, behind / exam-ready, Zahira) → profile (courses, payments, homework per lesson, exam result, notes, Telegram).
2. Courses & lessons (title, taught summary, homework text); Study room (upload → generate → review → publish).
3. Payments (record / approve / reverse / move between months — permission-based), exams schedule, homework weekly rule.
4. Chatbot (management tools with confirmation), Telegram messages (scheduled, retries, personal invite links), Knowledge base uploads.

## 6. AI architecture (already in place)

| Capability | Status | Where |
|---|---|---|
| Provider adapters (Anthropic, OpenAI, Gemini, Groq, Ollama) | ✅ | `src/server/ai/providers/*` |
| Server-side model config, fallback order, per-provider model | ✅ | `config.ts` (`ERA_LLM_PROVIDER`, `ERA_LLM_FALLBACKS`, `ERA_MODEL_*`) |
| Automatic fallback + cooldown (5/30/2 min by error) | ✅ (one failure triggers; no counter, no probe) | `providers/index.ts` |
| Retry on 429 with retry-after (Groq/OpenAI path) | ✅ partial (no jitter, not all providers) | `providers/openai.ts` |
| Streaming (SSE) with Stop / disconnect abort; `reset` event when switching after partial text | ✅ | `sse.ts`, `engine.ts` |
| Structured JSON output | ✅ (study generation/grading) | `ProviderRequest.json` |
| Usage + latency + cost records | ✅ (cost only for Claude prices) | `usage.ts`, `AiUsageEvent` |
| Guardrails: per-minute (memory), per-day requests, per-day tokens | ✅ | `assertUsageAllowed` |
| Guardrail: money budget | ❌ | — |
| Timeouts | ⚠️ study calls 240 s; chat relies on platform limit | `study/ai.ts` |
| Idempotency | ✅ payments + AI pending actions; ❌ study attempts/generation | `management/payments.ts`, `ai/actions.ts` |
| Request IDs / task types in logs | ⚠️ agent type only | — |

## 7. File storage and RAG

- **Storage:** signed direct uploads to Supabase (video up to 500 MB, private lesson videos, materials, knowledge documents). Uploads never pass through Vercel.
- **Knowledge Base (Prompt 09):** PDF/DOCX/TXT/MD → extract (`unpdf`, `mammoth`) → heading-aware chunks → embeddings (`voyage-3.5`, 1024 dims, configurable) → pgvector → permission-filtered retrieval (scope: platform / course / lesson; teacher and student visibility), content hash duplicate check, status + error codes, retries.
- **Study room retrieval:** its own uploaded materials + guide, BM25 keyword search, answer cache. Not connected to the Knowledge Base.
- **Missing:** IPYNB, source-code files, GitHub references, versioning/reprocessing of changed sources, one shared retriever.

## 8. Reusable components

Workspace shell (sidebar + mobile bottom bar), PageHeader, DataTable (mobile cards), FormDialog, ConfirmDialog, Field/Input/Select/Textarea, Badge/StatusBadges, Tabs, Sheet (drawer), Toast, EmptyState, StatStrip, TutorMarkdown (markdown + inline math), SelectionToolbar/HighlightPopover, LessonPlayer (YouTube/Vimeo/file with time), PracticeLab (Web Worker runner), Study-room panels (Summary/Ask/Test/Notes), management forms (payments, enrollments, reserve).

## 9. Problems in the current interface

1. **Two lesson experiences** (Classroom and Study room) — students must find the "O'quv xonasi" button; content is split.
2. **Student navigation** has only Home and My courses; no Progress, Highlights or Submissions pages.
3. **Homework** card on `/learn` is a placeholder ("will appear once ERA supports it").
4. **Legacy public lesson UI** (`/courses/...`, `lesson-sidebar`, `curriculum-list`) shows "Locked" based on completion of the previous lesson — client-side only, not enforced; can confuse.
5. Teacher sidebar mixes old pages (`/teacher/overview`, `/teacher/students` "Progress", `/teacher/assignments`, `/teacher/courses`, `/teacher/lessons`) with the newer "My students" area; some are reachable only by URL.
6. Admin has both "Studio" lesson editing and teacher lesson editing.
7. Phone bottom bar has no room for Zahira / Payments / Schedule.

## 10. Duplicate or confusing functionality

| Area | Duplicates | Recommendation |
|---|---|---|
| Lesson text | `LessonContent` (markdown) vs `LessonStudyGuide` (sections JSON uz/en) | Make the study guide the structured, versioned lesson format; keep LessonContent as legacy input |
| Questions | `LessonQuizQuestion` (legacy) vs study-room `StudyQuestion` vs `PracticeExercise` | One assessment model built on StudyAttempt |
| Sources | `CourseMaterial`, `KnowledgeDocument`, `LessonStudyMaterial` | One "Learning materials" library (KnowledgeDocument as the base) linked to lessons |
| Retrieval | pgvector KB vs BM25 study search | Hybrid retriever (vector + keyword) in one module |
| Dashboards | `/learn` and `/(public)/my-learning` | Keep `/learn` |

## 11. Feature classification

| Feature | Class |
|---|---|
| Custom auth, sessions, CSRF/origin checks, rate limits | **Should not be changed** |
| Payments (append-only, approve/reverse/move, idempotency) | **Should not be changed** |
| Monthly enrollment model, access status, Pay Later, overdue rule, Zahira | **Should not be changed** (reuse) |
| Management actor + teacher permissions + audit log | Already implemented and reusable |
| Student registration (PENDING) | Already implemented and reusable |
| Teacher approval of pending students | **Missing** (admin can activate manually) |
| Per-lesson teacher locking/unlocking | **Missing** (only course/month-level access + lesson publish status) |
| Design system / workspace shell | Already implemented; **needs improvement** (student nav, tokens alignment) |
| AI engine + 4-provider fallback + limits | Already implemented; **needs improvement** (cost budget, failure counter, jitter, request IDs) |
| Knowledge base (pgvector) | Already implemented and reusable |
| Study room (guide, summary, ask, test, highlights) | Already implemented and reusable |
| Assessment pass thresholds / level gating / rubric / teacher override | **Partially implemented** |
| Coding assessment | **Partially implemented** (JS in browser worker; no Python, no server sandbox) |
| Homework / assignments | **Partially implemented** (teacher-side status only; no student submission, no assignment creation per student) |
| Teacher feedback on submissions | **Missing** (only status + note on HomeworkReview) |
| Student progress / weakness analytics | **Missing** (basic progress %) |
| My Highlights page across lessons | **Missing** (per-lesson Notes tab exists) |
| IPYNB / code / GitHub sources | **Missing** |
| Telegram messaging, reminders, invite links | Already implemented and reusable |
| Background jobs | **Partially** (one cron endpoint; no queue — generation runs in request, up to 300 s) |

## 12. Technical risks

1. **Production drift.** Migrations 11–14 are applied only on the staging database that serves eraai.app; the `era-academy` production project/database is months behind. Decide which one is "production" before Phase 1.
2. **Per-lesson locking is not enforced on the server.** Any phase that relies on "locked lessons" needs a server rule first (rule 6/17).
3. **Code execution.** Running Python/ML code safely needs an external sandbox (e.g. a separate container service or a hosted code-execution API). It must not run inside Vercel functions. Browser-side Pyodide is possible for small exercises but slow and not tamper-proof for grading.
4. **Long AI jobs without a queue.** Generation is synchronous (≤300 s). Large materials or many students at once need a job table + background runner.
5. **In-memory rate limits and cooldowns** are per server instance on Vercel; daily limits are exact (database).
6. **Public GitHub repository.** Docs must not contain student data, keys or account identifiers (one Vercel account slug is in `docs/ERA_PROMPT_09_STAGING_GUIDE.md`).
7. **Supabase storage/egress** on the free plan is small for video; Telegram/YouTube links are the cheap path (matches the plan's Telegram choice).
8. **Two languages.** Every new UI string must exist in Uzbek and English (`ui-text.ts`, `i18n.ts`).

## 13. Recommended implementation architecture

- **Keep** auth, payments, enrollments-as-months, management actor, audit log, Telegram, test harness.
- **One lesson reader** = Study room evolved: left = course/month/lesson list with server-enforced status; centre = structured guide (sections, code, tables, math, Mermaid) + video link (Telegram/YouTube); right = Summary · Highlights · Exam · Progress (collapsible / bottom sheet on phones).
- **One materials library** on `KnowledgeDocument` (+ new types IPYNB/code/GitHub, version + hash), linked to lessons; study room and RAG read from it.
- **One retriever**: pgvector + BM25 hybrid with teacher/course/lesson filters and source attribution.
- **One assessment model** on `StudyAttempt` (+ attempt sessions, idempotency keys, rubric JSON, teacher override, pass thresholds per level).
- **Homework = HomeworkReview extended** with student submissions (text/links/files) and teacher feedback; reminders through the existing Telegram module.
- **AI gateway = current engine hardened** (budget guardrail, failure counter + recovery probe, jittered retries, request IDs, per-task routing table).
- **Lesson locking**: new server rule per enrollment × lesson (teacher opens lessons), enforced in `requireLessonAccess` and every lesson API.

## 14. Questions for the owner before Phase 1

1. Is `eraai.app` (staging project + staging DB) now the real production? If yes, we should rename/treat it as production and retire the old project.
2. Per-lesson locking: should the teacher open lessons one by one per student, per course-month, or should lessons open by date?
3. Coding assessments: are JavaScript-in-browser exercises acceptable at first, or is Python required (needs a paid sandbox service)?
4. Should the Classroom (video + tutor) and Study room become one page now (Phase 4), or stay separate until later?

## 15. Owner decisions (2026-12-05)

1. **Production = `eraai.app`** (Vercel project `era-academy-staging` + its Supabase database). The old `era-academy` project is legacy.
2. **Lesson locking: per course-month and per student.** The teacher opens lessons for a whole course-month (e.g. "Machine Learning Foundations", "Model Building 1-oy") and can override for one student. Enforced on the server.
3. **Coding assessments: Python.** Needs an isolated execution sandbox outside the web server (decision on the service in Phase 6).
4. **Video: out of scope for now.** The existing lesson player stays as it is; no video work in Phases 1–9 until the owner asks.
