-- RP-34: payments are allocated to one payer's invoice, not to a whole invoice run.
--
-- 1. InvoiceDocument becomes one per (run, service user, payer): funderId / payerKey (funder id, or
--    'direct' for a line with no funder), its own total (the sum of its billable lines), and a balance
--    derived from allocations: paidAmount, creditedAmount (credit notes, RP-27) and status
--    (OPEN / PART_PAID / PAID / VOID), kept by trigger.
-- 2. PaymentAllocation points at the invoice document (invoiceDocumentId; invoiceRunId stays as the
--    document's run). A payment can pay several invoices of one run (a council remittance for several
--    people); one live allocation per payment and invoice. The over-allocation trigger now checks the
--    payment and that one invoice's outstanding balance, under row locks.
-- 3. Existing documents are split per payer. A document whose run billed one payer for the person keeps
--    its number. Where one number covered several payers: on a run not yet issued, the first payer
--    (funders by id, then direct) keeps the number and the others get new numbers from the sequence; on
--    an issued run (locked, sent, paid) every payer received that number, so each payer's document is
--    numbered <number>-<n> and records issuedAsNumber = the number they received (no guessing who had it).
-- 4. Existing allocations are converted only when the invoice is certain: the run has one invoice, or the
--    payment names the funder (and person) of exactly one invoice on the run. The migration stops with a
--    list of every live allocation it cannot place, or that would take an invoice past its total.

CREATE TYPE "billing"."InvoiceDocumentStatus" AS ENUM ('OPEN', 'PART_PAID', 'PAID', 'VOID');

ALTER TABLE "billing"."InvoiceDocument"
  ADD COLUMN "funderId" UUID,
  ADD COLUMN "payerKey" TEXT,
  ADD COLUMN "total" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN "paidAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN "creditedAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN "status" "billing"."InvoiceDocumentStatus" NOT NULL DEFAULT 'OPEN',
  ADD COLUMN "issuedAsNumber" TEXT;

ALTER TABLE "billing"."PaymentAllocation" ADD COLUMN "invoiceDocumentId" UUID;

-- One invoice per (run, person, payer) from now on: the old one-per-person key goes first.
DROP INDEX IF EXISTS "billing"."InvoiceDocument_invoiceRunId_serviceUserId_key";

-- Split documents per payer.
DO $$
DECLARE
  d record;
  g record;
  n int;
  issued boolean;
  seq int;
