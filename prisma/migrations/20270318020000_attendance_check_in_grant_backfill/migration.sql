-- RC2 / A2 backfill (separate migration: a new enum value can only be used after it is committed).
-- 1. Carer-app Manual check-ins (the visit's employeeApp metadata says MANUAL for that carer) are
--    re-labelled MOBILE_MANUAL.
-- 2. Where that carer has a CONSUMED office authorisation on the same visit (and the same delivery,
--    i.e. not superseded by a different reset), the latest one is linked.
WITH manual_events AS (
  SELECT e."id", e."scheduledJobId", e."employeeId", e."supersededByResetId", e."occurredAt"
  FROM "scheduling"."VisitAttendanceEvent" e
  JOIN "scheduling"."ScheduledJob" j ON j."id" = e."scheduledJobId"
  WHERE e."eventType" = 'CHECK_IN'
    AND e."verificationMethod" = 'MOBILE_GPS'
    AND upper(coalesce(
      j."metadata" -> 'employeeApp' -> 'checkIns' -> (e."employeeId"::text) ->> 'method',
      j."metadata" -> 'employeeApp' -> 'checkIn' ->> 'method',
      ''
    )) = 'MANUAL'
)
UPDATE "scheduling"."VisitAttendanceEvent" e
SET "verificationMethod" = 'MOBILE_MANUAL'
FROM manual_events m
WHERE e."id" = m."id";

UPDATE "scheduling"."VisitAttendanceEvent" e
SET "checkInMethodGrantId" = g."id"
FROM (
  SELECT DISTINCT ON (ev."id") ev."id" AS event_id, gr."id"
  FROM "scheduling"."VisitAttendanceEvent" ev
  JOIN "scheduling"."VisitCheckInMethodGrant" gr
    ON gr."scheduledJobId" = ev."scheduledJobId"
   AND gr."employeeId" = ev."employeeId"
   AND gr."status" = 'CONSUMED'
   AND gr."supersededByResetId" IS NOT DISTINCT FROM ev."supersededByResetId"
  WHERE ev."eventType" = 'CHECK_IN'
    AND ev."verificationMethod" = 'MOBILE_MANUAL'
    AND ev."checkInMethodGrantId" IS NULL
  ORDER BY ev."id", gr."consumedAt" DESC NULLS LAST
) g
WHERE e."id" = g.event_id;
