-- Funding-type reconciliation: why the client pays when the enquiry's funding type is council / NHS /
-- direct payment but the quote has no such payer (recorded by someone who can approve funding).
-- Additive only: nullable columns on the quotation version.
ALTER TABLE "service_users"."EnquiryQuotationVersion"
  ADD COLUMN IF NOT EXISTS "clientPaysReason" TEXT,
  ADD COLUMN IF NOT EXISTS "clientPaysReasonById" UUID,
  ADD COLUMN IF NOT EXISTS "clientPaysReasonAt" TIMESTAMP(3);
