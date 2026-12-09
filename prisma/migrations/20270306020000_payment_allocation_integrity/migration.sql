-- RP-35: payment allocation correctness.
--
-- 1. An allocation is never deleted: removing one is a reversal (reversedAt / reversedById / reason),
--    audited; only a test reset (careflow.allow_financial_reset) can delete rows.
-- 2. The database refuses an allocation that would take a payment past its amount, or an invoice past
--    its total, whatever runs at the same time: the trigger locks the payment and the invoice run rows
--    (FOR UPDATE) and re-adds the live allocations before every insert. Amounts are positive.
-- 3. Payment.matchedAmount and matchStatus are derived: kept equal to SUM(live allocations) by trigger.
-- 4. The legacy enquiry quote amounts (Enquiry.quoteWeeklyAmount / quoteHourlyRate) move from floating
--    point to exact decimals. A value with more than 2 decimal places cannot be converted without guessing,
--    so the migration stops and lists it.
--
-- Live data this migration refuses (it stops with a clear error, nothing is changed):
--   - a payment whose allocations already add up to more than its amount;
--   - an invoice run whose allocations already add up to more than its net total;
--   - an allocation of zero or less;
--   - an enquiry quote amount with more than 2 decimal places.

ALTER TYPE "billing"."InvoiceRunAuditAction" ADD VALUE IF NOT EXISTS 'PAYMENT_ALLOCATION_REVERSED';

DO $$
DECLARE
  bad text;
BEGIN
  SELECT string_agg(format('payment %s (%s): amount %s, allocated %s', p."id", p."reference", p."amount", s.total), '; ')
    INTO bad
  FROM "billing"."Payment" p
  JOIN (SELECT "paymentId", SUM("amount") AS total FROM "billing"."PaymentAllocation" GROUP BY "paymentId") s ON s."paymentId" = p."id"
  WHERE s.total > p."amount";
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'RP-35: payments already allocated beyond their amount; resolve these before migrating: %', bad;
  END IF;

  SELECT string_agg(format('invoice run %s (%s): net total %s, allocated %s', r."id", r."periodLabel", r."netTotal", s.total), '; ')
    INTO bad
  FROM "billing"."InvoiceRun" r
  JOIN (SELECT "invoiceRunId", SUM("amount") AS total FROM "billing"."PaymentAllocation" GROUP BY "invoiceRunId") s ON s."invoiceRunId" = r."id"
  WHERE s.total > r."netTotal";
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'RP-35: invoice runs already allocated beyond their net total; resolve these before migrating: %', bad;
  END IF;

  SELECT string_agg(format('allocation %s (payment %s): %s', a."id", a."paymentId", a."amount"), '; ')
    INTO bad
  FROM "billing"."PaymentAllocation" a WHERE a."amount" <= 0;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'RP-35: allocations of zero or less; resolve these before migrating: %', bad;
  END IF;

  SELECT string_agg(format('enquiry %s (%s): weekly %s, hourly %s', e."id", e."referenceNumber", e."quoteWeeklyAmount", e."quoteHourlyRate"), '; ')
    INTO bad
  FROM "service_users"."Enquiry" e
  WHERE (e."quoteWeeklyAmount" IS NOT NULL AND e."quoteWeeklyAmount"::numeric <> round(e."quoteWeeklyAmount"::numeric, 2))
     OR (e."quoteHourlyRate" IS NOT NULL AND e."quoteHourlyRate"::numeric <> round(e."quoteHourlyRate"::numeric, 2));
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'RP-35: enquiry quote amounts with more than 2 decimal places cannot be converted to pounds and pence without guessing; correct these first: %', bad;
  END IF;
END $$;

ALTER TABLE "service_users"."Enquiry"
  ALTER COLUMN "quoteWeeklyAmount" TYPE DECIMAL(12,2) USING round("quoteWeeklyAmount"::numeric, 2),
  ALTER COLUMN "quoteHourlyRate" TYPE DECIMAL(10,2) USING round("quoteHourlyRate"::numeric, 2);

ALTER TABLE "billing"."PaymentAllocation"
  ADD COLUMN "reversedAt" TIMESTAMP(3),
  ADD COLUMN "reversedById" UUID,
  ADD COLUMN "reversalReason" TEXT,
  ADD CONSTRAINT "PaymentAllocation_amount_positive" CHECK ("amount" > 0),
  ADD CONSTRAINT "PaymentAllocation_reversal_complete" CHECK (
    ("reversedAt" IS NULL AND "reversedById" IS NULL AND "reversalReason" IS NULL)
    OR ("reversedAt" IS NOT NULL AND "reversedById" IS NOT NULL AND "reversalReason" IS NOT NULL)
  );

