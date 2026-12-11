-- IN5 (run 25): an incident reported on a visit belongs to that visit's client. Carer-app visit reports
-- used to leave the client out of involvedServiceUserIds, so the client's incident list, analytics,
-- candour and access checks never found them. Adds the visit's client to the people involved.
-- It does not set primaryServiceUserId: who was affected stays what the reporter said.
UPDATE "incidents"."Incident" AS i
SET "involvedServiceUserIds" = array_append(i."involvedServiceUserIds", j."serviceUserId")
FROM "scheduling"."ScheduledJob" AS j
WHERE j.id = i."scheduledJobId"
  AND j."serviceUserId" IS NOT NULL
  AND NOT (j."serviceUserId" = ANY (i."involvedServiceUserIds"));
