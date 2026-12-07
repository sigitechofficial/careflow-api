-- JRY-183: "Reset to planned" keeps the visit's care evidence. Nothing is deleted any more.
--
-- POST /scheduled-jobs-housekeeping/jobs/:id/reset-delivery used to HARD-DELETE a visit's consent,
-- task completions, timeline, area locks, check-in grants, ECM notification evidence, ECM exceptions
-- (SOS alerts included), late-visit alert log, push receipts, attendance (clock-in/out) events, the
-- pay/charge reconciliation, MAR events, observations and body maps, for anyone holding
-- scheduled_jobs_housekeeping.complete (eight roles, Staff Allocation among them).
--
-- Now a reset is a recorded delivery attempt:
-- 1. scheduling.VisitDeliveryReset: one row per reset (who, when, why, override, a snapshot of the prior
--    delivery state and the ids of every row it superseded).
-- 2. "supersededByResetId" / "supersededAt" on each delivery table: the earlier attempt's rows stay,
--    readable in the visit's history, audit and CQC evidence, and are ignored by everything that works out
--    the visit's CURRENT state (carer app, clock times, tasks, pay, charge, alerts, dashboards).
-- 3. Uniqueness that made a second delivery impossible without deleting the first is now enforced only
--    among current rows (partial unique indexes WHERE "supersededByResetId" IS NULL).
-- 4. billing.VisitReconciliationStatus gains SUPERSEDED: a superseded pay/charge record is never picked by
--    a pay run, an invoice run, hours or timebank totals.
-- 5. Settings > General > Dom Care: domVisitResetEnabled (default ON) and domVisitResetWindowHours (default
--    72): a visit whose planned start is older than the window needs the manager override.
-- 6. Permissions scheduling.visit.reset / scheduling.visit.reset.override for Super Admin, Admin,
--    Registered Manager and Manager only (by system key). The route no longer accepts
--    scheduled_jobs_housekeeping.complete, so Staff Allocation, coordinators and others lose the action.
-- Medication (MAR), observations and body maps are clinical records about the person: a reset never
-- changes them (they are corrected one by one through their own correction flows).

-- CreateEnum value (not used in this migration)
ALTER TYPE "billing"."VisitReconciliationStatus" ADD VALUE IF NOT EXISTS 'SUPERSEDED';

-- CreateTable
CREATE TABLE IF NOT EXISTS "scheduling"."VisitDeliveryReset" (
  "id" UUID NOT NULL,
  "scheduledJobId" UUID NOT NULL,
  "serviceUserId" UUID,
  "attemptNumber" INTEGER NOT NULL,
  "reason" TEXT NOT NULL,
  "overrideUsed" BOOLEAN NOT NULL DEFAULT false,
  "overrideReason" TEXT,
  "overriddenBlocks" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "priorJobStatus" VARCHAR(32) NOT NULL,
  "priorSnapshot" JSONB NOT NULL DEFAULT '{}',
  "superseded" JSONB NOT NULL DEFAULT '{}',
  "kept" JSONB NOT NULL DEFAULT '{}',
  "resetById" UUID NOT NULL,
  "resetAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "VisitDeliveryReset_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "VisitDeliveryReset_scheduledJobId_attemptNumber_key"
  ON "scheduling"."VisitDeliveryReset"("scheduledJobId", "attemptNumber");
CREATE INDEX IF NOT EXISTS "VisitDeliveryReset_resetAt_idx" ON "scheduling"."VisitDeliveryReset"("resetAt");
ALTER TABLE "scheduling"."VisitDeliveryReset" ADD CONSTRAINT "VisitDeliveryReset_scheduledJobId_fkey"
  FOREIGN KEY ("scheduledJobId") REFERENCES "scheduling"."ScheduledJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A reset record is evidence: it is never changed after it is written.
CREATE OR REPLACE FUNCTION "scheduling"."visit_delivery_reset_immutable"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'CF_VISIT_RESET_IMMUTABLE: visit delivery reset % cannot be changed', OLD."id"
    USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "visit_delivery_reset_immutable" ON "scheduling"."VisitDeliveryReset";
CREATE TRIGGER "visit_delivery_reset_immutable"
BEFORE UPDATE ON "scheduling"."VisitDeliveryReset"
FOR EACH ROW EXECUTE FUNCTION "scheduling"."visit_delivery_reset_immutable"();

-- Superseded markers on every delivery table (NO ACTION: a reset row only goes when its visit is deleted,
-- which removes these rows in the same statement).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'scheduling.VisitCareConsent', 'scheduling.ScheduledVisitTaskCompletion', 'scheduling.VisitTimelineEvent',
    'scheduling.VisitAreaLock', 'scheduling.VisitCheckInMethodGrant', 'scheduling.EcmNotificationEvidence',
    'scheduling.LateVisitAlertLog', 'scheduling.CarerVisitPushReceipt', 'scheduling.EcmException',
    'scheduling.VisitAttendanceEvent', 'billing.VisitReconciliation'
  ] LOOP
    EXECUTE format('ALTER TABLE %I.%I ADD COLUMN IF NOT EXISTS "supersededByResetId" UUID, ADD COLUMN IF NOT EXISTS "supersededAt" TIMESTAMP(3)',
      split_part(t, '.', 1), split_part(t, '.', 2));
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON %I.%I ("supersededByResetId")',
      split_part(t, '.', 2) || '_supersededByResetId_idx', split_part(t, '.', 1), split_part(t, '.', 2));
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = split_part(t, '.', 2) || '_supersededByResetId_fkey') THEN
      EXECUTE format('ALTER TABLE %I.%I ADD CONSTRAINT %I FOREIGN KEY ("supersededByResetId") REFERENCES "scheduling"."VisitDeliveryReset"("id") ON DELETE NO ACTION ON UPDATE CASCADE',
        split_part(t, '.', 1), split_part(t, '.', 2), split_part(t, '.', 2) || '_supersededByResetId_fkey');
    END IF;
  END LOOP;
