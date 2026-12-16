-- SET-2 (wave 3): rota and dom care settings start to work. Each starts at what the system did before:
--   domFutureVisitsDays: the Care app showed every visit, so 0 (no limit) instead of the never-used 14.
--   domEmailTomorrowsSchedule: no email was sent, so off.
--   domShowAllEmployeesAcrossZones: carer lists showed the person's own branches, so off.
-- New switches start off and the carer list keeps its order; saved speeds and zone alert lists are kept.

ALTER TABLE "identity"."OrganisationGeneralSettings"
  ADD COLUMN "carerPickerOrder" VARCHAR(20) NOT NULL DEFAULT 'NAME',
  ADD COLUMN "domLateVisitZoneAlertsEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "travelUseOwnEstimate" BOOLEAN NOT NULL DEFAULT false,
  ALTER COLUMN "domFutureVisitsDays" SET DEFAULT 0,
  ALTER COLUMN "domShowAllEmployeesAcrossZones" SET DEFAULT false;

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
  s."id"::text,
  'Set to how the system already worked on release: these settings had never been used',
  jsonb_strip_nulls(jsonb_build_object(
    'domFutureVisitsDays', CASE WHEN s."domFutureVisitsDays" <> 0 THEN s."domFutureVisitsDays" END,
    'domEmailTomorrowsSchedule', CASE WHEN s."domEmailTomorrowsSchedule" THEN true END,
    'domShowAllEmployeesAcrossZones', CASE WHEN s."domShowAllEmployeesAcrossZones" THEN true END
  )),
  jsonb_strip_nulls(jsonb_build_object(
    'domFutureVisitsDays', CASE WHEN s."domFutureVisitsDays" <> 0 THEN 0 END,
    'domEmailTomorrowsSchedule', CASE WHEN s."domEmailTomorrowsSchedule" THEN false END,
    'domShowAllEmployeesAcrossZones', CASE WHEN s."domShowAllEmployeesAcrossZones" THEN false END
  )),
  jsonb_build_object(
    'actor', 'system',
    'reason', 'Set to how the system already worked on release: these settings had never been used',
    'migration', '20270417054000_set2_rota_settings'
  ),
  'SUCCESS'::"audit"."AuditStatus",
  (now() AT TIME ZONE 'UTC')
FROM "identity"."OrganisationGeneralSettings" s
WHERE s."domFutureVisitsDays" <> 0 OR s."domEmailTomorrowsSchedule" OR s."domShowAllEmployeesAcrossZones";

UPDATE "identity"."OrganisationGeneralSettings"
SET "domFutureVisitsDays" = 0,
    "domEmailTomorrowsSchedule" = false,
    "domShowAllEmployeesAcrossZones" = false
WHERE "domFutureVisitsDays" <> 0 OR "domEmailTomorrowsSchedule" OR "domShowAllEmployeesAcrossZones";
