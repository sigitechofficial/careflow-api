-- Notification lifecycle (NTF review): alerts know what they are about, are never repeated while
-- open, and are resolved when the condition behind them no longer holds.
ALTER TABLE "notifications"."Notification"
  ADD COLUMN "kind" TEXT,
  ADD COLUMN "subjectType" TEXT,
  ADD COLUMN "subjectId" UUID,
  ADD COLUMN "dedupeKey" TEXT,
  ADD COLUMN "resolvedAt" TIMESTAMP(3),
  ADD COLUMN "resolvedReason" TEXT,
  ADD COLUMN "resolvedById" UUID;

CREATE INDEX "Notification_subjectType_subjectId_idx" ON "notifications"."Notification"("subjectType", "subjectId");
CREATE INDEX "Notification_kind_idx" ON "notifications"."Notification"("kind");
CREATE INDEX "Notification_resolvedAt_idx" ON "notifications"."Notification"("resolvedAt");

-- One open notification per dedupe key; resolved ones keep their key as history.
CREATE UNIQUE INDEX "Notification_open_dedupeKey_key" ON "notifications"."Notification"("dedupeKey")
  WHERE "dedupeKey" IS NOT NULL AND "resolvedAt" IS NULL;

-- Backfill: existing alerts get their kind and subject from metadata so the reconciler can resolve them.
UPDATE "notifications"."Notification" SET "kind" = CASE
    WHEN "recordType" = 'EcmException' AND metadata ? 'kind' THEN 'ecm.' || lower(metadata->>'kind')
    WHEN metadata->>'kind' = 'LATE_START' THEN 'visit.late_start'
    WHEN metadata->>'kind' = 'SAFEGUARDING_MISSED_VISIT' THEN 'safeguarding.missed_visit'
    ELSE NULL END
  WHERE "kind" IS NULL;
UPDATE "notifications"."Notification"
  SET "subjectType" = 'ScheduledJob', "subjectId" = COALESCE((metadata->>'scheduledJobId')::uuid, CASE WHEN "recordType" = 'ScheduledJob' THEN "recordId" END)
  WHERE "subjectType" IS NULL AND (metadata ? 'scheduledJobId' OR "recordType" = 'ScheduledJob');

CREATE TABLE "notifications"."NotificationKindSetting" (
  "kind" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "reason" TEXT,
  "updatedById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "NotificationKindSetting_pkey" PRIMARY KEY ("kind")
);