END $$;

-- Uniqueness among the CURRENT delivery only.
ALTER TABLE "billing"."VisitReconciliation" DROP CONSTRAINT IF EXISTS "VisitReconciliation_scheduledVisitId_jobAllocationId_key";
DROP INDEX IF EXISTS "billing"."VisitReconciliation_scheduledVisitId_jobAllocationId_key";
CREATE UNIQUE INDEX "VisitReconciliation_scheduledVisitId_jobAllocationId_key"
  ON "billing"."VisitReconciliation"("scheduledVisitId", "jobAllocationId") WHERE "supersededByResetId" IS NULL;

DROP INDEX IF EXISTS "scheduling"."VisitCareConsent_scheduledVisitId_key";
CREATE UNIQUE INDEX "VisitCareConsent_scheduledVisitId_key"
  ON "scheduling"."VisitCareConsent"("scheduledVisitId") WHERE "supersededByResetId" IS NULL;

DROP INDEX IF EXISTS "scheduling"."ScheduledVisitTaskCompletion_scheduledJobId_assignmentId_key";
CREATE UNIQUE INDEX "ScheduledVisitTaskCompletion_scheduledJobId_assignmentId_key"
  ON "scheduling"."ScheduledVisitTaskCompletion"("scheduledJobId", "assignmentId") WHERE "supersededByResetId" IS NULL;

DROP INDEX IF EXISTS "scheduling"."VisitTimelineEvent_scheduledJobId_sourceType_sourceId_eventType";
DROP INDEX IF EXISTS "scheduling"."VisitTimelineEvent_scheduledJobId_sourceType_sourceId_eventType_key";
CREATE UNIQUE INDEX "VisitTimelineEvent_current_source_key"
  ON "scheduling"."VisitTimelineEvent"("scheduledJobId", "sourceType", "sourceId", "eventType") WHERE "supersededByResetId" IS NULL;

DROP INDEX IF EXISTS "scheduling"."LateVisitAlertLog_scheduledJobId_alertKind_key";
CREATE UNIQUE INDEX "LateVisitAlertLog_scheduledJobId_alertKind_key"
  ON "scheduling"."LateVisitAlertLog"("scheduledJobId", "alertKind") WHERE "supersededByResetId" IS NULL;

DROP INDEX IF EXISTS "scheduling"."CarerVisitPushReceipt_employeeId_scheduledJobId_kind_key";
CREATE UNIQUE INDEX "CarerVisitPushReceipt_employeeId_scheduledJobId_kind_key"
  ON "scheduling"."CarerVisitPushReceipt"("employeeId", "scheduledJobId", "kind") WHERE "supersededByResetId" IS NULL;

