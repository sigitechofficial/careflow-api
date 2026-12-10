-- RC12 (X20): SOS and consent to care never reached the visit log. From now on they are written in
-- the same transaction as the SOS alert / consent; this adds the entries for existing rows, with the
-- same titles and keys as the live writes (src/employee-app/visit-timeline-events.util.ts), so a
-- later live write updates rather than duplicates. Times are shown in the organisation's timezone.
-- Superseded rows ("Reset to planned") get superseded entries, as live history would.

WITH tz AS (
  SELECT COALESCE((SELECT "timezone" FROM "identity"."OrganisationGeneralSettings" LIMIT 1), 'Europe/London') AS name
),
sos AS (
  SELECT e.*,
    CASE WHEN (e."context" ->> 'employeeId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         THEN (e."context" ->> 'employeeId')::uuid END AS employee_id
  FROM "scheduling"."EcmException" e
  WHERE e."kind" = 'CARER_SOS'
)
INSERT INTO "scheduling"."VisitTimelineEvent" (
  "id", "scheduledJobId", "eventType", "occurredAt", "timeLabel", "title", "detail", "tone",
  "sourceType", "sourceId", "isDraft", "idempotencyKey", "createdByEmployeeId", "actorKind",
  "supersededByResetId", "supersededAt", "createdAt", "updatedAt"
)
SELECT gen_random_uuid(), s."scheduledJobId", 'sos', s."createdAt",
  to_char(s."createdAt" AT TIME ZONE (SELECT name FROM tz), 'HH24:MI'),
  'SOS sent',
  COALESCE(NULLIF(btrim(s."context" ->> 'message'), ''), 'No message') || E'\n' ||
    CASE WHEN COALESCE((s."context" ->> 'locationUnavailable')::boolean, false)
         THEN 'Location not available' ELSE 'Location shared with the office' END,
  'danger', 'sos', s."id"::text, false,
  left(s."scheduledJobId"::text || ':sos:' || s."id"::text || ':sos', 128),
  s.employee_id, 'carer', s."supersededByResetId", s."supersededAt", now(), now()
FROM sos s
ON CONFLICT ("idempotencyKey") DO NOTHING;

WITH tz AS (
  SELECT COALESCE((SELECT "timezone" FROM "identity"."OrganisationGeneralSettings" LIMIT 1), 'Europe/London') AS name
),
steps AS (
  SELECT e."id", e."scheduledJobId", e."supersededByResetId", e."supersededAt",
    'acknowledged' AS step, e."acknowledgedAt" AS at, e."acknowledgedById" AS by_id, NULL::text AS note
  FROM "scheduling"."EcmException" e
  WHERE e."kind" = 'CARER_SOS' AND e."acknowledgedAt" IS NOT NULL
  UNION ALL
  SELECT e."id", e."scheduledJobId", e."supersededByResetId", e."supersededAt",
    'closed', e."closedAt", e."closedById", NULLIF(btrim(e."resolutionNote"), '')
  FROM "scheduling"."EcmException" e
  WHERE e."kind" = 'CARER_SOS' AND e."closedAt" IS NOT NULL
)
INSERT INTO "scheduling"."VisitTimelineEvent" (
  "id", "scheduledJobId", "eventType", "occurredAt", "timeLabel", "title", "detail", "tone",
  "sourceType", "sourceId", "isDraft", "idempotencyKey", "actorKind", "createdByUserId",
  "supersededByResetId", "supersededAt", "createdAt", "updatedAt"
)
SELECT gen_random_uuid(), st."scheduledJobId", 'sos', st.at,
  to_char(st.at AT TIME ZONE (SELECT name FROM tz), 'HH24:MI'),
  CASE st.step WHEN 'acknowledged' THEN 'SOS acknowledged by the office' ELSE 'SOS closed by the office' END,
  'By ' || COALESCE(NULLIF(btrim(concat_ws(' ', u."firstName", u."lastName")), ''), u."email", 'the system')
    || COALESCE(E'\n' || st.note, ''),
  CASE st.step WHEN 'acknowledged' THEN 'warning' ELSE 'success' END,
  'sos', st."id"::text || ':' || st.step, false,
  left(st."scheduledJobId"::text || ':sos:' || st."id"::text || ':' || st.step || ':sos', 128),
  CASE WHEN st.by_id IS NOT NULL THEN 'office' END, st.by_id,
  st."supersededByResetId", st."supersededAt", now(), now()
FROM steps st
LEFT JOIN "identity"."User" u ON u."id" = st.by_id
ON CONFLICT ("idempotencyKey") DO NOTHING;

WITH tz AS (
  SELECT COALESCE((SELECT "timezone" FROM "identity"."OrganisationGeneralSettings" LIMIT 1), 'Europe/London') AS name
)
INSERT INTO "scheduling"."VisitTimelineEvent" (
  "id", "scheduledJobId", "scheduledVisitId", "eventType", "occurredAt", "timeLabel", "title", "detail",
  "tone", "sourceType", "sourceId", "isDraft", "idempotencyKey", "createdByEmployeeId", "actorKind",
  "supersededByResetId", "supersededAt", "createdAt", "updatedAt"
)
SELECT gen_random_uuid(), c."scheduledJobId", c."scheduledVisitId", 'consent',
  COALESCE(c."deviceRecordedAt", c."createdAt"),
  to_char(COALESCE(c."deviceRecordedAt", c."createdAt") AT TIME ZONE (SELECT name FROM tz), 'HH24:MI'),
  CASE WHEN c."status" = 'GRANTED' THEN 'Consent to care given' ELSE 'Consent to care declined' END,
  CASE WHEN NULLIF(btrim(c."reason"), '') IS NOT NULL THEN 'Reason: ' || btrim(c."reason") END,
  CASE WHEN c."status" = 'GRANTED' THEN 'success' ELSE 'danger' END,
  'consent', c."id"::text, false,
  left(c."scheduledJobId"::text || ':consent:' || c."id"::text || ':consent', 128),
  c."capturedByEmployeeId", 'carer', c."supersededByResetId", c."supersededAt", now(), now()
FROM "scheduling"."VisitCareConsent" c
WHERE c."voidedAt" IS NULL
ON CONFLICT ("idempotencyKey") DO NOTHING;
