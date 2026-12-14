-- RP-19 (remainder): invoice runs bill the charges agreed with the client (ServiceUserAgreedCharge: set-up
-- fee, mileage, other extras, discounts). Additive only.
--  * InvoiceRunLineType AGREED_CHARGE; a line names the charge and the occurrence it bills.
--  * InvoiceRunClaimKind AGREED_CHARGE; a claim per occurrence (claimKey AGREED_CHARGE:<id>:<date>) so the
--    unique claimKey makes billing an occurrence twice impossible, whatever runs at the same time.
--  * ServiceUserAgreedCharge.invoiceRunId gets its foreign key (the run that billed a one-off).

ALTER TYPE "billing"."InvoiceRunLineType" ADD VALUE IF NOT EXISTS 'AGREED_CHARGE';
ALTER TYPE "billing"."InvoiceRunClaimKind" ADD VALUE IF NOT EXISTS 'AGREED_CHARGE';

ALTER TABLE "billing"."InvoiceRunLine"
  ADD COLUMN "agreedChargeId" UUID,
  ADD COLUMN "agreedChargeOccurrence" DATE;

ALTER TABLE "billing"."InvoiceRunClaim"
  ADD COLUMN "agreedChargeId" UUID;

CREATE INDEX "InvoiceRunLine_agreedChargeId_idx" ON "billing"."InvoiceRunLine"("agreedChargeId");
CREATE UNIQUE INDEX "InvoiceRunLine_agreed_charge_occurrence_key"
  ON "billing"."InvoiceRunLine"("invoiceRunId", "agreedChargeId", "agreedChargeOccurrence", "serviceUserFundingId");
CREATE INDEX "InvoiceRunClaim_agreedChargeId_idx" ON "billing"."InvoiceRunClaim"("agreedChargeId");

ALTER TABLE "billing"."InvoiceRunLine"
  ADD CONSTRAINT "InvoiceRunLine_agreedChargeId_fkey" FOREIGN KEY ("agreedChargeId")
  REFERENCES "billing"."ServiceUserAgreedCharge"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "billing"."InvoiceRunClaim"
  ADD CONSTRAINT "InvoiceRunClaim_agreedChargeId_fkey" FOREIGN KEY ("agreedChargeId")
  REFERENCES "billing"."ServiceUserAgreedCharge"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A one-off's invoiceRunId was never written before this change; clear any stray value so the key holds.
UPDATE "billing"."ServiceUserAgreedCharge" c SET "invoiceRunId" = NULL
WHERE c."invoiceRunId" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "billing"."InvoiceRun" r WHERE r."id" = c."invoiceRunId");

ALTER TABLE "billing"."ServiceUserAgreedCharge"
  ADD CONSTRAINT "ServiceUserAgreedCharge_invoiceRunId_fkey" FOREIGN KEY ("invoiceRunId")
  REFERENCES "billing"."InvoiceRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;
