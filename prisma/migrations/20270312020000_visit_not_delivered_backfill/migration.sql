-- X24 / RC1 backfill: visits saved as COMPLETED / PARTIALLY_COMPLETED with
-- metadata.careNotDelivered = true become NOT_DELIVERED, with typed reason, notes and time.
-- The metadata keys stay for one release so older readers keep working.

UPDATE "scheduling"."ScheduledVisit" v
SET "status" = 'NOT_DELIVERED',
    "notDeliveredReasonCode" = LEFT(j."metadata"->>'careNotDeliveredReasonCode', 64),
    "notDeliveredNotes" = j."metadata"->>'careNotDeliveredNotes',
    "notDeliveredAt" = COALESCE(v."actualEndDateTime", j."updatedAt")
FROM "scheduling"."ScheduledJob" j
WHERE v."scheduledJobId" = j."id"
  AND j."metadata"->>'careNotDelivered' = 'true'
  AND v."status" IN ('COMPLETED', 'PARTIALLY_COMPLETED');

UPDATE "scheduling"."ScheduledJob"
SET "status" = 'NOT_DELIVERED'
WHERE "metadata"->>'careNotDelivered' = 'true'
  AND "status" IN ('COMPLETED', 'PARTIALLY_COMPLETED');

-- The carer's declared outcome (sent by the app since X24; stored in metadata before).
UPDATE "scheduling"."ScheduledVisit" v
SET "deliveryOutcome" = CASE j."metadata"->'employeeApp'->'checkOut'->>'visitOutcome'
      WHEN 'fully_delivered' THEN 'FULLY_DELIVERED'::"scheduling"."VisitDeliveryOutcome"
      WHEN 'partially_met' THEN 'PARTIALLY_MET'::"scheduling"."VisitDeliveryOutcome"
      WHEN 'not_met' THEN 'NOT_MET'::"scheduling"."VisitDeliveryOutcome"
    END,
    "leavingSafeChecks" = CASE
      WHEN jsonb_typeof(j."metadata"->'employeeApp'->'checkOut'->'leavingSafeChecks') = 'object'
      THEN j."metadata"->'employeeApp'->'checkOut'->'leavingSafeChecks'
    END
FROM "scheduling"."ScheduledJob" j
WHERE v."scheduledJobId" = j."id"
  AND v."deliveryOutcome" IS NULL
  AND j."metadata"->'employeeApp'->'checkOut' IS NOT NULL;
