-- L4-M5-006 (with RP-20): a person has at most one primary funding line. Setting the primary line now
-- takes the person's funding lock like every other funding change, and the database refuses a second
-- primary line. A person who already has two primary lines cannot be fixed without guessing which one is
-- meant, so the migration stops and lists them.
DO $$
DECLARE
  bad text;
BEGIN
  SELECT string_agg(format('service user %s: primary lines %s', "serviceUserId", ids), '; ') INTO bad
  FROM (
    SELECT "serviceUserId", string_agg("id"::text, ', ') AS ids
    FROM "service_users"."ServiceUserFunding"
    WHERE "isPrimary" = true AND "deletedAt" IS NULL
    GROUP BY "serviceUserId" HAVING count(*) > 1
  ) d;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'L4-M5-006: people with more than one primary funding line; choose the primary line (Funding tab, Set primary) and migrate again: %', bad;
  END IF;
END $$;

CREATE UNIQUE INDEX "ServiceUserFunding_one_primary_per_person"
  ON "service_users"."ServiceUserFunding"("serviceUserId") WHERE "isPrimary" = true AND "deletedAt" IS NULL;
