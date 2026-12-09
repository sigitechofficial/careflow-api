-- RP-93 / RP-94 / RP-95: the rest of the visit delivery corrections keep their evidence.
--
-- RP-93 Task reset: resetting one task used to delete its completion and visit log rows and soft-delete
--   the visit's MAR and observations. It is now a VisitDeliveryReset with scope TASK: the task's rows are
--   marked superseded (kept), and a task whose medicine, observation or body map is recorded is held until
--   that record is corrected through its own flow.
-- RP-94 Consent: "clear consent" used to delete the visit's consent rows with no reason, actor or audit. A
--   consent record is now voided with a reason (kept, never deleted) and can then be recorded again.
-- RP-95 Attendance verification: one row per (visit, carer) was overwritten by the next delivery after a
--   visit reset. It is now superseded with the rest of the delivery.

-- RP-93: reset scope -------------------------------------------------------------------------------
ALTER TABLE "scheduling"."VisitDeliveryReset"
  ADD COLUMN IF NOT EXISTS "scope" VARCHAR(16) NOT NULL DEFAULT 'VISIT',
  ADD COLUMN IF NOT EXISTS "taskKey" TEXT,
  ADD COLUMN IF NOT EXISTS "taskName" TEXT;
ALTER TABLE "scheduling"."VisitDeliveryReset" DROP CONSTRAINT IF EXISTS "VisitDeliveryReset_scope_check";
ALTER TABLE "scheduling"."VisitDeliveryReset" ADD CONSTRAINT "VisitDeliveryReset_scope_check" CHECK (
  ("scope" = 'VISIT' AND "taskKey" IS NULL) OR ("scope" = 'TASK' AND "taskKey" IS NOT NULL)
);
-- Visit attempts are numbered per visit; task attempts per task of that visit.
DROP INDEX IF EXISTS "scheduling"."VisitDeliveryReset_scheduledJobId_attemptNumber_key";
CREATE UNIQUE INDEX "VisitDeliveryReset_visit_attempt_key"
  ON "scheduling"."VisitDeliveryReset"("scheduledJobId", "attemptNumber") WHERE "scope" = 'VISIT';
CREATE UNIQUE INDEX "VisitDeliveryReset_task_attempt_key"
  ON "scheduling"."VisitDeliveryReset"("scheduledJobId", "taskKey", "attemptNumber") WHERE "scope" = 'TASK';

-- RP-94: consent is voided, never deleted -----------------------------------------------------------
ALTER TABLE "scheduling"."VisitCareConsent"
  ADD COLUMN IF NOT EXISTS "voidedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "voidedById" UUID,
  ADD COLUMN IF NOT EXISTS "voidReason" TEXT,
  ADD COLUMN IF NOT EXISTS "voidOverrideReason" TEXT;
