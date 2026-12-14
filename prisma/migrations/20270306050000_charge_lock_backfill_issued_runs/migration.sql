-- RP-24 follow-up (JRY-100, found again in batch 5): visits billed on a run that is approved or later
-- but approved by code older than the charge lock (after the first backfill of 20270301000300) have
-- includedInInvoiceRunId / a claim, yet no chargeLockedByInvoiceRunId, so their charge could still be
-- edited (PATCH of the bill window returned 200 on PAID INV-1002). Lock them now, exactly as approval does:
-- the run that claims (or included) the visit. Setting a lock on an unlocked row is allowed by the guard.
-- No guessing: a visit is locked only to the run that already bills it.

UPDATE "billing"."VisitReconciliation" vr
   SET "chargeLockedByInvoiceRunId" = c."invoiceRunId",
       "chargeLockedAt" = COALESCE(r."approvedAt", r."lockedAt", NOW())
  FROM "billing"."InvoiceRunClaim" c
  JOIN "billing"."InvoiceRun" r ON r."id" = c."invoiceRunId"
 WHERE c."visitReconciliationId" = vr."id"
   AND vr."chargeLockedByInvoiceRunId" IS NULL
   AND r."status"::text IN ('APPROVED', 'LOCKED', 'SENT', 'PART_PAID', 'PAID', 'DISPUTED');

UPDATE "billing"."VisitReconciliation" vr
   SET "chargeLockedByInvoiceRunId" = vr."includedInInvoiceRunId",
       "chargeLockedAt" = COALESCE(r."approvedAt", r."lockedAt", NOW())
  FROM "billing"."InvoiceRun" r
 WHERE r."id" = vr."includedInInvoiceRunId"
   AND vr."chargeLockedByInvoiceRunId" IS NULL
   AND r."status"::text IN ('APPROVED', 'LOCKED', 'SENT', 'PART_PAID', 'PAID', 'DISPUTED');
