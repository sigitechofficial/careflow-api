-- RP-18: the funding line in force on the visit's local day when its charge was priced.

ALTER TABLE "billing"."VisitReconciliation" ADD COLUMN "serviceUserFundingId" UUID;
CREATE INDEX "VisitReconciliation_serviceUserFundingId_idx" ON "billing"."VisitReconciliation"("serviceUserFundingId");
ALTER TABLE "billing"."VisitReconciliation" ADD CONSTRAINT "VisitReconciliation_serviceUserFundingId_fkey"
  FOREIGN KEY ("serviceUserFundingId") REFERENCES "service_users"."ServiceUserFunding"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The priced funding line is part of the invoiced charge: the charge-lock guard (as redefined in
-- 20270301000500_charge_lock_release_guard) now also refuses changing it on a locked visit.
CREATE OR REPLACE FUNCTION "billing"."visit_reconciliation_charge_lock_guard"() RETURNS trigger AS $$
BEGIN
  IF OLD."chargeLockedByInvoiceRunId" IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW."chargeLockedByInvoiceRunId" IS DISTINCT FROM OLD."chargeLockedByInvoiceRunId"
     AND EXISTS (SELECT 1 FROM "billing"."InvoiceRun" r WHERE r."id" = OLD."chargeLockedByInvoiceRunId")
     AND NOT (
       NEW."chargeLockedByInvoiceRunId" IS NULL
       AND coalesce(current_setting('careflow.charge_lock_release', true), '') = OLD."chargeLockedByInvoiceRunId"::text
       AND NOT EXISTS (
         SELECT 1 FROM "billing"."InvoiceRunClaim" c
         WHERE c."visitReconciliationId" = OLD."id" AND c."invoiceRunId" = OLD."chargeLockedByInvoiceRunId"
       )
     ) THEN
    RAISE EXCEPTION 'CHARGE_LOCKED: visit reconciliation % is on approved invoice run %; its charge lock cannot be released while that run exists',
      OLD."id", OLD."chargeLockedByInvoiceRunId"
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW."billableMinutes" IS DISTINCT FROM OLD."billableMinutes"
     OR NEW."billableAmount" IS DISTINCT FROM OLD."billableAmount"
     OR NEW."approvedBillStart" IS DISTINCT FROM OLD."approvedBillStart"
     OR NEW."approvedBillEnd" IS DISTINCT FROM OLD."approvedBillEnd"
     OR NEW."chargeCardId" IS DISTINCT FROM OLD."chargeCardId"
     OR NEW."chargeCardSource" IS DISTINCT FROM OLD."chargeCardSource"
     OR NEW."overrunBillBasis" IS DISTINCT FROM OLD."overrunBillBasis"
     OR NEW."currency" IS DISTINCT FROM OLD."currency"
     OR NEW."serviceUserFundingId" IS DISTINCT FROM OLD."serviceUserFundingId"
     OR (NEW."status" IS DISTINCT FROM OLD."status"
         AND NEW."status" NOT IN ('APPROVED_FOR_INVOICE', 'APPROVED_FOR_BOTH', 'LOCKED')) THEN
    RAISE EXCEPTION 'CHARGE_LOCKED: visit reconciliation % is on approved invoice run %; its charge cannot change',
      OLD."id", OLD."chargeLockedByInvoiceRunId"
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
