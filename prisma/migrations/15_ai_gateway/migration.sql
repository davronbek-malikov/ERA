-- Phase 2: AI gateway trace columns and AI request idempotency / job locks.
-- Rollback: DROP TABLE "ai_requests"; DROP TYPE "AiRequestStatus"; DROP INDEX "ai_usage_events_created_at_idx";
--           ALTER TABLE "ai_usage_events" DROP COLUMN "task", DROP COLUMN "request_id", DROP COLUMN "retry_count",
--           DROP COLUMN "fallback_count", DROP COLUMN "provider_path", DROP COLUMN "first_token_ms";
-- Only additions: existing rows and code keep working (new columns are nullable or have defaults).

ALTER TABLE "ai_usage_events"
  ADD COLUMN "task" TEXT,
  ADD COLUMN "request_id" TEXT,
  ADD COLUMN "retry_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "fallback_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "provider_path" TEXT,
  ADD COLUMN "first_token_ms" INTEGER;

CREATE INDEX "ai_usage_events_created_at_idx" ON "ai_usage_events"("created_at");

CREATE TYPE "AiRequestStatus" AS ENUM ('RUNNING', 'DONE', 'FAILED');

CREATE TABLE "ai_requests" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "task" TEXT NOT NULL,
    "status" "AiRequestStatus" NOT NULL DEFAULT 'RUNNING',
    "result" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ai_requests_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ai_requests_key_key" ON "ai_requests"("key");
CREATE INDEX "ai_requests_user_id_created_at_idx" ON "ai_requests"("user_id", "created_at");

ALTER TABLE "ai_requests" ADD CONSTRAINT "ai_requests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Same rule as every table (3_row_level_security): no access through the Supabase Data API.
ALTER TABLE "ai_requests" ENABLE ROW LEVEL SECURITY;
