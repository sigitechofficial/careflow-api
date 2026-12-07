-- RP-27: invoice correction. A sent invoice is never edited in place; it is corrected by:
--  - void (only before it is sent or paid): the payer's invoice becomes VOID, with who / when / why, and its
--    visits go to the next run when nothing else on the run bills them;
--  - credit note (full or partial), numbered in its own sequence (CN-1001, …), linked to the original
--    invoice, approved through RP-37 (kind CREDIT_NOTE). An issued credit reduces the invoice's balance
--    through the same balance as payments (creditedAmount). A full credit can release the visits so the
--    next run bills them again at the corrected price (credit + re-bill);
--  - supplementary charge: a one-off agreed charge for the person and payer, billed on the next run and
--    linked to the original invoice (adjustmentOfInvoiceDocumentId);
--  - dispute: status with reason, owner, and a resolution (credit or confirmation).
-- New permissions: billing.invoices.correct (void, credit request, supplementary charge, dispute) and
-- billing.invoices.credit_approve (approve a credit note someone else asked for), given to every role that
-- holds billing.invoice_runs.manage / billing.invoice_runs.approve today.

ALTER TYPE "billing"."InvoiceRunAuditAction" ADD VALUE IF NOT EXISTS 'INVOICE_VOIDED';
ALTER TYPE "billing"."InvoiceRunAuditAction" ADD VALUE IF NOT EXISTS 'CREDIT_NOTE_ISSUED';
ALTER TYPE "billing"."InvoiceRunAuditAction" ADD VALUE IF NOT EXISTS 'INVOICE_ADJUSTED';
ALTER TYPE "billing"."InvoiceRunAuditAction" ADD VALUE IF NOT EXISTS 'INVOICE_DISPUTE';

ALTER TABLE "billing"."InvoiceDocument"
  ADD COLUMN "voidedAt" TIMESTAMP(3),
  ADD COLUMN "voidedById" UUID,
  ADD COLUMN "voidReason" TEXT,
  ADD COLUMN "disputedAt" TIMESTAMP(3),
  ADD COLUMN "disputedById" UUID,
  ADD COLUMN "disputeReason" TEXT,
  ADD COLUMN "disputeOwnerId" UUID,
  ADD COLUMN "disputeResolvedAt" TIMESTAMP(3),
  ADD COLUMN "disputeResolvedById" UUID,
  ADD COLUMN "disputeResolution" TEXT;

CREATE TABLE "billing"."CreditNoteNumberSequence" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "lastValue" INTEGER NOT NULL DEFAULT 1000,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CreditNoteNumberSequence_pkey" PRIMARY KEY ("id")
);
INSERT INTO "billing"."CreditNoteNumberSequence" ("id", "lastValue") VALUES (1, 1000) ON CONFLICT DO NOTHING;

CREATE TABLE "billing"."CreditNote" (
    "id" UUID NOT NULL,
    "invoiceDocumentId" UUID NOT NULL,
    "invoiceRunId" UUID NOT NULL,
    "serviceUserId" UUID NOT NULL,
    "creditNumber" TEXT,
    "sequenceValue" INTEGER,
    "kind" VARCHAR(10) NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "rebillVisits" BOOLEAN NOT NULL DEFAULT false,
    "status" VARCHAR(20) NOT NULL DEFAULT 'PENDING_APPROVAL',
    "approvalRequestId" UUID,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "issuedAt" TIMESTAMP(3),
    "approvedById" UUID,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CreditNote_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CreditNote_amount_positive" CHECK ("amount" > 0),
    CONSTRAINT "CreditNote_kind_check" CHECK ("kind" IN ('FULL', 'PARTIAL')),
    CONSTRAINT "CreditNote_status_check" CHECK ("status" IN ('PENDING_APPROVAL', 'ISSUED', 'REJECTED', 'WITHDRAWN')),
    CONSTRAINT "CreditNote_issued_numbered" CHECK ("status" <> 'ISSUED' OR ("creditNumber" IS NOT NULL AND "issuedAt" IS NOT NULL))
);
CREATE UNIQUE INDEX "CreditNote_creditNumber_key" ON "billing"."CreditNote"("creditNumber");
CREATE INDEX "CreditNote_invoiceDocumentId_idx" ON "billing"."CreditNote"("invoiceDocumentId");
CREATE INDEX "CreditNote_serviceUserId_idx" ON "billing"."CreditNote"("serviceUserId");
ALTER TABLE "billing"."CreditNote"
  ADD CONSTRAINT "CreditNote_invoiceDocumentId_fkey" FOREIGN KEY ("invoiceDocumentId")
  REFERENCES "billing"."InvoiceDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "billing"."ServiceUserAgreedCharge" ADD COLUMN "adjustmentOfInvoiceDocumentId" UUID;

