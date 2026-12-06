-- RP-24: once an invoice run is approved, the charge of each visit it bills is frozen.

-- AlterTable
ALTER TABLE "billing"."VisitReconciliation"
  ADD COLUMN "chargeLockedByInvoiceRunId" UUID,
  ADD COLUMN "chargeLockedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "VisitReconciliation_chargeLockedByInvoiceRunId_idx" ON "billing"."VisitReconciliation"("chargeLockedByInvoiceRunId");

-- AddForeignKey (a deleted run - test reset only - releases its visits)
ALTER TABLE "billing"."VisitReconciliation" ADD CONSTRAINT "VisitReconciliation_chargeLockedByInvoiceRunId_fkey"
  FOREIGN KEY ("chargeLockedByInvoiceRunId") REFERENCES "billing"."InvoiceRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill: visits claimed by runs already approved or later.
UPDATE "billing"."VisitReconciliation" vr
SET "chargeLockedByInvoiceRunId" = c."invoiceRunId",
    "chargeLockedAt" = COALESCE(r."approvedAt", r."lockedAt", now())
FROM "billing"."InvoiceRunClaim" c
JOIN "billing"."InvoiceRun" r ON r."id" = c."invoiceRunId"
WHERE c."visitReconciliationId" = vr."id"
  AND r."status" IN ('APPROVED', 'LOCKED', 'SENT', 'PART_PAID', 'PAID', 'DISPUTED');

-- Backstop for every code path: while a visit's charge is locked, its charge columns cannot change
-- and its status cannot leave the charge-approved statuses. Releasing the lock itself (the run being
-- deleted, test reset only) is allowed.
CREATE OR REPLACE FUNCTION "billing"."visit_reconciliation_charge_lock_guard"() RETURNS trigger AS $$
BEGIN
  IF OLD."chargeLockedByInvoiceRunId" IS NOT NULL AND NEW."chargeLockedByInvoiceRunId" IS NOT NULL THEN
    IF NEW."billableMinutes" IS DISTINCT FROM OLD."billableMinutes"
       OR NEW."billableAmount" IS DISTINCT FROM OLD."billableAmount"
       OR NEW."approvedBillStart" IS DISTINCT FROM OLD."approvedBillStart"
       OR NEW."approvedBillEnd" IS DISTINCT FROM OLD."approvedBillEnd"
       OR NEW."chargeCardId" IS DISTINCT FROM OLD."chargeCardId"
       OR NEW."chargeCardSource" IS DISTINCT FROM OLD."chargeCardSource"
       OR NEW."overrunBillBasis" IS DISTINCT FROM OLD."overrunBillBasis"
       OR NEW."currency" IS DISTINCT FROM OLD."currency"
       OR (NEW."status" IS DISTINCT FROM OLD."status"
           AND NEW."status" NOT IN ('APPROVED_FOR_INVOICE', 'APPROVED_FOR_BOTH', 'LOCKED')) THEN
      RAISE EXCEPTION 'CHARGE_LOCKED: visit reconciliation % is on approved invoice run %; its charge cannot change',
        OLD."id", OLD."chargeLockedByInvoiceRunId"
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "visit_reconciliation_charge_lock_guard"
BEFORE UPDATE ON "billing"."VisitReconciliation"
FOR EACH ROW EXECUTE FUNCTION "billing"."visit_reconciliation_charge_lock_guard"();
