-- SET-2 (wave 5): care record settings start to work. Several were saved as "Yes" by default and never used, so
-- each starts at what the system did before: no new care-start check, anyone with the permission can change
-- medicines, every care plan can be created, every About Me section shows.
-- The chosen pre-assessment components and forms are kept; they apply once "Care assessment required" is on.

CREATE TABLE "service_users"."ServiceUserCareStartAnswer" (
  "id" UUID NOT NULL,
  "serviceUserId" UUID NOT NULL,
  "topic" VARCHAR(20) NOT NULL,
  "answer" BOOLEAN NOT NULL,
  "details" VARCHAR(2000),
  "recordedById" UUID NOT NULL,
  "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ServiceUserCareStartAnswer_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ServiceUserCareStartAnswer_serviceUserId_topic_recordedAt_idx"
  ON "service_users"."ServiceUserCareStartAnswer" ("serviceUserId", "topic", "recordedAt");
ALTER TABLE "service_users"."ServiceUserCareStartAnswer"
  ADD CONSTRAINT "ServiceUserCareStartAnswer_serviceUserId_fkey"
  FOREIGN KEY ("serviceUserId") REFERENCES "service_users"."ServiceUser" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "identity"."OrganisationGeneralSettings"
  ALTER COLUMN "optionalMedicationListRequired" SET DEFAULT false,
  ALTER COLUMN "optionalCarePlanReadRequired" SET DEFAULT false,
  ALTER COLUMN "optionalRemoveCreateNewCarePlan" SET DEFAULT false,
  ALTER COLUMN "preAssessmentCareRequired" SET DEFAULT false;

CREATE TEMP TABLE "_set2_wave5" AS
SELECT s."id",
  jsonb_strip_nulls(jsonb_build_object(
    'optionalMedicationListRequired', CASE WHEN s."optionalMedicationListRequired" THEN true END,
    'optionalMhaDetentionRequired', CASE WHEN s."optionalMhaDetentionRequired" THEN true END,
    'optionalRestraintRecordingRequired', CASE WHEN s."optionalRestraintRecordingRequired" THEN true END,
    'optionalCarePlanReadRequired', CASE WHEN s."optionalCarePlanReadRequired" THEN true END,
    'optionalRemoveCreateNewCarePlan', CASE WHEN s."optionalRemoveCreateNewCarePlan" THEN true END,
    'preAssessmentCareRequired', CASE WHEN s."preAssessmentCareRequired" THEN true END,
    'optionalMedicationAmendRoles', CASE WHEN s."optionalMedicationAmendRoles" <> '[]'::jsonb THEN s."optionalMedicationAmendRoles" END,
    'optionalAboutMeFields', CASE WHEN s."optionalAboutMeFields" <> '[]'::jsonb THEN s."optionalAboutMeFields" END
  )) AS "was"
FROM "identity"."OrganisationGeneralSettings" s;

INSERT INTO "audit"."AuditLog" (
  "id", "userId", "module", "action", "eventType", "recordType", "recordId",
  "description", "oldValues", "newValues", "metadata", "status", "createdAt"
)
SELECT
  gen_random_uuid(),
  NULL,
  'SETTINGS',
  'general_settings_changed',
  'SYSTEM'::"audit"."AuditEventType",
  'OrganisationGeneralSettings',
  w."id"::text,
  'Set to how the system already worked on release: these settings had never been used',
  w."was",
  (SELECT jsonb_object_agg(k, CASE WHEN k IN ('optionalMedicationAmendRoles', 'optionalAboutMeFields') THEN '[]'::jsonb ELSE 'false'::jsonb END)
   FROM jsonb_object_keys(w."was") k),
  jsonb_build_object(
    'actor', 'system',
    'reason', 'Set to how the system already worked on release: these settings had never been used',
    'migration', '20270417055000_set2_care_record_settings'
  ),
  'SUCCESS'::"audit"."AuditStatus",
  (now() AT TIME ZONE 'UTC')
FROM "_set2_wave5" w
WHERE w."was" <> '{}'::jsonb;

UPDATE "identity"."OrganisationGeneralSettings" s
SET "optionalMedicationListRequired" = false,
    "optionalMhaDetentionRequired" = false,
    "optionalRestraintRecordingRequired" = false,
    "optionalCarePlanReadRequired" = false,
    "optionalRemoveCreateNewCarePlan" = false,
    "preAssessmentCareRequired" = false,
    "optionalMedicationAmendRoles" = '[]'::jsonb,
    "optionalAboutMeFields" = '[]'::jsonb
FROM "_set2_wave5" w
WHERE w."id" = s."id" AND w."was" <> '{}'::jsonb;

DROP TABLE "_set2_wave5";
