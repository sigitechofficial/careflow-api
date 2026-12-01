-- Mock CQC inspection: keep each statement's focus and questions as they were when the inspection started,
-- so a later edit to the ready-made inspection does not change an inspection already under way or done.
-- Inspections started before this keep null and are read from their saved answers (see the service).

-- AlterTable
ALTER TABLE "quality"."CqcMockInspectionStatement" ADD COLUMN     "questions" JSONB;
