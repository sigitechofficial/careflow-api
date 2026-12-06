-- RP-56: a referring professional is never the person's family or next of kin.
-- Contacts get an explicit professional flag with organisation, role and reference, and remember the
-- enquiry they came from. Existing data is corrected:
--   * GP and social worker contacts are professionals;
--   * a contact carried over from a REFERRAL enquiry ("From enquiry <ref>" note, the enquiry's contact
--     name) is the referrer: marked professional, given the referral's organisation, role and
--     reference, and no longer the person's primary contact.

ALTER TABLE "service_users"."ServiceUserContact"
  ADD COLUMN "isProfessional" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "organisation" TEXT,
  ADD COLUMN "role" TEXT,
  ADD COLUMN "professionalReference" TEXT,
  ADD COLUMN "sourceEnquiryId" UUID;

CREATE INDEX "ServiceUserContact_sourceEnquiryId_idx" ON "service_users"."ServiceUserContact"("sourceEnquiryId");

UPDATE "service_users"."ServiceUserContact" c
SET "isProfessional" = true
FROM "service_users"."RelationshipType" r
WHERE r."id" = c."relationshipTypeId" AND r."code" IN ('GP', 'SOCIAL_WORKER');

UPDATE "service_users"."ServiceUserContact" c
SET "isProfessional" = true,
    "isPrimary" = false,
    "organisation" = COALESCE(c."organisation", e."referringOrganisation"),
    "role" = COALESCE(c."role", e."referrerRole", e."contactRelationship"),
    "professionalReference" = COALESCE(c."professionalReference", e."referralReference"),
    "sourceEnquiryId" = e."id"
FROM "service_users"."Enquiry" e
WHERE e."kind" = 'REFERRAL'
  AND e."convertedServiceUserId" = c."serviceUserId"
  AND c."notes" LIKE 'From enquiry ' || e."referenceNumber" || '%'
  AND lower(trim(concat_ws(' ', c."firstName", c."lastName"))) = lower(trim(e."contactName"));

UPDATE "service_users"."ServiceUserContact" c
SET "sourceEnquiryId" = e."id"
FROM "service_users"."Enquiry" e
WHERE c."sourceEnquiryId" IS NULL
  AND e."convertedServiceUserId" = c."serviceUserId"
  AND c."notes" LIKE 'From enquiry ' || e."referenceNumber" || '%';
