-- SET-2 (wave 1): three carer restrictions defaulted to Yes but were never enforced. They are about to be
-- enforced, so every organisation starts with them switched off; switching one on is a deliberate, audited
-- choice in General settings. Touches exactly these three columns.
--   restrictLoginToShiftTimes, preventCarerWebLogin, restrictCarerToAllocatedServiceUsers

ALTER TABLE "identity"."OrganisationGeneralSettings"
  ALTER COLUMN "restrictLoginToShiftTimes" SET DEFAULT false,
  ALTER COLUMN "preventCarerWebLogin" SET DEFAULT false,
  ALTER COLUMN "restrictCarerToAllocatedServiceUsers" SET DEFAULT false;

-- One audit entry per settings row that had any of them on (system actor: no user), listing only what changed.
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
  'Switched off on release: these settings had never been enforced',
  jsonb_strip_nulls(jsonb_build_object(
    'restrictLoginToShiftTimes', CASE WHEN s."restrictLoginToShiftTimes" THEN true END,
    'preventCarerWebLogin', CASE WHEN s."preventCarerWebLogin" THEN true END,
    'restrictCarerToAllocatedServiceUsers', CASE WHEN s."restrictCarerToAllocatedServiceUsers" THEN true END
  )),
  jsonb_strip_nulls(jsonb_build_object(
    'restrictLoginToShiftTimes', CASE WHEN s."restrictLoginToShiftTimes" THEN false END,
    'preventCarerWebLogin', CASE WHEN s."preventCarerWebLogin" THEN false END,
    'restrictCarerToAllocatedServiceUsers', CASE WHEN s."restrictCarerToAllocatedServiceUsers" THEN false END
  )),
  jsonb_build_object(
    'actor', 'system',
    'reason', 'Switched off on release: these settings had never been enforced',
    'migration', '20270415090000_set2_carer_restrictions_off'
  ),
  'SUCCESS'::"audit"."AuditStatus",
  -- Stored as UTC like every Prisma DateTime (the database's own time zone may not be UTC).
  (now() AT TIME ZONE 'UTC')
FROM "identity"."OrganisationGeneralSettings" s
WHERE s."restrictLoginToShiftTimes" OR s."preventCarerWebLogin" OR s."restrictCarerToAllocatedServiceUsers";

UPDATE "identity"."OrganisationGeneralSettings"
SET "restrictLoginToShiftTimes" = false,
    "preventCarerWebLogin" = false,
    "restrictCarerToAllocatedServiceUsers" = false
WHERE "restrictLoginToShiftTimes" OR "preventCarerWebLogin" OR "restrictCarerToAllocatedServiceUsers";