-- An issued credit note is never changed or deleted; nothing is deleted except by the test reset.
CREATE OR REPLACE FUNCTION "billing"."protect_credit_note"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF "billing"."careflow_financial_reset_allowed"() THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CREDIT_HISTORY: a credit note is never deleted (%)', OLD."id" USING ERRCODE = 'CF001';
  END IF;
  IF OLD."status" <> 'PENDING_APPROVAL' THEN
    RAISE EXCEPTION 'CREDIT_HISTORY: a decided credit note cannot be changed (%)', OLD."id" USING ERRCODE = 'CF001';
  END IF;
  IF NEW."amount" IS DISTINCT FROM OLD."amount" OR NEW."invoiceDocumentId" IS DISTINCT FROM OLD."invoiceDocumentId" THEN
    RAISE EXCEPTION 'CREDIT_HISTORY: what was asked for cannot be changed (%)', OLD."id" USING ERRCODE = 'CF001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS "protect_credit_note" ON "billing"."CreditNote";
CREATE TRIGGER "protect_credit_note" BEFORE UPDATE OR DELETE ON "billing"."CreditNote"
  FOR EACH ROW EXECUTE FUNCTION "billing"."protect_credit_note"();

-- Credits count in the invoice balance: creditedAmount = issued credit notes; never more than the invoice's
-- total less what has been paid.
CREATE OR REPLACE FUNCTION "billing"."sync_credit_note_balance"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  credited numeric;
  t numeric;
  paid numeric;
BEGIN
  SELECT "total", "paidAmount" INTO t, paid FROM "billing"."InvoiceDocument" WHERE "id" = NEW."invoiceDocumentId" FOR UPDATE;
  SELECT COALESCE(SUM("amount"), 0) INTO credited FROM "billing"."CreditNote"
   WHERE "invoiceDocumentId" = NEW."invoiceDocumentId" AND "status" = 'ISSUED';
  IF credited + paid > t THEN
    RAISE EXCEPTION 'OVER_CREDIT: credits (%) and payments (%) would exceed the invoice total (%)', credited, paid, t USING ERRCODE = 'CF002';
  END IF;
  UPDATE "billing"."InvoiceDocument" SET "creditedAmount" = credited WHERE "id" = NEW."invoiceDocumentId";
  PERFORM "billing"."refresh_invoice_document_balance"(NEW."invoiceDocumentId");
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS "sync_credit_note_balance" ON "billing"."CreditNote";
CREATE TRIGGER "sync_credit_note_balance" AFTER INSERT OR UPDATE ON "billing"."CreditNote"
  FOR EACH ROW EXECUTE FUNCTION "billing"."sync_credit_note_balance"();

INSERT INTO "identity"."Permission" ("id", "key", "description", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid(), v.key, v.description, true, NOW(), NOW()
FROM (VALUES
  ('billing.invoices.correct', 'Correct an invoice: void before sending, ask for a credit note, add a supplementary charge, record a dispute'),
  ('billing.invoices.credit_approve', 'Approve a credit note someone else asked for (maker / checker)')
) AS v(key, description)
WHERE NOT EXISTS (SELECT 1 FROM "identity"."Permission" p WHERE p."key" = v.key);

INSERT INTO "identity"."RolePermission" ("id", "roleId", "permissionId", "createdAt")
SELECT gen_random_uuid(), rp."roleId", np."id", NOW()
FROM "identity"."RolePermission" rp
JOIN "identity"."Permission" op ON op."id" = rp."permissionId"
JOIN "identity"."Role" r ON r."id" = rp."roleId" AND r."deletedAt" IS NULL
JOIN "identity"."Permission" np ON np."key" = CASE op."key"
    WHEN 'billing.invoice_runs.manage' THEN 'billing.invoices.correct'
    WHEN 'billing.invoice_runs.approve' THEN 'billing.invoices.credit_approve'
  END
WHERE op."key" IN ('billing.invoice_runs.manage', 'billing.invoice_runs.approve')
  AND NOT EXISTS (SELECT 1 FROM "identity"."RolePermission" x WHERE x."roleId" = rp."roleId" AND x."permissionId" = np."id");
