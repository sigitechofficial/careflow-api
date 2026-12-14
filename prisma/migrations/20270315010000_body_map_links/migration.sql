-- RC16 (BM2, BM6, BM7): body-map records are linked to their visit and carer, carer actions are
-- attributed in the audit, and the raw anatomy region id is kept apart from the location text.

-- BM6: the visit and the carer, as typed links (were only inside observationDetails JSON).
ALTER TABLE "service_users"."BodyMapRecord"
  ADD COLUMN IF NOT EXISTS "scheduledJobId" UUID,
  ADD COLUMN IF NOT EXISTS "scheduledVisitId" UUID,
  ADD COLUMN IF NOT EXISTS "recordedByEmployeeId" UUID;

-- BM7: carer (employee) actor on audit rows; office actions keep actorUserId.
ALTER TABLE "service_users"."BodyMapAuditLog"
  ADD COLUMN IF NOT EXISTS "actorEmployeeId" UUID;

-- BM2: the app's anatomy region id (e.g. right-arm-lower-front); specificLocation is free text.
ALTER TABLE "service_users"."BodyMapMarker"
  ADD COLUMN IF NOT EXISTS "regionId" VARCHAR(80);

-- Backfill only ids that still exist, so the foreign keys below always hold.
UPDATE "service_users"."BodyMapRecord" r
SET "scheduledJobId" = j."id"
FROM "scheduling"."ScheduledJob" j
WHERE r."scheduledJobId" IS NULL
  AND r."observationDetails" ->> 'scheduledJobId' ~* '^[0-9a-f-]{36}$'
  AND j."id" = (r."observationDetails" ->> 'scheduledJobId')::uuid;

UPDATE "service_users"."BodyMapRecord" r
SET "scheduledVisitId" = v."id"
FROM "scheduling"."ScheduledVisit" v
WHERE r."scheduledVisitId" IS NULL
  AND r."observationDetails" ->> 'scheduledVisitId' ~* '^[0-9a-f-]{36}$'
  AND v."id" = (r."observationDetails" ->> 'scheduledVisitId')::uuid;

UPDATE "service_users"."BodyMapRecord" r
SET "recordedByEmployeeId" = e."id"
FROM "employees"."Employee" e
WHERE r."recordedByEmployeeId" IS NULL
  AND r."observationDetails" ->> 'recordedByEmployeeId' ~* '^[0-9a-f-]{36}$'
  AND e."id" = (r."observationDetails" ->> 'recordedByEmployeeId')::uuid;

-- Carer-created records: their CREATE audit row gets the carer as actor.
UPDATE "service_users"."BodyMapAuditLog" a
SET "actorEmployeeId" = r."recordedByEmployeeId"
FROM "service_users"."BodyMapRecord" r
WHERE a."bodyMapRecordId" = r."id"
  AND a."actorUserId" IS NULL
  AND a."actorEmployeeId" IS NULL
  AND r."recordedByEmployeeId" IS NOT NULL;

-- Region id from the record's details; a specificLocation that is just that raw id is cleared
-- (the label is now worked out from body part, side and view).
UPDATE "service_users"."BodyMapMarker" m
SET "regionId" = r."observationDetails" ->> 'regionId'
FROM "service_users"."BodyMapRecord" r
WHERE m."bodyMapRecordId" = r."id"
  AND m."regionId" IS NULL
  AND COALESCE(r."observationDetails" ->> 'regionId', '') <> '';

UPDATE "service_users"."BodyMapMarker"
SET "regionId" = COALESCE("regionId", "specificLocation"),
    "specificLocation" = NULL
WHERE "specificLocation" ~ '^[a-z0-9]+(-[a-z0-9]+)+$';

ALTER TABLE "service_users"."BodyMapRecord"
  ADD CONSTRAINT "BodyMapRecord_scheduledJobId_fkey" FOREIGN KEY ("scheduledJobId")
    REFERENCES "scheduling"."ScheduledJob"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "BodyMapRecord_scheduledVisitId_fkey" FOREIGN KEY ("scheduledVisitId")
    REFERENCES "scheduling"."ScheduledVisit"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "BodyMapRecord_recordedByEmployeeId_fkey" FOREIGN KEY ("recordedByEmployeeId")
    REFERENCES "employees"."Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "service_users"."BodyMapAuditLog"
  ADD CONSTRAINT "BodyMapAuditLog_actorEmployeeId_fkey" FOREIGN KEY ("actorEmployeeId")
    REFERENCES "employees"."Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX IF NOT EXISTS "BodyMapRecord_scheduledJobId_idx" ON "service_users"."BodyMapRecord"("scheduledJobId");
CREATE INDEX IF NOT EXISTS "BodyMapRecord_scheduledVisitId_idx" ON "service_users"."BodyMapRecord"("scheduledVisitId");
CREATE INDEX IF NOT EXISTS "BodyMapRecord_recordedByEmployeeId_idx" ON "service_users"."BodyMapRecord"("recordedByEmployeeId");