DROP INDEX IF EXISTS "scheduling"."VisitAttendanceEvent_job_employee_type_client_uidx";
CREATE UNIQUE INDEX "VisitAttendanceEvent_job_employee_type_client_uidx"
  ON "scheduling"."VisitAttendanceEvent"("scheduledJobId", "employeeId", "eventType", "clientEventId")
  WHERE "clientEventId" IS NOT NULL AND "supersededByResetId" IS NULL;

-- Once superseded, a row stays superseded and its marker never changes (evidence).
CREATE OR REPLACE FUNCTION "scheduling"."superseded_marker_guard"() RETURNS trigger AS $$
BEGIN
  IF OLD."supersededByResetId" IS NOT NULL AND NEW."supersededByResetId" IS DISTINCT FROM OLD."supersededByResetId" THEN
    RAISE EXCEPTION 'CF_SUPERSEDED_LOCKED: % % was superseded by visit reset % and stays so', TG_TABLE_NAME, OLD."id", OLD."supersededByResetId"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'scheduling.VisitCareConsent', 'scheduling.ScheduledVisitTaskCompletion', 'scheduling.VisitTimelineEvent',
    'scheduling.VisitAreaLock', 'scheduling.VisitCheckInMethodGrant', 'scheduling.EcmNotificationEvidence',
    'scheduling.LateVisitAlertLog', 'scheduling.CarerVisitPushReceipt', 'scheduling.EcmException',
    'scheduling.VisitAttendanceEvent', 'billing.VisitReconciliation'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS "superseded_marker_guard" ON %I.%I', split_part(t, '.', 1), split_part(t, '.', 2));
    EXECUTE format('CREATE TRIGGER "superseded_marker_guard" BEFORE UPDATE ON %I.%I FOR EACH ROW EXECUTE FUNCTION "scheduling"."superseded_marker_guard"()',
      split_part(t, '.', 1), split_part(t, '.', 2));
  END LOOP;
END $$;

-- Settings > General > Dom Care
ALTER TABLE "identity"."OrganisationGeneralSettings"
  ADD COLUMN IF NOT EXISTS "domVisitResetEnabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "domVisitResetWindowHours" INTEGER NOT NULL DEFAULT 72;

-- Permissions (manager and above only)
INSERT INTO "identity"."Permission" ("id", "key", "description", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid(), v."key", v."description", true, NOW(), NOW()
FROM (VALUES
  ('scheduling.visit.reset',
   'Reset one visit to planned so it can be delivered again: the earlier delivery is kept and marked superseded (reason required; only while Settings > Dom Care allows it and within its window)'),
  ('scheduling.visit.reset.override',
   'Manager override: reset a visit with an override reason while visit reset is turned off, the visit is outside the window, or an SOS / welfare alert on it is open')
) AS v("key", "description")
WHERE NOT EXISTS (SELECT 1 FROM "identity"."Permission" p WHERE p."key" = v."key");

INSERT INTO "identity"."RolePermission" ("id", "roleId", "permissionId", "createdAt")
SELECT gen_random_uuid(), r."id", p."id", NOW()
FROM "identity"."Role" r
JOIN "identity"."Permission" p ON p."key" IN ('scheduling.visit.reset', 'scheduling.visit.reset.override')
WHERE r."deletedAt" IS NULL
  AND r."systemKey" IN ('SUPER_ADMIN', 'ADMIN', 'REGISTERED_MANAGER', 'MANAGER')
  AND NOT EXISTS (
    SELECT 1 FROM "identity"."RolePermission" x WHERE x."roleId" = r."id" AND x."permissionId" = p."id"
  );

-- No other role may hold them (in case a role was given the key by name before this migration).
DELETE FROM "identity"."RolePermission" rp
USING "identity"."Permission" p, "identity"."Role" r
WHERE rp."permissionId" = p."id" AND rp."roleId" = r."id"
  AND p."key" IN ('scheduling.visit.reset', 'scheduling.visit.reset.override')
  AND (r."systemKey" IS NULL OR r."systemKey" NOT IN ('SUPER_ADMIN', 'ADMIN', 'REGISTERED_MANAGER', 'MANAGER'));
