-- MD4 / MD5 (run 18), built on the append-only MAR (JRY-78 / JRY-79):
--   givenBeforeClockIn: the dose time is before the carer clocked in (MED_DOSE_TIME_RULE allows it, with a note).
--   timingNeedsReview: the dose is outside its window, before clock-in, or a carer's correction, and
--   MED_TIMING_REVIEW (default "review") puts it in the medicines review queue.
ALTER TABLE "service_users"."MedicationAdministrationEvent"
  ADD COLUMN "givenBeforeClockIn" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "timingNeedsReview" BOOLEAN NOT NULL DEFAULT false;

-- Current records already outside their window (a reason was given) or written as a correction
-- go to the review queue, as the default setting would have put them there.
UPDATE "service_users"."MedicationAdministrationEvent"
SET "timingNeedsReview" = true
WHERE "supersededAt" IS NULL
  AND "deletedAt" IS NULL
  AND "managerReviewedAt" IS NULL
  AND ("timingExceptionReason" IS NOT NULL OR "correctionReason" IS NOT NULL);
