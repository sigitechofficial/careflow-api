-- Dose times that no visit covers (JRY-144): a setting and the resolution recorded on the medicine.
ALTER TABLE "identity"."OrganisationGeneralSettings"
  ADD COLUMN "marUncoveredDoseMode" VARCHAR(16) NOT NULL DEFAULT 'BLOCK';

ALTER TABLE "identity"."OrganisationGeneralSettings"
  ADD CONSTRAINT "OrganisationGeneralSettings_marUncoveredDoseMode_chk"
  CHECK ("marUncoveredDoseMode" IN ('BLOCK', 'WARN'));

ALTER TABLE "service_users"."ServiceUserMedication"
  ADD COLUMN "doseCoverageResolution" VARCHAR(24),
  ADD COLUMN "doseCoverageNote" VARCHAR(500);

ALTER TABLE "service_users"."ServiceUserMedication"
  ADD CONSTRAINT "ServiceUserMedication_doseCoverageResolution_chk"
  CHECK (
    "doseCoverageResolution" IS NULL
    OR ("doseCoverageResolution" IN ('FAMILY_OR_SELF', 'VISIT_TO_BE_ADDED') AND char_length(coalesce("doseCoverageNote", '')) >= 10)
  );
