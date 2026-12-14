-- RP-09: a booked assessment visit is not an assessment. The visit's outcome is recorded on the
-- booking (attended / did not happen); "assessed" comes only from the initial assessment's status.
CREATE TYPE "service_users"."AssessmentVisitOutcome" AS ENUM ('ATTENDED', 'NO_SHOW');

ALTER TABLE "service_users"."Enquiry"
  ADD COLUMN "assessmentOutcome" "service_users"."AssessmentVisitOutcome",
  ADD COLUMN "assessmentOutcomeAt" TIMESTAMP(3),
  ADD COLUMN "assessmentOutcomeById" UUID,
  ADD COLUMN "assessmentOutcomeNote" TEXT;
