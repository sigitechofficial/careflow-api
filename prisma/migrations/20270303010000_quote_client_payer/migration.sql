-- RP-19 follow-up: the paying person / family for a quote's client share (invoice contact).
-- Never taken from the enquiry contact (on a referral that is the referring professional).
-- Additive only: nullable columns on the quotation version.
ALTER TABLE "service_users"."EnquiryQuotationVersion"
  ADD COLUMN "clientPayerName" TEXT,
  ADD COLUMN "clientPayerRelationship" TEXT,
  ADD COLUMN "clientPayerEmail" TEXT,
  ADD COLUMN "clientPayerPhone" TEXT,
  ADD COLUMN "clientPayerAddressLine1" TEXT,
  ADD COLUMN "clientPayerAddressLine2" TEXT,
  ADD COLUMN "clientPayerTown" TEXT,
  ADD COLUMN "clientPayerPostcode" TEXT;
