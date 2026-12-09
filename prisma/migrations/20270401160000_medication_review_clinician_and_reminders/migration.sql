-- Medication reviews (JRY-146): the clinician who did the review, what changed, and reminders.
ALTER TYPE "service_users"."ReviewReminderSubject" ADD VALUE IF NOT EXISTS 'MEDICATION_REVIEW';

ALTER TABLE "service_users"."MedicationReview"
  ADD COLUMN "reviewerRole" VARCHAR(32),
  ADD COLUMN "reviewerName" VARCHAR(200),
  ADD COLUMN "changesMade" TEXT,
  ADD COLUMN "medicationIds" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[];

ALTER TABLE "service_users"."MedicationReview"
  ADD CONSTRAINT "MedicationReview_reviewerRole_chk"
  CHECK ("reviewerRole" IS NULL OR "reviewerRole" IN ('GP', 'PHARMACIST', 'NURSE_PRESCRIBER', 'OTHER_PRESCRIBER'));
