-- A4b: "this person's referral is already in our system" -> Add to this referral, and merging
-- duplicate open enquiries.
--
-- * A merged enquiry is closed as LOST with the new reason MERGED and points at the enquiry it was
--   merged into. It is never deleted. Reports count MERGED apart from genuine losses.
-- * A further referral is another referral for someone whose enquiry is already open, kept on that
--   enquiry instead of opening a second one (or the details of an enquiry merged into it).

ALTER TYPE "service_users"."EnquiryLostReason" ADD VALUE IF NOT EXISTS 'MERGED';

ALTER TABLE "service_users"."Enquiry"
  ADD COLUMN "mergedIntoEnquiryId" UUID,
  ADD COLUMN "mergedAt" TIMESTAMP(3),
  ADD COLUMN "mergedById" UUID;

ALTER TABLE "service_users"."Enquiry"
  ADD CONSTRAINT "Enquiry_mergedIntoEnquiryId_fkey" FOREIGN KEY ("mergedIntoEnquiryId")
  REFERENCES "service_users"."Enquiry"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "Enquiry_mergedIntoEnquiryId_idx" ON "service_users"."Enquiry"("mergedIntoEnquiryId");

CREATE TABLE "service_users"."EnquiryFurtherReferral" (
  "id" UUID NOT NULL,
  "enquiryId" UUID NOT NULL,
  "kind" "service_users"."EnquiryKind" NOT NULL DEFAULT 'REFERRAL',
  "source" "service_users"."EnquirySource" NOT NULL DEFAULT 'OTHER',
  "referringOrganisation" TEXT,
  "referrerRole" TEXT,
  "referralReference" TEXT,
  "referralDate" TIMESTAMP(3),
  "contactName" TEXT,
  "contactRelationship" TEXT,
  "contactPhone" TEXT,
  "contactEmail" TEXT,
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reason" TEXT,
  "hoursPerWeek" DOUBLE PRECISION,
  "visitsPerDay" INTEGER,
  "requestedStartDate" TIMESTAMP(3),
  "notes" TEXT,
  "referralEmailId" UUID,
  "mergedFromEnquiryId" UUID,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EnquiryFurtherReferral_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EnquiryFurtherReferral_referralEmailId_key" ON "service_users"."EnquiryFurtherReferral"("referralEmailId");
CREATE INDEX "EnquiryFurtherReferral_enquiryId_idx" ON "service_users"."EnquiryFurtherReferral"("enquiryId");

ALTER TABLE "service_users"."EnquiryFurtherReferral"
  ADD CONSTRAINT "EnquiryFurtherReferral_enquiryId_fkey" FOREIGN KEY ("enquiryId")
  REFERENCES "service_users"."Enquiry"("id") ON DELETE CASCADE ON UPDATE CASCADE;