-- A payment can be allocated to the same invoice again after a reversal: only one live allocation per pair.
DROP INDEX IF EXISTS "billing"."PaymentAllocation_paymentId_invoiceRunId_key";
CREATE UNIQUE INDEX "PaymentAllocation_live_payment_invoice_run"
  ON "billing"."PaymentAllocation"("paymentId", "invoiceRunId") WHERE "reversedAt" IS NULL;

CREATE OR REPLACE FUNCTION "billing"."guard_payment_allocation"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  pay_amount numeric;
  pay_status text;
  run_total numeric;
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
       OR NEW."amount" IS DISTINCT FROM OLD."amount" OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
      RAISE EXCEPTION 'ALLOCATION_HISTORY: an allocation cannot be changed; reverse it and allocate again (%)', OLD."id" USING ERRCODE = 'CF001';
    END IF;
    IF OLD."reversedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'ALLOCATION_HISTORY: a reversed allocation cannot be changed (%)', OLD."id" USING ERRCODE = 'CF001';
    END IF;
    RETURN NEW;
  END IF;

  -- INSERT of a live allocation: serialise on the payment and the invoice, then check both totals.
  SELECT "amount", "recordStatus"::text INTO pay_amount, pay_status FROM "billing"."Payment" WHERE "id" = NEW."paymentId" FOR UPDATE;
  SELECT "netTotal" INTO run_total FROM "billing"."InvoiceRun" WHERE "id" = NEW."invoiceRunId" FOR UPDATE;
  IF pay_status IS DISTINCT FROM 'RECEIVED' THEN
    RAISE EXCEPTION 'OVER_ALLOCATION: only a received payment can be allocated' USING ERRCODE = 'CF002';
  END IF;
  SELECT COALESCE(SUM("amount"), 0) INTO allocated FROM "billing"."PaymentAllocation"
   WHERE "paymentId" = NEW."paymentId" AND "reversedAt" IS NULL;
  IF allocated + NEW."amount" > pay_amount THEN
    RAISE EXCEPTION 'OVER_ALLOCATION: the payment has % left to allocate', (pay_amount - allocated) USING ERRCODE = 'CF002';
  END IF;
  SELECT COALESCE(SUM("amount"), 0) INTO allocated FROM "billing"."PaymentAllocation"
   WHERE "invoiceRunId" = NEW."invoiceRunId" AND "reversedAt" IS NULL;
  IF allocated + NEW."amount" > run_total THEN
    RAISE EXCEPTION 'OVER_ALLOCATION: the invoice has % outstanding', (run_total - allocated) USING ERRCODE = 'CF002';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS "guard_payment_allocation" ON "billing"."PaymentAllocation";
CREATE TRIGGER "guard_payment_allocation"
  BEFORE INSERT OR UPDATE OR DELETE ON "billing"."PaymentAllocation"
  FOR EACH ROW EXECUTE FUNCTION "billing"."guard_payment_allocation"();

-- matchedAmount / matchStatus follow the live allocations.
CREATE OR REPLACE FUNCTION "billing"."sync_payment_matched_amount"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  pid uuid;
  total numeric;
  pay_amount numeric;
BEGIN
  IF TG_OP = 'DELETE' THEN pid := OLD."paymentId"; ELSE pid := NEW."paymentId"; END IF;
  SELECT COALESCE(SUM("amount"), 0) INTO total FROM "billing"."PaymentAllocation" WHERE "paymentId" = pid AND "reversedAt" IS NULL;
  SELECT "amount" INTO pay_amount FROM "billing"."Payment" WHERE "id" = pid;
  UPDATE "billing"."Payment"
     SET "matchedAmount" = total,
         "matchStatus" = (CASE WHEN total <= 0 THEN 'UNMATCHED' WHEN total >= pay_amount THEN 'FULLY_MATCHED' ELSE 'PARTIALLY_MATCHED' END)::"billing"."PaymentMatchStatus"
   WHERE "id" = pid;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS "sync_payment_matched_amount" ON "billing"."PaymentAllocation";
CREATE TRIGGER "sync_payment_matched_amount"
  AFTER INSERT OR UPDATE OR DELETE ON "billing"."PaymentAllocation"
  FOR EACH ROW EXECUTE FUNCTION "billing"."sync_payment_matched_amount"();

-- Derived values recomputed once for existing payments (no guessing: a sum of stored allocations).
UPDATE "billing"."Payment" p
   SET "matchedAmount" = COALESCE(s.total, 0),
       "matchStatus" = (CASE WHEN COALESCE(s.total, 0) <= 0 THEN 'UNMATCHED' WHEN COALESCE(s.total, 0) >= p."amount" THEN 'FULLY_MATCHED' ELSE 'PARTIALLY_MATCHED' END)::"billing"."PaymentMatchStatus"
  FROM (SELECT p2."id", (SELECT SUM(a."amount") FROM "billing"."PaymentAllocation" a WHERE a."paymentId" = p2."id" AND a."reversedAt" IS NULL) AS total
          FROM "billing"."Payment" p2) s
 WHERE s."id" = p."id";
