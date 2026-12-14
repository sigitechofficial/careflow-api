-- X24 / RC1 (D1): "care not delivered" becomes a real visit and job status, and the carer's
-- clock-out declaration (RC11) is stored in typed columns instead of only in job metadata.
-- New enum values can't be used in the transaction that adds them, so the backfill is the
-- next migration.

ALTER TYPE "scheduling"."ScheduledVisitStatus" ADD VALUE IF NOT EXISTS 'NOT_DELIVERED';
ALTER TYPE "scheduling"."ScheduledJobStatus" ADD VALUE IF NOT EXISTS 'NOT_DELIVERED';

CREATE TYPE "scheduling"."VisitDeliveryOutcome" AS ENUM ('FULLY_DELIVERED', 'PARTIALLY_MET', 'NOT_MET');

ALTER TABLE "scheduling"."ScheduledVisit"
  ADD COLUMN "deliveryOutcome" "scheduling"."VisitDeliveryOutcome",
  ADD COLUMN "deliveryOutcomeNotes" TEXT,
  ADD COLUMN "leavingSafeChecks" JSONB,
  ADD COLUMN "notDeliveredReasonCode" VARCHAR(64),
  ADD COLUMN "notDeliveredNotes" TEXT,
  ADD COLUMN "notDeliveredAt" TIMESTAMP(3),
  ADD COLUMN "notDeliveredByEmployeeId" UUID;

CREATE INDEX "ScheduledVisit_deliveryOutcome_idx" ON "scheduling"."ScheduledVisit"("deliveryOutcome");
