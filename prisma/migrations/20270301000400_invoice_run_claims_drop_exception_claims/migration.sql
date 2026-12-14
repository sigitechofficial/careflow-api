-- RP-22/RP-23 follow-up: step 2 of 20270301000100_invoice_run_claims claimed visits and
-- cancellations from any run line, including exception lines, which must never claim (RP-23).
-- Drop those claims on runs not yet locked: a claim whose visit or cancellation has no line without
-- an exception on that run. Locked and later runs are left alone (their claims are what was issued).

DELETE FROM "billing"."InvoiceRunClaim" c
USING "billing"."InvoiceRun" r
WHERE c."invoiceRunId" = r."id"
  AND r."status" IN ('DRAFT', 'CALCULATING', 'EXCEPTION_FOUND', 'READY_FOR_REVIEW', 'APPROVED')
  AND c."kind" IN ('VISIT', 'LATE_CANCELLATION')
  AND NOT EXISTS (
    SELECT 1
    FROM "billing"."InvoiceRunLine" l
    WHERE l."invoiceRunId" = c."invoiceRunId"
      AND l."exceptionMessage" IS NULL
      AND (
        (c."visitReconciliationId" IS NOT NULL AND l."visitReconciliationId" = c."visitReconciliationId")
        OR (c."scheduledJobCancellationId" IS NOT NULL AND l."scheduledJobCancellationId" = c."scheduledJobCancellationId")
      )
  );

-- A visit charge-locked by a run that does not bill it (freed above, on an approved run) is
-- released, so the next run can bill it. Runs after this migration only lock what they claim.
UPDATE "billing"."VisitReconciliation" vr
SET "chargeLockedByInvoiceRunId" = NULL, "chargeLockedAt" = NULL
WHERE vr."chargeLockedByInvoiceRunId" IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM "billing"."InvoiceRunClaim" c
    WHERE c."visitReconciliationId" = vr."id" AND c."invoiceRunId" = vr."chargeLockedByInvoiceRunId"
  );
