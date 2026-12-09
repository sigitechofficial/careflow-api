-- eMAR dose timing (JRY-79): check-in rule, dose window policy, and the timing recorded on each dose.
ALTER TABLE "identity"."OrganisationGeneralSettings"
  ADD COLUMN "marRequireCheckIn" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "marDoseWindowMode" VARCHAR(16) NOT NULL DEFAULT 'REASON',
  ADD COLUMN "marDoseWindowMinutes" INTEGER NOT NULL DEFAULT 60;

ALTER TABLE "identity"."OrganisationGeneralSettings"
  ADD CONSTRAINT "OrganisationGeneralSettings_marDoseWindowMode_chk"
  CHECK ("marDoseWindowMode" IN ('OFF', 'REASON', 'BLOCK'));

ALTER TABLE "identity"."OrganisationGeneralSettings"
  ADD CONSTRAINT "OrganisationGeneralSettings_marDoseWindowMinutes_chk"
  CHECK ("marDoseWindowMinutes" BETWEEN 5 AND 720);

ALTER TABLE "service_users"."MedicationAdministrationEvent"
  ADD COLUMN "minutesFromDue" INTEGER,
  ADD COLUMN "timingExceptionReason" VARCHAR(500);
