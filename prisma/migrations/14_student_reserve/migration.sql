-- "Zahira" (reserve): a student who stopped for a while. The enrollment stays ACTIVE; these columns mark it.
ALTER TABLE "Enrollment" ADD COLUMN     "reserved_at" TIMESTAMP(3),
ADD COLUMN     "reserve_note" TEXT,
ADD COLUMN     "reserved_by_id" TEXT;

-- CreateIndex
CREATE INDEX "Enrollment_reserved_at_idx" ON "Enrollment"("reserved_at");
