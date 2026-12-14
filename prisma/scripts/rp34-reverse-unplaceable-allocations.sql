-- RP-34 pre-migration data correction: reverse payment allocations that cannot be placed on one invoice.
--
-- When to run: only when `20270306030000_invoice_per_payer` stops with "RP-34: payment allocations cannot be
-- moved to single invoices without guessing". The batch 5 API cannot do this step: it reads
-- PaymentAllocation."invoiceDocumentId", which that same migration adds, and code before batch 5 has no
-- reversal. So this script does exactly what `PaymentsService.reverseAllocation` does, in SQL:
--   * marks each allocation reversed (reversedAt / reversedById / reversalReason); the row is never deleted,
--   * the payment's matchedAmount / matchStatus follow by trigger (sync_payment_matched_amount),
--   * writes an InvoiceRunAuditEvent PAYMENT_ALLOCATION_REVERSED and an audit.AuditLog row per allocation,
--   * moves each affected run's payment status (Paid / Part paid / Sent) to what its live allocations give.
--
-- Procedure (back up first; never on a database without a backup):
--   1. npx prisma migrate deploy                         -> stops at 20270306030000 with the list
--   2. npx prisma migrate resolve --rolled-back 20270306030000_invoice_per_payer
--   3. psql -v ON_ERROR_STOP=1 -v operator_email='<who approved>' -v reason='<why, 20+ characters>' \
--           -v allocation_ids='<id>,<id>,...' -f prisma/scripts/rp34-reverse-unplaceable-allocations.sql
--      allocation_ids are the ids the migration listed, copied exactly.
--   4. npx prisma migrate deploy                         -> applies RP-34 and the rest
--   5. Allocate each payment again per payer's invoice in Billing › Payments (the over-allocation checks
--      apply; a payer's excess stays on its payment as unallocated money).
--
-- The script refuses: an unknown operator, a reason under 20 characters, an id that is not a live
-- allocation, and running after RP-34 has been applied.

\set ON_ERROR_STOP 1
BEGIN;

SELECT set_config('rp34.operator_email', :'operator_email', true),
       set_config('rp34.reason', :'reason', true),
       set_config('rp34.allocation_ids', :'allocation_ids', true);

DO $$
DECLARE
  op_id uuid;
  why text := btrim(current_setting('rp34.reason'));
  ids uuid[];
  a record;
  run_id uuid;
  run_status text;
  run_total numeric;
  live numeric;
  next_status text;
  n int := 0;
