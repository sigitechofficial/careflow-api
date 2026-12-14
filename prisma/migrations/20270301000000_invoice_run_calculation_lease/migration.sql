-- RP-25: invoice run calculation lease, previous status and last error, so a calculation that fails
-- or stops never leaves a run in CALCULATING.

-- AlterEnum
ALTER TYPE "billing"."InvoiceRunAuditAction" ADD VALUE 'CALCULATION_FAILED';

-- AlterTable
ALTER TABLE "billing"."InvoiceRun"
  ADD COLUMN "calculationToken" UUID,
  ADD COLUMN "calculationStartedAt" TIMESTAMP(3),
  ADD COLUMN "calculationLeaseExpiresAt" TIMESTAMP(3),
  ADD COLUMN "calculationPreviousStatus" "billing"."InvoiceRunStatus",
  ADD COLUMN "lastCalculationError" TEXT,
  ADD COLUMN "lastCalculationErrorAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "InvoiceRun_status_calculationLeaseExpiresAt_idx" ON "billing"."InvoiceRun"("status", "calculationLeaseExpiresAt");

-- Runs already stuck in CALCULATING before this change (no lease, no record of what they were):
-- give them an expired lease and DRAFT as the status to return to, so the recovery job releases them
-- and records why. DRAFT is the safe choice: the run must be calculated again before approval.
UPDATE "billing"."InvoiceRun"
SET "calculationLeaseExpiresAt" = now() - interval '1 second',
    "calculationPreviousStatus" = 'DRAFT'
WHERE "status" = 'CALCULATING';
