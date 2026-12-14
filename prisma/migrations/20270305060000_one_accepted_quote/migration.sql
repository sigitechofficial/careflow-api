-- RP-06: one accepted quote per enquiry, held by the database.
--
-- 1. EnquiryQuotationVersion."enquiryId": the enquiry each version belongs to (a version never moves
--    between quotations, nor a quotation between enquiries). Backfilled from the quotation and kept
--    filled by a trigger on insert, so application code cannot forget it.
-- 2. At most one ACCEPTED version per enquiry: partial unique index on "enquiryId" WHERE status = ACCEPTED.
--    Accepting a new version supersedes the old one first, in the same transaction (audited).
-- 3. Enquiry."acceptedQuotationVersionId": the agreement conversion and billing use. Unique, set
--    atomically on acceptance; backfilled from the single accepted version.
-- 4. At most one current quotation per enquiry: partial unique index on EnquiryQuotation("enquiryId")
--    WHERE "isCurrent" AND "deletedAt" IS NULL.
-- The migration refuses to run, with a message, if existing data breaks 2 or 4.

DO $$
DECLARE dup INT;
BEGIN
  SELECT COUNT(*) INTO dup FROM (
    SELECT q."enquiryId" FROM "service_users"."EnquiryQuotationVersion" v
    JOIN "service_users"."EnquiryQuotation" q ON q."id" = v."quotationId"
    WHERE v."status" = 'ACCEPTED' GROUP BY q."enquiryId" HAVING COUNT(*) > 1
  ) d;
  IF dup > 0 THEN
    RAISE EXCEPTION 'RP-06: % enquiries have more than one ACCEPTED quote version. Supersede the older ones (keep the agreement in force) before running this migration.', dup;
  END IF;
  SELECT COUNT(*) INTO dup FROM (
    SELECT "enquiryId" FROM "service_users"."EnquiryQuotation"
    WHERE "isCurrent" AND "deletedAt" IS NULL GROUP BY "enquiryId" HAVING COUNT(*) > 1
  ) d;
  IF dup > 0 THEN
    RAISE EXCEPTION 'RP-06: % enquiries have more than one current quotation. Mark the older ones not current before running this migration.', dup;
  END IF;
END $$;

ALTER TABLE "service_users"."EnquiryQuotationVersion" ADD COLUMN "enquiryId" UUID;

UPDATE "service_users"."EnquiryQuotationVersion" v
SET "enquiryId" = q."enquiryId"
FROM "service_users"."EnquiryQuotation" q
WHERE q."id" = v."quotationId";

CREATE OR REPLACE FUNCTION "service_users"."enquiry_quotation_version_set_enquiry"() RETURNS trigger AS $$
BEGIN
  SELECT q."enquiryId" INTO NEW."enquiryId" FROM "service_users"."EnquiryQuotation" q WHERE q."id" = NEW."quotationId";
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "EnquiryQuotationVersion_set_enquiry"
BEFORE INSERT OR UPDATE OF "quotationId", "enquiryId" ON "service_users"."EnquiryQuotationVersion"
FOR EACH ROW EXECUTE FUNCTION "service_users"."enquiry_quotation_version_set_enquiry"();


CREATE UNIQUE INDEX "EnquiryQuotationVersion_one_accepted_per_enquiry"
  ON "service_users"."EnquiryQuotationVersion" ("enquiryId") WHERE "status" = 'ACCEPTED';

ALTER TABLE "service_users"."Enquiry" ADD COLUMN "acceptedQuotationVersionId" UUID;

UPDATE "service_users"."Enquiry" e
SET "acceptedQuotationVersionId" = v."id"
FROM "service_users"."EnquiryQuotationVersion" v
WHERE v."enquiryId" = e."id" AND v."status" = 'ACCEPTED';

CREATE UNIQUE INDEX "Enquiry_acceptedQuotationVersionId_key" ON "service_users"."Enquiry" ("acceptedQuotationVersionId");

ALTER TABLE "service_users"."Enquiry"
  ADD CONSTRAINT "Enquiry_acceptedQuotationVersionId_fkey"
  FOREIGN KEY ("acceptedQuotationVersionId") REFERENCES "service_users"."EnquiryQuotationVersion"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

CREATE UNIQUE INDEX "EnquiryQuotation_one_current_per_enquiry"
  ON "service_users"."EnquiryQuotation" ("enquiryId") WHERE "isCurrent" AND "deletedAt" IS NULL;
