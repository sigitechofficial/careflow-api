-- RP-19: carry an accepted quotation's payers, frozen rates and extras into billing on conversion.
-- RP-29: the carry-over records the invoice frequency set on the service user.
-- Additive only: new nullable columns, two new tables, three enums. No existing row changes.

-- CreateEnum
CREATE TYPE "billing"."AgreedChargeKind" AS ENUM ('SETUP_FEE', 'MILEAGE', 'DISCOUNT', 'OTHER');

-- CreateEnum
CREATE TYPE "billing"."AgreedChargeFrequency" AS ENUM ('ONE_OFF', 'WEEKLY', 'MONTHLY');

-- CreateEnum
CREATE TYPE "billing"."AgreedChargeStatus" AS ENUM ('ACTIVE', 'INVOICED', 'CANCELLED');

-- A service-user charge card built from one accepted quotation version (one card per version).
ALTER TABLE "billing"."ChargeCard" ADD COLUMN "sourceQuotationVersionId" UUID;

-- The person / family payer account made for a private client (one per service user).
ALTER TABLE "service_users"."Funder" ADD COLUMN "privateClientServiceUserId" UUID;

-- Funding lines carried from a quotation version, one per payer on it.
ALTER TABLE "service_users"."ServiceUserFunding" ADD COLUMN "sourceQuotationPayerKey" TEXT,
ADD COLUMN "sourceQuotationVersionId" UUID;

-- CreateTable
CREATE TABLE "billing"."ServiceUserAgreedCharge" (
    "id" UUID NOT NULL,
    "serviceUserId" UUID NOT NULL,
    "serviceUserFundingId" UUID,
    "kind" "billing"."AgreedChargeKind" NOT NULL,
    "description" TEXT NOT NULL,
    "frequency" "billing"."AgreedChargeFrequency" NOT NULL,
    "amount" DECIMAL(12,2),
    "percent" DECIMAL(7,4),
    "quantity" DECIMAL(10,2),
    "unitAmount" DECIMAL(12,4),
    "effectiveFrom" DATE NOT NULL,
    "effectiveTo" DATE,
    "status" "billing"."AgreedChargeStatus" NOT NULL DEFAULT 'ACTIVE',
    "invoicedAt" TIMESTAMP(3),
    "invoiceRunId" UUID,
    "sourceQuotationVersionId" UUID,
    "sourceQuotationExtraId" UUID,
    "notes" TEXT,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "ServiceUserAgreedCharge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing"."QuoteBillingCarryOver" (
    "id" UUID NOT NULL,
    "serviceUserId" UUID NOT NULL,
    "quotationVersionId" UUID NOT NULL,
    "enquiryId" UUID NOT NULL,
    "chargeCardId" UUID,
    "invoiceBillingFrequency" "billing"."BillingFrequency" NOT NULL,
    "summary" JSONB NOT NULL,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "QuoteBillingCarryOver_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ServiceUserAgreedCharge_sourceQuotationExtraId_key" ON "billing"."ServiceUserAgreedCharge"("sourceQuotationExtraId");

-- CreateIndex
CREATE INDEX "ServiceUserAgreedCharge_serviceUserId_status_idx" ON "billing"."ServiceUserAgreedCharge"("serviceUserId", "status");

-- CreateIndex
CREATE INDEX "ServiceUserAgreedCharge_serviceUserFundingId_idx" ON "billing"."ServiceUserAgreedCharge"("serviceUserFundingId");

-- CreateIndex
CREATE INDEX "ServiceUserAgreedCharge_sourceQuotationVersionId_idx" ON "billing"."ServiceUserAgreedCharge"("sourceQuotationVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "QuoteBillingCarryOver_quotationVersionId_key" ON "billing"."QuoteBillingCarryOver"("quotationVersionId");

-- CreateIndex
CREATE INDEX "QuoteBillingCarryOver_serviceUserId_idx" ON "billing"."QuoteBillingCarryOver"("serviceUserId");

-- CreateIndex
CREATE UNIQUE INDEX "ChargeCard_sourceQuotationVersionId_key" ON "billing"."ChargeCard"("sourceQuotationVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "Funder_privateClientServiceUserId_key" ON "service_users"."Funder"("privateClientServiceUserId");

-- CreateIndex
CREATE UNIQUE INDEX "ServiceUserFunding_sourceQuotationVersionId_sourceQuotation_key" ON "service_users"."ServiceUserFunding"("sourceQuotationVersionId", "sourceQuotationPayerKey");

-- AddForeignKey
ALTER TABLE "service_users"."Funder" ADD CONSTRAINT "Funder_privateClientServiceUserId_fkey" FOREIGN KEY ("privateClientServiceUserId") REFERENCES "service_users"."ServiceUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_users"."ServiceUserFunding" ADD CONSTRAINT "ServiceUserFunding_sourceQuotationVersionId_fkey" FOREIGN KEY ("sourceQuotationVersionId") REFERENCES "service_users"."EnquiryQuotationVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing"."ChargeCard" ADD CONSTRAINT "ChargeCard_sourceQuotationVersionId_fkey" FOREIGN KEY ("sourceQuotationVersionId") REFERENCES "service_users"."EnquiryQuotationVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing"."ServiceUserAgreedCharge" ADD CONSTRAINT "ServiceUserAgreedCharge_serviceUserId_fkey" FOREIGN KEY ("serviceUserId") REFERENCES "service_users"."ServiceUser"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing"."ServiceUserAgreedCharge" ADD CONSTRAINT "ServiceUserAgreedCharge_serviceUserFundingId_fkey" FOREIGN KEY ("serviceUserFundingId") REFERENCES "service_users"."ServiceUserFunding"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing"."ServiceUserAgreedCharge" ADD CONSTRAINT "ServiceUserAgreedCharge_sourceQuotationVersionId_fkey" FOREIGN KEY ("sourceQuotationVersionId") REFERENCES "service_users"."EnquiryQuotationVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing"."ServiceUserAgreedCharge" ADD CONSTRAINT "ServiceUserAgreedCharge_sourceQuotationExtraId_fkey" FOREIGN KEY ("sourceQuotationExtraId") REFERENCES "service_users"."EnquiryQuotationExtra"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing"."QuoteBillingCarryOver" ADD CONSTRAINT "QuoteBillingCarryOver_serviceUserId_fkey" FOREIGN KEY ("serviceUserId") REFERENCES "service_users"."ServiceUser"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing"."QuoteBillingCarryOver" ADD CONSTRAINT "QuoteBillingCarryOver_quotationVersionId_fkey" FOREIGN KEY ("quotationVersionId") REFERENCES "service_users"."EnquiryQuotationVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
