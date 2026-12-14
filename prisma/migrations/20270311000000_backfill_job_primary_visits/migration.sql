-- W1 / RC9: every scheduled job has at least one scheduled visit row.
-- Jobs created through POST /scheduled-jobs or special visits before this release had none,
-- so the carer app couldn't open them ("Visit has no scheduled visit rows").
-- Give each such job one primary visit that mirrors it, and point its allocations at it.

WITH missing AS (
  SELECT j.*
  FROM scheduling."ScheduledJob" j
  WHERE j."deletedAt" IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM scheduling."ScheduledVisit" v
      WHERE v."scheduledJobId" = j.id AND v."deletedAt" IS NULL
    )
),
inserted AS (
  INSERT INTO scheduling."ScheduledVisit" (
    id, "scheduledJobId", "serviceUserId", "visitName",
    "scheduledStartDateTime", "scheduledEndDateTime",
    status, "requiredCarers", "createdAt", "updatedAt", "createdById"
  )
  SELECT
    gen_random_uuid(), m.id, m."serviceUserId", m."jobName",
    m."scheduledStartDateTime", m."scheduledEndDateTime",
    (CASE m.status::text
      WHEN 'IN_PROGRESS' THEN 'STARTED'
      WHEN 'COMPLETED' THEN 'COMPLETED'
      WHEN 'PARTIALLY_COMPLETED' THEN 'PARTIALLY_COMPLETED'
      WHEN 'MISSED' THEN 'MISSED'
      WHEN 'CANCELLED' THEN 'CANCELLED'
      WHEN 'CALLED_OFF' THEN 'CALLED_OFF'
      WHEN 'NEEDS_ATTENTION' THEN 'NEEDS_ATTENTION'
      ELSE 'PLANNED'
    END)::scheduling."ScheduledVisitStatus",
    COALESCE(m."requiredCarers", 1), now(), now(), m."createdById"
  FROM missing m
  RETURNING id, "scheduledJobId"
)
UPDATE scheduling."JobAllocation" a
SET "scheduledVisitId" = i.id
FROM inserted i
WHERE a."scheduledJobId" = i."scheduledJobId"
  AND a."scheduledVisitId" IS NULL;