ALTER TABLE "scheduling"."VisitCareConsent" DROP CONSTRAINT IF EXISTS "VisitCareConsent_void_complete";
ALTER TABLE "scheduling"."VisitCareConsent" ADD CONSTRAINT "VisitCareConsent_void_complete" CHECK (
  ("voidedAt" IS NULL AND "voidedById" IS NULL AND "voidReason" IS NULL AND "voidOverrideReason" IS NULL)
  OR ("voidedAt" IS NOT NULL AND "voidedById" IS NOT NULL AND "voidReason" IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS "VisitCareConsent_voidedAt_idx" ON "scheduling"."VisitCareConsent"("voidedAt");
-- One consent per visit among the current, not voided records.
DROP INDEX IF EXISTS "scheduling"."VisitCareConsent_scheduledVisitId_key";
CREATE UNIQUE INDEX "VisitCareConsent_scheduledVisitId_key"
  ON "scheduling"."VisitCareConsent"("scheduledVisitId") WHERE "supersededByResetId" IS NULL AND "voidedAt" IS NULL;

-- A voided consent is evidence: it stays voided and what was recorded never changes.
CREATE OR REPLACE FUNCTION "scheduling"."visit_care_consent_void_guard"() RETURNS trigger AS $$
BEGIN
  IF OLD."voidedAt" IS NOT NULL AND (
       NEW."voidedAt" IS DISTINCT FROM OLD."voidedAt" OR NEW."voidedById" IS DISTINCT FROM OLD."voidedById"
    OR NEW."voidReason" IS DISTINCT FROM OLD."voidReason" OR NEW."voidOverrideReason" IS DISTINCT FROM OLD."voidOverrideReason"
    OR NEW."status" IS DISTINCT FROM OLD."status" OR NEW."reason" IS DISTINCT FROM OLD."reason"
    OR NEW."capturedByEmployeeId" IS DISTINCT FROM OLD."capturedByEmployeeId"
    OR NEW."deviceRecordedAt" IS DISTINCT FROM OLD."deviceRecordedAt"
    OR NEW."scheduledVisitId" IS DISTINCT FROM OLD."scheduledVisitId"
  ) THEN
    RAISE EXCEPTION 'CF_CONSENT_VOIDED: consent % was voided and stays as recorded', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "visit_care_consent_void_guard" ON "scheduling"."VisitCareConsent";
CREATE TRIGGER "visit_care_consent_void_guard"
BEFORE UPDATE ON "scheduling"."VisitCareConsent"
FOR EACH ROW EXECUTE FUNCTION "scheduling"."visit_care_consent_void_guard"();

-- RP-95: attendance verification history ------------------------------------------------------------
ALTER TABLE "scheduling"."VisitAttendanceVerification"
  ADD COLUMN IF NOT EXISTS "supersededByResetId" UUID,
  ADD COLUMN IF NOT EXISTS "supersededAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "VisitAttendanceVerification_supersededByResetId_idx"
  ON "scheduling"."VisitAttendanceVerification"("supersededByResetId");
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'VisitAttendanceVerification_supersededByResetId_fkey') THEN
    ALTER TABLE "scheduling"."VisitAttendanceVerification" ADD CONSTRAINT "VisitAttendanceVerification_supersededByResetId_fkey"
      FOREIGN KEY ("supersededByResetId") REFERENCES "scheduling"."VisitDeliveryReset"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
  END IF;
END $$;
DROP INDEX IF EXISTS "scheduling"."VisitAttendanceVerification_scheduledJobId_employeeId_key";
CREATE UNIQUE INDEX "VisitAttendanceVerification_scheduledJobId_employeeId_key"
  ON "scheduling"."VisitAttendanceVerification"("scheduledJobId", "employeeId") WHERE "supersededByResetId" IS NULL;
DROP TRIGGER IF EXISTS "superseded_marker_guard" ON "scheduling"."VisitAttendanceVerification";
CREATE TRIGGER "superseded_marker_guard" BEFORE UPDATE ON "scheduling"."VisitAttendanceVerification"
FOR EACH ROW EXECUTE FUNCTION "scheduling"."superseded_marker_guard"();

-- Permissions (manager and above only) ---------------------------------------------------------------
INSERT INTO "identity"."Permission" ("id", "key", "description", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid(), v."key", v."description", true, NOW(), NOW()
FROM (VALUES
  ('scheduling.visit.consent.void',
   'Void a consent-to-care record on a visit so it can be recorded again (the record is kept with who voided it, when and why; only while Settings > Dom Care allows visit corrections and within its window)')
) AS v("key", "description")
WHERE NOT EXISTS (SELECT 1 FROM "identity"."Permission" p WHERE p."key" = v."key");

INSERT INTO "identity"."RolePermission" ("id", "roleId", "permissionId", "createdAt")
SELECT gen_random_uuid(), r."id", p."id", NOW()
FROM "identity"."Role" r
JOIN "identity"."Permission" p ON p."key" = 'scheduling.visit.consent.void'
WHERE r."deletedAt" IS NULL
  AND r."systemKey" IN ('SUPER_ADMIN', 'ADMIN', 'REGISTERED_MANAGER', 'MANAGER')
  AND NOT EXISTS (
    SELECT 1 FROM "identity"."RolePermission" x WHERE x."roleId" = r."id" AND x."permissionId" = p."id"
  );
