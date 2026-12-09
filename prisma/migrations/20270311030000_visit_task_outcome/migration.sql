-- TK4: a task's outcome was only text ("Outcome: PARTIAL" in notes, a PARTIAL / DECLINED
-- sentinel in recordedValue) with isCompleted = true, so anything counting isCompleted
-- counted partial or declined care as delivered. The outcome is now a typed column.
-- isCompleted keeps meaning "addressed" (any outcome recorded).

CREATE TYPE "scheduling"."VisitTaskOutcome" AS ENUM ('COMPLETED', 'PARTIAL', 'DECLINED');

ALTER TABLE "scheduling"."ScheduledVisitTaskCompletion"
  ADD COLUMN "outcome" "scheduling"."VisitTaskOutcome",
  ADD COLUMN "outcomeReasonCode" VARCHAR(64);

-- Backfill from the text markers, using the same precedence as inferVisitTaskOutcome.
UPDATE "scheduling"."ScheduledVisitTaskCompletion"
SET "outcome" = CASE
  WHEN COALESCE("notes", '') ~* 'Outcome:\s*DECLINED\M' OR UPPER(TRIM(COALESCE("recordedValue", ''))) = 'DECLINED'
    THEN 'DECLINED'::"scheduling"."VisitTaskOutcome"
  WHEN COALESCE("notes", '') ~* 'Outcome:\s*PARTIAL\M' OR UPPER(TRIM(COALESCE("recordedValue", ''))) = 'PARTIAL'
    THEN 'PARTIAL'::"scheduling"."VisitTaskOutcome"
  WHEN "isCompleted" THEN 'COMPLETED'::"scheduling"."VisitTaskOutcome"
  ELSE NULL
END;

UPDATE "scheduling"."ScheduledVisitTaskCompletion"
SET "outcomeReasonCode" = LEFT(TRIM(SUBSTRING("notes" FROM 'Reason:\s*([^·]+)')), 64)
WHERE "notes" ~* 'Reason:\s*' AND "outcome" IN ('PARTIAL', 'DECLINED');

CREATE INDEX "ScheduledVisitTaskCompletion_outcome_idx" ON "scheduling"."ScheduledVisitTaskCompletion"("outcome");
