-- Incidents can be reported by people other than a carer: other staff, the service user, family or a
-- representative, a professional (GP, district nurse, hospital, social worker, police...), a member of
-- the public, or anonymously. Every existing incident was reported by staff, so the default keeps them as
-- they are; the carer app keeps sending staff reports.

ALTER TABLE "incidents"."Incident"
  ADD COLUMN IF NOT EXISTS "reporterType" VARCHAR(24) NOT NULL DEFAULT 'STAFF',
  ADD COLUMN IF NOT EXISTS "reporterServiceUserId" UUID,
  ADD COLUMN IF NOT EXISTS "reporterName" VARCHAR(200),
  ADD COLUMN IF NOT EXISTS "reporterRelationship" VARCHAR(120),
  ADD COLUMN IF NOT EXISTS "reporterOrganisation" VARCHAR(200),
  ADD COLUMN IF NOT EXISTS "reporterContact" VARCHAR(200),
  ADD COLUMN IF NOT EXISTS "reportChannel" VARCHAR(16),
  ADD COLUMN IF NOT EXISTS "reporterWantsUpdate" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "incidents"."Incident" DROP CONSTRAINT IF EXISTS "Incident_reporterType_check";
ALTER TABLE "incidents"."Incident" ADD CONSTRAINT "Incident_reporterType_check" CHECK (
  "reporterType" IN ('STAFF', 'SERVICE_USER', 'FAMILY', 'PROFESSIONAL', 'PUBLIC', 'ANONYMOUS')
);
ALTER TABLE "incidents"."Incident" DROP CONSTRAINT IF EXISTS "Incident_reportChannel_check";
ALTER TABLE "incidents"."Incident" ADD CONSTRAINT "Incident_reportChannel_check" CHECK (
  "reportChannel" IS NULL OR "reportChannel" IN ('CARER_APP', 'PHONE', 'EMAIL', 'IN_PERSON', 'LETTER', 'OTHER')
);

-- Existing carer-app reports (no office creator) came in through the app.
UPDATE "incidents"."Incident"
   SET "reportChannel" = 'CARER_APP'
 WHERE "reportChannel" IS NULL AND "createdById" IS NULL AND "reporterEmployeeId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "Incident_reporterType_idx" ON "incidents"."Incident" ("reporterType");
