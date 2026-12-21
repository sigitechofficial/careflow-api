-- SET-2 (wave 4): workforce settings start to work.
-- Their saved values were never used, so nobody chose what they would do. Every organisation starts with today's
-- behaviour, whatever was saved, and each change is written to the audit log:
--   * no email when an employee becomes active (was saved as Yes by default);
--   * new employees are not held back until their compliance is complete;
--   * a new employee starts as Active;
--   * an office user may hold more than one role.
-- mandateComplianceForNewEmployeesFrom: set by the API when the rule is switched on; only employees added from then
-- on are held to it.

ALTER TABLE "identity"."OrganisationGeneralSettings"
  ALTER COLUMN "sendEmailWhenEmployeeActive" SET DEFAULT false,
  ADD COLUMN "mandateComplianceForNewEmployeesFrom" TIMESTAMP(3);

INSERT INTO "audit"."AuditLog" (
  "id", "userId", "module", "action", "eventType", "recordType", "recordId",
  "description", "oldValues", "newValues", "metadata", "status", "createdAt"
)
SELECT
  gen_random_uuid(),
  NULL,
  'SETTINGS',
  'access_settings_changed',
  'SYSTEM'::"audit"."AuditEventType",
  'OrganisationGeneralSettings',
  s."id"::text,
  'Set to how CareFlow already worked on release: these settings had never been used',
  (CASE WHEN s."sendEmailWhenEmployeeActive" THEN '{"sendEmailWhenEmployeeActive": true}'::jsonb ELSE '{}'::jsonb END)
    || (CASE WHEN s."mandateComplianceForNewEmployees" THEN '{"mandateComplianceForNewEmployees": true}'::jsonb ELSE '{}'::jsonb END)
    || (CASE WHEN s."defaultCarerStatus"::text = 'INACTIVE' THEN '{"defaultCarerStatus": "INACTIVE"}'::jsonb ELSE '{}'::jsonb END)
    || (CASE WHEN NOT s."allowMultipleRoles" THEN '{"allowMultipleRoles": false}'::jsonb ELSE '{}'::jsonb END),
  (CASE WHEN s."sendEmailWhenEmployeeActive" THEN '{"sendEmailWhenEmployeeActive": false}'::jsonb ELSE '{}'::jsonb END)
    || (CASE WHEN s."mandateComplianceForNewEmployees" THEN '{"mandateComplianceForNewEmployees": false}'::jsonb ELSE '{}'::jsonb END)
    || (CASE WHEN s."defaultCarerStatus"::text = 'INACTIVE' THEN '{"defaultCarerStatus": "ACTIVE"}'::jsonb ELSE '{}'::jsonb END)
    || (CASE WHEN NOT s."allowMultipleRoles" THEN '{"allowMultipleRoles": true}'::jsonb ELSE '{}'::jsonb END),
  jsonb_build_object(
    'actor', 'system',
    'reason', 'Set to how CareFlow already worked on release: these settings had never been used',
    'migration', '20270417030000_set2_workforce'
  ),
  'SUCCESS'::"audit"."AuditStatus",
  (now() AT TIME ZONE 'UTC')
FROM "identity"."OrganisationGeneralSettings" s
WHERE s."sendEmailWhenEmployeeActive"
   OR s."mandateComplianceForNewEmployees"
   OR s."defaultCarerStatus"::text = 'INACTIVE'
   OR NOT s."allowMultipleRoles";

UPDATE "identity"."OrganisationGeneralSettings"
SET "sendEmailWhenEmployeeActive" = false,
    "mandateComplianceForNewEmployees" = false,
    "defaultCarerStatus" = 'ACTIVE',
    "allowMultipleRoles" = true
WHERE "sendEmailWhenEmployeeActive"
   OR "mandateComplianceForNewEmployees"
   OR "defaultCarerStatus"::text = 'INACTIVE'
   OR NOT "allowMultipleRoles";