BEGIN
  IF EXISTS (SELECT 1 FROM "_prisma_migrations" WHERE "migration_name" = '20270306030000_invoice_per_payer' AND "finished_at" IS NOT NULL AND "rolled_back_at" IS NULL) THEN
    RAISE EXCEPTION 'RP-34 is already applied: reverse allocations in Billing › Payments instead';
  END IF;
  IF length(why) < 20 THEN
    RAISE EXCEPTION 'Give a reason of at least 20 characters';
  END IF;
  SELECT "id" INTO op_id FROM "identity"."User" WHERE lower("email") = lower(btrim(current_setting('rp34.operator_email'))) AND "deletedAt" IS NULL;
  IF op_id IS NULL THEN
    RAISE EXCEPTION 'No active user with email %', current_setting('rp34.operator_email');
  END IF;
  ids := string_to_array(regexp_replace(current_setting('rp34.allocation_ids'), '\s', '', 'g'), ',')::uuid[];
  IF coalesce(array_length(ids, 1), 0) = 0 THEN
    RAISE EXCEPTION 'No allocation ids given';
  END IF;

  FOR a IN
    SELECT al.*, p."reference" FROM "billing"."PaymentAllocation" al
      JOIN "billing"."Payment" p ON p."id" = al."paymentId"
     WHERE al."id" = ANY (ids)
     ORDER BY al."paymentId", al."invoiceRunId"
     FOR UPDATE OF al, p
  LOOP
    IF a."reversedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'Allocation % is already reversed', a."id";
    END IF;
    PERFORM 1 FROM "billing"."InvoiceRun" WHERE "id" = a."invoiceRunId" FOR UPDATE;
    UPDATE "billing"."PaymentAllocation"
       SET "reversedAt" = now(), "reversedById" = op_id, "reversalReason" = why
     WHERE "id" = a."id";
    INSERT INTO "billing"."InvoiceRunAuditEvent" ("id", "invoiceRunId", "action", "actorUserId", "occurredAt", "detail", "metadata", "createdAt")
    VALUES (gen_random_uuid(), a."invoiceRunId", 'PAYMENT_ALLOCATION_REVERSED', op_id, now(),
            '£' || to_char(a."amount", 'FM999999990.00') || ' · ' || a."reference" || ' reversed: ' || why,
            jsonb_build_object('paymentId', a."paymentId", 'allocationId', a."id", 'amount', to_char(a."amount", 'FM999999990.00'),
                               'reason', why, 'source', 'prisma/scripts/rp34-reverse-unplaceable-allocations.sql'),
            now());
    INSERT INTO "audit"."AuditLog" ("id", "userId", "module", "action", "recordType", "recordId", "description", "oldValues", "newValues", "metadata", "status", "createdAt")
    VALUES (gen_random_uuid(), op_id, 'BILLING', 'PAYMENT_ALLOCATION_REVERSED', 'PaymentAllocation', a."id"::text,
            'Allocation reversed before the RP-34 migration: it could not be placed on one payer''s invoice',
            jsonb_build_object('reversedAt', NULL),
            jsonb_build_object('reversedAt', now(), 'reason', why, 'amount', to_char(a."amount", 'FM999999990.00')),
            jsonb_build_object('source', 'prisma/scripts/rp34-reverse-unplaceable-allocations.sql', 'paymentId', a."paymentId", 'invoiceRunId', a."invoiceRunId"),
            'SUCCESS', now());
    n := n + 1;
  END LOOP;

  IF n <> array_length(ids, 1) THEN
    RAISE EXCEPTION 'Only % of % ids are allocations; check the list', n, array_length(ids, 1);
  END IF;

  -- Each affected run's payment status follows its live allocations (as syncInvoiceRunPaymentStatus).
  FOR run_id IN SELECT DISTINCT "invoiceRunId" FROM "billing"."PaymentAllocation" WHERE "id" = ANY (ids) LOOP
    SELECT "status"::text, "netTotal" INTO run_status, run_total FROM "billing"."InvoiceRun" WHERE "id" = run_id;
    CONTINUE WHEN run_status NOT IN ('SENT', 'PART_PAID', 'PAID');
    SELECT COALESCE(SUM("amount"), 0) INTO live FROM "billing"."PaymentAllocation" WHERE "invoiceRunId" = run_id AND "reversedAt" IS NULL;
    next_status := CASE WHEN live <= 0 THEN 'SENT' WHEN live >= run_total THEN 'PAID' ELSE 'PART_PAID' END;
    IF next_status <> run_status THEN
      UPDATE "billing"."InvoiceRun" SET "status" = next_status::"billing"."InvoiceRunStatus", "updatedAt" = now() WHERE "id" = run_id;
      INSERT INTO "audit"."AuditLog" ("id", "userId", "module", "action", "recordType", "recordId", "description", "oldValues", "newValues", "metadata", "status", "createdAt")
      VALUES (gen_random_uuid(), op_id, 'BILLING', 'INVOICE_RUN_STATUS_CHANGED', 'InvoiceRun', run_id::text,
              'Payment status follows the reversed allocations',
              jsonb_build_object('status', run_status), jsonb_build_object('status', next_status),
              jsonb_build_object('source', 'prisma/scripts/rp34-reverse-unplaceable-allocations.sql'), 'SUCCESS', now());
    END IF;
  END LOOP;

  RAISE NOTICE 'Reversed % allocation(s)', n;
END $$;

COMMIT;
