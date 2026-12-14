-- Stopping a medicine is a clinical action (JRY-145): every status change keeps its reason,
-- who authorised it, the source and when it took effect. Append-only.
ALTER TABLE "identity"."OrganisationGeneralSettings"
  ADD COLUMN "marStatusChangeDetailsRequired" BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE "service_users"."MedicationStatusChange" (
  "id" UUID NOT NULL,
  "serviceUserMedicationId" UUID NOT NULL,
  "serviceUserId" UUID NOT NULL,
  "fromStatus" "service_users"."MedicationRecordStatus" NOT NULL,
  "toStatus" "service_users"."MedicationRecordStatus" NOT NULL,
  "reasonCode" VARCHAR(32),
  "reasonNotes" VARCHAR(1000),
  "authorisedByRole" VARCHAR(32),
  "authorisedByName" VARCHAR(200),
  "sourceReference" VARCHAR(300),
  "effectiveAt" TIMESTAMP(3) NOT NULL,
  "recordedByUserId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MedicationStatusChange_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "MedicationStatusChange_reasonCode_chk" CHECK (
    "reasonCode" IS NULL OR "reasonCode" IN (
      'COURSE_COMPLETED', 'PRESCRIBER_STOPPED', 'ADVERSE_REACTION', 'HOSPITAL_CHANGE',
      'MEDICATION_REVIEW', 'REPLACED', 'PERSON_DECLINED', 'ENTERED_IN_ERROR', 'OTHER'
    )
  ),
  CONSTRAINT "MedicationStatusChange_authorisedByRole_chk" CHECK (
    "authorisedByRole" IS NULL OR "authorisedByRole" IN ('GP', 'PHARMACIST', 'HOSPITAL', 'NURSE_PRESCRIBER', 'OTHER_PRESCRIBER')
  )
);

CREATE INDEX "MedicationStatusChange_serviceUserMedicationId_createdAt_idx"
  ON "service_users"."MedicationStatusChange"("serviceUserMedicationId", "createdAt");
CREATE INDEX "MedicationStatusChange_serviceUserId_idx"
  ON "service_users"."MedicationStatusChange"("serviceUserId");

ALTER TABLE "service_users"."MedicationStatusChange"
  ADD CONSTRAINT "MedicationStatusChange_serviceUserMedicationId_fkey"
  FOREIGN KEY ("serviceUserMedicationId") REFERENCES "service_users"."ServiceUserMedication"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- History is never edited or removed.
CREATE OR REPLACE FUNCTION "service_users"."medication_status_change_append_only"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'MedicationStatusChange is append-only (JRY-145)';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "medication_status_change_append_only"
  BEFORE UPDATE OR DELETE ON "service_users"."MedicationStatusChange"
  FOR EACH ROW EXECUTE FUNCTION "service_users"."medication_status_change_append_only"();

-- On the start date, doses before the first dose time are not due (JRY-145).
ALTER TABLE "service_users"."ServiceUserMedication"
  ADD COLUMN "firstDoseTime" VARCHAR(5);
ALTER TABLE "service_users"."ServiceUserMedication"
  ADD CONSTRAINT "ServiceUserMedication_firstDoseTime_chk"
  CHECK ("firstDoseTime" IS NULL OR "firstDoseTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