BEGIN
  FOR d IN
    SELECT doc.*, r."status"::text AS run_status
    FROM "billing"."InvoiceDocument" doc JOIN "billing"."InvoiceRun" r ON r."id" = doc."invoiceRunId"
    ORDER BY doc."invoiceRunId", doc."sequenceValue"
  LOOP
    issued := d.run_status IN ('LOCKED', 'SENT', 'PART_PAID', 'PAID', 'DISPUTED');
    n := 0;
    FOR g IN
      SELECT l."funderId" AS funder_id, COALESCE(l."funderId"::text, 'direct') AS payer_key, SUM(l."amount") AS total
      FROM "billing"."InvoiceRunLine" l
      WHERE l."invoiceRunId" = d."invoiceRunId" AND l."serviceUserId" = d."serviceUserId" AND l."exceptionMessage" IS NULL
      GROUP BY 1, 2
      ORDER BY (l."funderId" IS NULL), 2
    LOOP
      n := n + 1;
      IF n = 1 THEN
        UPDATE "billing"."InvoiceDocument"
           SET "funderId" = g.funder_id, "payerKey" = g.payer_key, "total" = g.total
         WHERE "id" = d."id";
      ELSIF issued THEN
        INSERT INTO "billing"."InvoiceDocument"
          ("id", "invoiceRunId", "serviceUserId", "invoiceNumber", "sequenceValue", "invoiceDate", "dueDate", "paymentTerms",
           "lastSentAt", "createdAt", "updatedAt", "funderId", "payerKey", "total", "issuedAsNumber")
        VALUES (gen_random_uuid(), d."invoiceRunId", d."serviceUserId", d."invoiceNumber" || '-' || n, d."sequenceValue",
           d."invoiceDate", d."dueDate", d."paymentTerms", d."lastSentAt", NOW(), NOW(), g.funder_id, g.payer_key, g.total, d."invoiceNumber");
      ELSE
        UPDATE "billing"."InvoiceNumberSequence" SET "lastValue" = "lastValue" + 1, "updatedAt" = NOW() WHERE "id" = 1
          RETURNING "lastValue" INTO seq;
        INSERT INTO "billing"."InvoiceDocument"
          ("id", "invoiceRunId", "serviceUserId", "invoiceNumber", "sequenceValue", "invoiceDate", "dueDate", "paymentTerms",
           "createdAt", "updatedAt", "funderId", "payerKey", "total")
        VALUES (gen_random_uuid(), d."invoiceRunId", d."serviceUserId", 'INV-' || seq, seq,
           d."invoiceDate", d."dueDate", d."paymentTerms", NOW(), NOW(), g.funder_id, g.payer_key, g.total);
      END IF;
    END LOOP;
    IF n > 1 AND issued THEN
      UPDATE "billing"."InvoiceDocument" SET "issuedAsNumber" = d."invoiceNumber" WHERE "id" = d."id";
    END IF;
    IF n = 0 THEN
      UPDATE "billing"."InvoiceDocument" SET "payerKey" = 'direct', "total" = 0 WHERE "id" = d."id";
    END IF;
  END LOOP;
END $$;

ALTER TABLE "billing"."InvoiceDocument" ALTER COLUMN "payerKey" SET NOT NULL;
CREATE UNIQUE INDEX "InvoiceDocument_invoiceRunId_serviceUserId_payerKey_key"
  ON "billing"."InvoiceDocument"("invoiceRunId", "serviceUserId", "payerKey");
CREATE INDEX "InvoiceDocument_funderId_idx" ON "billing"."InvoiceDocument"("funderId");
ALTER TABLE "billing"."InvoiceDocument" ADD CONSTRAINT "InvoiceDocument_total_not_negative" CHECK ("total" >= 0);

-- Place existing allocations on one invoice each, only where certain.
DO $$
DECLARE
  a record;
  doc_id uuid;
  cnt int;
  problems text := '';
BEGIN
  FOR a IN
    SELECT pa.*, p."funderId" AS pay_funder, p."serviceUserId" AS pay_su, p."reference"
    FROM "billing"."PaymentAllocation" pa JOIN "billing"."Payment" p ON p."id" = pa."paymentId"
    ORDER BY pa."createdAt"
  LOOP
    doc_id := NULL;
    SELECT count(*) INTO cnt FROM "billing"."InvoiceDocument" WHERE "invoiceRunId" = a."invoiceRunId";
    IF cnt = 1 THEN
      SELECT "id" INTO doc_id FROM "billing"."InvoiceDocument" WHERE "invoiceRunId" = a."invoiceRunId";
    ELSIF a.pay_funder IS NOT NULL THEN
      SELECT count(*), min("id"::text)::uuid INTO cnt, doc_id FROM "billing"."InvoiceDocument"
       WHERE "invoiceRunId" = a."invoiceRunId" AND "funderId" = a.pay_funder
         AND (a.pay_su IS NULL OR "serviceUserId" = a.pay_su);
      IF cnt <> 1 THEN doc_id := NULL; END IF;
    END IF;
    -- A reversed allocation is history and is left as it was (it no longer counts against any invoice).
    IF a."reversedAt" IS NOT NULL THEN
      CONTINUE;
    END IF;
    IF doc_id IS NOT NULL THEN
      UPDATE "billing"."PaymentAllocation" SET "invoiceDocumentId" = doc_id WHERE "id" = a."id";
    ELSE
      problems := problems || format(' allocation %s (payment %s "%s", %s, run %s): no single invoice can be named;',
        a."id", a."paymentId", a."reference", a."amount", a."invoiceRunId");
    END IF;
  END LOOP;

  FOR a IN
    SELECT d."id", d."invoiceNumber", d."total", SUM(pa."amount") AS allocated, string_agg(pa."id"::text || ' (' || pa."amount" || ')', ', ') AS allocs
    FROM "billing"."InvoiceDocument" d
    JOIN "billing"."PaymentAllocation" pa ON pa."invoiceDocumentId" = d."id" AND pa."reversedAt" IS NULL
    GROUP BY d."id", d."invoiceNumber", d."total"
    HAVING SUM(pa."amount") > d."total"
  LOOP
    problems := problems || format(' invoice %s (%s) total %s but allocations %s add up to %s;', a."invoiceNumber", a."id", a."total", a.allocs, a.allocated);
  END LOOP;

  IF problems <> '' THEN
    RAISE EXCEPTION 'RP-34: payment allocations cannot be moved to single invoices without guessing. Reverse these allocations (POST /billing/payments/:id/allocations/:allocationId/reverse) and allocate them again per invoice after the migration, then migrate: %', problems;
  END IF;
