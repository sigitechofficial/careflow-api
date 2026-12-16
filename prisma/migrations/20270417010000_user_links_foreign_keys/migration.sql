-- The schema has always declared these three links to the user who recorded a row, but no migration created them.
-- NOT VALID: existing rows are not read or changed, so the locks last only for the catalogue update, and an old
-- row that points at a missing user cannot stop the release. New and changed links are checked.

ALTER TABLE "service_users"."InitialAssessmentSubmission"
  ADD CONSTRAINT "InitialAssessmentSubmission_createdById_fkey"
  FOREIGN KEY ("createdById") REFERENCES "identity"."User"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;

ALTER TABLE "service_users"."InitialAssessmentSubmission"
  ADD CONSTRAINT "InitialAssessmentSubmission_updatedById_fkey"
  FOREIGN KEY ("updatedById") REFERENCES "identity"."User"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;

ALTER TABLE "service_users"."MedicationAdministrationEvent"
  ADD CONSTRAINT "MedicationAdministrationEvent_createdById_fkey"
  FOREIGN KEY ("createdById") REFERENCES "identity"."User"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
