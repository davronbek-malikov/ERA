-- Phase 3: teacher learning materials (one library = the Knowledge Base).
-- Adds metadata, GitHub sources, versions, reviewable/edited text and many-to-many lesson links.
-- Additions only, plus storage_path becoming nullable (GitHub sources have no stored file). Existing rows keep working.
-- Rollback (run in one transaction; GitHub rows must be removed first because storage_path becomes NOT NULL again):
--   DELETE FROM "knowledge_documents" WHERE "storage_path" IS NULL;
--   DROP TABLE "knowledge_document_lessons";
--   ALTER TABLE "knowledge_documents" ALTER COLUMN "storage_path" SET NOT NULL,
--     DROP COLUMN "description", DROP COLUMN "topic", DROP COLUMN "source_type", DROP COLUMN "github_url",
--     DROP COLUMN "github_ref", DROP COLUMN "github_commit", DROP COLUMN "version", DROP COLUMN "extracted_text",
--     DROP COLUMN "text_edited_at", DROP COLUMN "text_edited_by_id";
--   DROP TYPE "KnowledgeSourceType";

CREATE TYPE "KnowledgeSourceType" AS ENUM ('FILE', 'GITHUB');

ALTER TABLE "knowledge_documents"
  ADD COLUMN "description" TEXT,
  ADD COLUMN "topic" TEXT,
  ADD COLUMN "source_type" "KnowledgeSourceType" NOT NULL DEFAULT 'FILE',
  ADD COLUMN "github_url" TEXT,
  ADD COLUMN "github_ref" TEXT,
  ADD COLUMN "github_commit" TEXT,
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "extracted_text" TEXT,
  ADD COLUMN "text_edited_at" TIMESTAMP(3),
  ADD COLUMN "text_edited_by_id" TEXT,
  ALTER COLUMN "storage_path" DROP NOT NULL;

CREATE TABLE "knowledge_document_lessons" (
    "document_id" TEXT NOT NULL,
    "lesson_id" TEXT NOT NULL,
    "linked_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "knowledge_document_lessons_pkey" PRIMARY KEY ("document_id", "lesson_id")
);

CREATE INDEX "knowledge_document_lessons_lesson_id_idx" ON "knowledge_document_lessons"("lesson_id");

ALTER TABLE "knowledge_document_lessons" ADD CONSTRAINT "knowledge_document_lessons_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "knowledge_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "knowledge_document_lessons" ADD CONSTRAINT "knowledge_document_lessons_lesson_id_fkey" FOREIGN KEY ("lesson_id") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Same rule as every table (3_row_level_security): no access through the Supabase Data API.
ALTER TABLE "knowledge_document_lessons" ENABLE ROW LEVEL SECURITY;