END $$;

ALTER TABLE "billing"."PaymentAllocation"
  ADD CONSTRAINT "PaymentAllocation_invoiceDocumentId_fkey" FOREIGN KEY ("invoiceDocumentId")
    REFERENCES "billing"."InvoiceDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "PaymentAllocation_live_has_invoice" CHECK ("reversedAt" IS NOT NULL OR "invoiceDocumentId" IS NOT NULL);
CREATE INDEX "PaymentAllocation_invoiceDocumentId_idx" ON "billing"."PaymentAllocation"("invoiceDocumentId");
DROP INDEX IF EXISTS "billing"."PaymentAllocation_live_payment_invoice_run";
CREATE UNIQUE INDEX "PaymentAllocation_live_payment_invoice"
  ON "billing"."PaymentAllocation"("paymentId", "invoiceDocumentId") WHERE "reversedAt" IS NULL;

-- The over-allocation guard now checks the payment and the one invoice.
CREATE OR REPLACE FUNCTION "billing"."guard_payment_allocation"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  pay_amount numeric;
  pay_status text;
  doc_total numeric;
  doc_credited numeric;
  doc_run uuid;
  doc_status text;
  allocated numeric;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT "billing"."careflow_financial_reset_allowed"() THEN
      RAISE EXCEPTION 'ALLOCATION_HISTORY: a payment allocation is never deleted; reverse it instead (%)', OLD."id" USING ERRCODE = 'CF001';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW."paymentId" IS DISTINCT FROM OLD."paymentId" OR NEW."invoiceRunId" IS DISTINCT FROM OLD."invoiceRunId"
       OR NEW."amount" IS DISTINCT FROM OLD."amount" OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
       OR (OLD."invoiceDocumentId" IS NOT NULL AND NEW."invoiceDocumentId" IS DISTINCT FROM OLD."invoiceDocumentId") THEN
      RAISE EXCEPTION 'ALLOCATION_HISTORY: an allocation cannot be changed; reverse it and allocate again (%)', OLD."id" USING ERRCODE = 'CF001';
    END IF;
    IF OLD."reversedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'ALLOCATION_HISTORY: a reversed allocation cannot be changed (%)', OLD."id" USING ERRCODE = 'CF001';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."invoiceDocumentId" IS NULL THEN
    RAISE EXCEPTION 'OVER_ALLOCATION: an allocation names one invoice' USING ERRCODE = 'CF002';
  END IF;
  SELECT "amount", "recordStatus"::text INTO pay_amount, pay_status FROM "billing"."Payment" WHERE "id" = NEW."paymentId" FOR UPDATE;
  SELECT "total", "creditedAmount", "invoiceRunId", "status"::text INTO doc_total, doc_credited, doc_run, doc_status
    FROM "billing"."InvoiceDocument" WHERE "id" = NEW."invoiceDocumentId" FOR UPDATE;
  IF doc_run IS DISTINCT FROM NEW."invoiceRunId" THEN
    RAISE EXCEPTION 'OVER_ALLOCATION: the invoice belongs to another invoice run' USING ERRCODE = 'CF002';
  END IF;
  IF doc_status = 'VOID' THEN
    RAISE EXCEPTION 'OVER_ALLOCATION: the invoice is void' USING ERRCODE = 'CF002';
  END IF;
  IF pay_status IS DISTINCT FROM 'RECEIVED' THEN
    RAISE EXCEPTION 'OVER_ALLOCATION: only a received payment can be allocated' USING ERRCODE = 'CF002';
  END IF;
  SELECT COALESCE(SUM("amount"), 0) INTO allocated FROM "billing"."PaymentAllocation"
   WHERE "paymentId" = NEW."paymentId" AND "reversedAt" IS NULL;
  IF allocated + NEW."amount" > pay_amount THEN
    RAISE EXCEPTION 'OVER_ALLOCATION: the payment has % left to allocate', (pay_amount - allocated) USING ERRCODE = 'CF002';
  END IF;
  SELECT COALESCE(SUM("amount"), 0) INTO allocated FROM "billing"."PaymentAllocation"
   WHERE "invoiceDocumentId" = NEW."invoiceDocumentId" AND "reversedAt" IS NULL;
  IF allocated + NEW."amount" > doc_total - doc_credited THEN
    RAISE EXCEPTION 'OVER_ALLOCATION: the invoice has % outstanding', (doc_total - doc_credited - allocated) USING ERRCODE = 'CF002';
  END IF;
  RETURN NEW;
