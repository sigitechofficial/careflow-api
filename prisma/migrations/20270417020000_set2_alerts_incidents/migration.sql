-- SET-2 (wave 2): alerts and incidents.
-- 1. "Alert when actions are overdue" was saved as Yes by default but never sent anything. It is about to work,
--    so every organisation starts with it off; switching it on is a deliberate, audited choice.
-- 2. The two carer incident limits (how long a report can be changed, how long a closed one stays in the app)
--    get their own switch, off by default: the saved numbers were defaults nobody chose.

ALTER TABLE "identity"."OrganisationGeneralSettings"
  ALTER COLUMN "alertActionsOverdueEnabled" SET DEFAULT false,
  ADD COLUMN "incidentEditLimitEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "incidentDisplayLimitEnabled" BOOLEAN NOT NULL DEFAULT false;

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
  'Switched off on release: this alert had never been sent',
  jsonb_build_object('alertActionsOverdueEnabled', true),
  jsonb_build_object('alertActionsOverdueEnabled', false),
  jsonb_build_object(
    'actor', 'system',
    'reason', 'Switched off on release: this alert had never been sent',
    'migration', '20270417020000_set2_alerts_incidents'
  ),
  'SUCCESS'::"audit"."AuditStatus",
  (now() AT TIME ZONE 'UTC')
FROM "identity"."OrganisationGeneralSettings" s
WHERE s."alertActionsOverdueEnabled";

UPDATE "identity"."OrganisationGeneralSettings"
SET "alertActionsOverdueEnabled" = false
WHERE "alertActionsOverdueEnabled";
