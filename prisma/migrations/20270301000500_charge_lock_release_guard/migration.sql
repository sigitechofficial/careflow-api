-- RP-24 follow-up: the charge lock could be bypassed by clearing chargeLockedByInvoiceRunId in the
-- same UPDATE that changes the charge (the guard only checked rows whose new lock was still set).
-- Now, on a locked row:
--   * the charge columns and charge-approved status may never change, whatever the new lock is;
--   * the lock may be cleared or moved only when the invoice run it names no longer exists (the
--     ON DELETE SET NULL path; deleting runs is a test reset only), or through the release path:
--     the transaction sets careflow.charge_lock_release to that run's id and the run does not bill
--     the visit (no claim). Used when a run gives up a visit it never invoiced (an exception line).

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
     OR (NEW."status" IS DISTINCT FROM OLD."status"
         AND NEW."status" NOT IN ('APPROVED_FOR_INVOICE', 'APPROVED_FOR_BOTH', 'LOCKED')) THEN
    RAISE EXCEPTION 'CHARGE_LOCKED: visit reconciliation % is on approved invoice run %; its charge cannot change',
      OLD."id", OLD."chargeLockedByInvoiceRunId"
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
