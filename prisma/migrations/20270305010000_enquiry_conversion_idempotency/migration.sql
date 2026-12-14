-- RP-11: converting an enquiry can never make two people.
-- 1. ServiceUser.sourceEnquiryId (unique): the enquiry a person was converted from, filled from the
--    existing links.
-- 2. A partial unique index on Enquiry.convertedServiceUserId: one live enquiry per person.
-- 3. EnquiryConversionRequest: Idempotency-Key replay for the conversion endpoints.
-- The service also claims the enquiry row (SELECT ... FOR UPDATE) before reading the link; these
-- constraints make a second person impossible even if a path forgot to.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "service_users"."Enquiry"
    WHERE "convertedServiceUserId" IS NOT NULL AND "deletedAt" IS NULL
    GROUP BY "convertedServiceUserId" HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'RP-11: more than one live enquiry is linked to the same service user. Unlink the duplicates (keep the enquiry the person came from) before applying this migration.';
  END IF;
END $$;

ALTER TABLE "service_users"."ServiceUser" ADD COLUMN "sourceEnquiryId" UUID;

UPDATE "service_users"."ServiceUser" su
SET "sourceEnquiryId" = e."id"
FROM "service_users"."Enquiry" e
WHERE e."convertedServiceUserId" = su."id" AND e."deletedAt" IS NULL;

CREATE UNIQUE INDEX "ServiceUser_sourceEnquiryId_key" ON "service_users"."ServiceUser"("sourceEnquiryId");

ALTER TABLE "service_users"."ServiceUser"
  ADD CONSTRAINT "ServiceUser_sourceEnquiryId_fkey" FOREIGN KEY ("sourceEnquiryId")
  REFERENCES "service_users"."Enquiry"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Not expressible in schema.prisma (partial index); kept here and asserted by the RP-11 race spec.
CREATE UNIQUE INDEX "Enquiry_convertedServiceUserId_live_key"
  ON "service_users"."Enquiry"("convertedServiceUserId")
  WHERE "convertedServiceUserId" IS NOT NULL AND "deletedAt" IS NULL;

CREATE TABLE "service_users"."EnquiryConversionRequest" (
    "id" UUID NOT NULL,
    "idempotencyKey" VARCHAR(128) NOT NULL,
    "enquiryId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "action" VARCHAR(40) NOT NULL,
    "serviceUserId" UUID,
    "response" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EnquiryConversionRequest_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EnquiryConversionRequest_idempotencyKey_key" ON "service_users"."EnquiryConversionRequest"("idempotencyKey");
CREATE INDEX "EnquiryConversionRequest_enquiryId_idx" ON "service_users"."EnquiryConversionRequest"("enquiryId");

ALTER TABLE "service_users"."EnquiryConversionRequest"
  ADD CONSTRAINT "EnquiryConversionRequest_enquiryId_fkey" FOREIGN KEY ("enquiryId")
  REFERENCES "service_users"."Enquiry"("id") ON DELETE CASCADE ON UPDATE CASCADE;
