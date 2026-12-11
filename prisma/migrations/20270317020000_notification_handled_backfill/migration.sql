-- A1 / D5: alerts already handled before this change: show their notifications as handled.
UPDATE "notifications"."Notification" n
SET "handledAt" = COALESCE(e."closedAt", e."resolvedAt", e."acknowledgedAt", e."firstActionAt", e."updatedAt"),
    "handledAction" = e."lifecycle"::text,
    "handledByName" = COALESCE(
      NULLIF(TRIM(CONCAT_WS(' ', u."firstName", u."lastName")), ''),
      u."email",
      'the system'
    )
FROM "scheduling"."EcmException" e
LEFT JOIN "identity"."User" u
  ON u."id" = COALESCE(e."closedById", e."resolvedById", e."acknowledgedById", e."ownerUserId")
WHERE n."recordType" = 'EcmException'
  AND n."recordId" = e."id"
  AND n."handledAt" IS NULL
  AND e."lifecycle" IN ('ACKNOWLEDGED', 'ACTION_TAKEN', 'RESOLVED', 'MANAGER_REVIEWED', 'CLOSED');
