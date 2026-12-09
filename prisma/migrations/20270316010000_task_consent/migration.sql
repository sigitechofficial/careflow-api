-- TK8 (D22): task-level consent for consent-flagged tasks.
CREATE TYPE "scheduling"."VisitTaskConsent" AS ENUM ('GIVEN', 'DECLINED', 'NOT_ASKED');

ALTER TABLE "scheduling"."ScheduledVisitTaskCompletion"
  ADD COLUMN "consent" "scheduling"."VisitTaskConsent";
