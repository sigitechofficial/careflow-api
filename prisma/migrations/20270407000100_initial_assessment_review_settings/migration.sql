-- A3: initial assessment review rules (Settings > General > Pre-assessment).
ALTER TABLE "identity"."OrganisationGeneralSettings"
  ADD COLUMN "preAssessmentReviewerMustDiffer" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "preAssessmentAllowNoConsentSignOff" BOOLEAN NOT NULL DEFAULT false;