END $$;

-- The invoice's paid amount and status follow its live allocations (and credits, RP-27).
CREATE OR REPLACE FUNCTION "billing"."refresh_invoice_document_balance"(doc uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  paid numeric;
  t numeric;
  credited numeric;
  st text;
BEGIN
  IF doc IS NULL THEN RETURN; END IF;
  SELECT COALESCE(SUM("amount"), 0) INTO paid FROM "billing"."PaymentAllocation" WHERE "invoiceDocumentId" = doc AND "reversedAt" IS NULL;
  SELECT "total", "creditedAmount", "status"::text INTO t, credited, st FROM "billing"."InvoiceDocument" WHERE "id" = doc;
  IF st = 'VOID' THEN
    UPDATE "billing"."InvoiceDocument" SET "paidAmount" = paid WHERE "id" = doc;
    RETURN;
  END IF;
  UPDATE "billing"."InvoiceDocument"
     SET "paidAmount" = paid,
         "status" = (CASE WHEN t - credited - paid <= 0 AND (paid > 0 OR credited > 0) THEN 'PAID'
                          WHEN paid > 0 THEN 'PART_PAID' ELSE 'OPEN' END)::"billing"."InvoiceDocumentStatus"
   WHERE "id" = doc;
END $$;

CREATE OR REPLACE FUNCTION "billing"."sync_invoice_document_balance"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN PERFORM "billing"."refresh_invoice_document_balance"(OLD."invoiceDocumentId"); END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN PERFORM "billing"."refresh_invoice_document_balance"(NEW."invoiceDocumentId"); END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS "sync_invoice_document_balance" ON "billing"."PaymentAllocation";
CREATE TRIGGER "sync_invoice_document_balance"
  AFTER INSERT OR UPDATE OR DELETE ON "billing"."PaymentAllocation"
  FOR EACH ROW EXECUTE FUNCTION "billing"."sync_invoice_document_balance"();

SELECT "billing"."refresh_invoice_document_balance"(d."id") FROM "billing"."InvoiceDocument" d;
