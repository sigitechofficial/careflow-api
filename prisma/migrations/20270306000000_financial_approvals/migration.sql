-- RP-37: maker / checker on money coming in, one mechanism for every kind of financial approval.
--
-- 1. billing.ApprovalRequest: who asked (maker), who prepared the record, who decided (checker), the
--    decision, the reason, timestamps and a snapshot of exactly what was approved. Never deleted.
--    At most one PENDING request per kind and record (partial unique index).
-- 2. The organisation's approval policy (OrganisationGeneralSettings.financialApprovalPolicy): which kinds
--    need a second person, and from what threshold. Empty = defaults (every kind, any amount).
-- 3. One approve permission per kind. New: billing.invoice_runs.approve (given to every role that holds
--    billing.invoice_runs.manage today) and billing.visit_reconciliations.override_approve (every role that
--    holds billing.visit_reconciliations.manage). Funding keeps service_users.funding.approve. Additive.
-- 4. Database backstop for issued invoices (mirrors the payroll triggers of 20261012101000): a LOCKED,
--    SENT, PART_PAID, PAID or DISPUTED invoice run cannot be deleted, reopened or have its period, totals,
--    approval, lock or number changed, and its lines cannot be added, changed or deleted. Payment progress
--    (SENT <-> PART_PAID <-> PAID, DISPUTED), the sent stamp and the export status stay writable. A test
--    reset opts in with careflow.allow_financial_reset (only outside production, see financial-controls.util).

CREATE TYPE "billing"."ApprovalKind" AS ENUM ('INVOICE_RUN', 'FUNDING', 'BILLABLE_OVERRIDE', 'QUOTE', 'RATE_CHANGE', 'CREDIT_NOTE');
CREATE TYPE "billing"."ApprovalRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'SUPERSEDED');
CREATE TYPE "billing"."ApprovalDecisionMode" AS ENUM ('SECOND_PERSON', 'POLICY_SINGLE_PERSON', 'SYSTEM');

CREATE TABLE "billing"."ApprovalRequest" (
    "id" UUID NOT NULL,
    "kind" "billing"."ApprovalKind" NOT NULL,
    "status" "billing"."ApprovalRequestStatus" NOT NULL DEFAULT 'PENDING',
    "subjectType" TEXT NOT NULL,
    "subjectId" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "amount" DECIMAL(12,2),
    "measure" DECIMAL(14,4),
    "snapshot" JSONB NOT NULL,
    "snapshotHash" TEXT NOT NULL,
    "policy" JSONB NOT NULL,
    "locationId" UUID,
    "serviceUserId" UUID,
    "requestedById" UUID NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "requestReason" TEXT,
    "preparedByIds" UUID[],
    "decidedById" UUID,
    "decidedAt" TIMESTAMP(3),
    "decisionMode" "billing"."ApprovalDecisionMode",
    "decisionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ApprovalRequest_pkey" PRIMARY KEY ("id"),
    -- A decided request names its checker, mode and time; a pending one has none.
    CONSTRAINT "ApprovalRequest_decision_check" CHECK (
      ("status" = 'APPROVED' AND "decidedAt" IS NOT NULL AND "decisionMode" IS NOT NULL
         AND ("decidedById" IS NOT NULL OR "decisionMode" = 'SYSTEM'))
      OR ("status" = 'REJECTED' AND "decidedAt" IS NOT NULL AND "decidedById" IS NOT NULL AND "decisionMode" IS NULL)
      OR ("status" = 'PENDING' AND "decidedAt" IS NULL AND "decidedById" IS NULL AND "decisionMode" IS NULL)
      OR ("status" IN ('CANCELLED', 'SUPERSEDED') AND "decisionMode" IS NULL)
    ),
    -- Maker / checker: a second-person approval is never by the maker or anyone who prepared the record.
    CONSTRAINT "ApprovalRequest_checker_not_maker_check" CHECK (
      "decisionMode" IS DISTINCT FROM 'SECOND_PERSON'
      OR ("decidedById" <> "requestedById" AND NOT ("decidedById" = ANY (COALESCE("preparedByIds", ARRAY[]::uuid[]))))
    )
);

CREATE INDEX "ApprovalRequest_status_kind_idx" ON "billing"."ApprovalRequest"("status", "kind");
CREATE INDEX "ApprovalRequest_subjectType_subjectId_idx" ON "billing"."ApprovalRequest"("subjectType", "subjectId");
CREATE INDEX "ApprovalRequest_locationId_status_idx" ON "billing"."ApprovalRequest"("locationId", "status");
CREATE INDEX "ApprovalRequest_requestedById_idx" ON "billing"."ApprovalRequest"("requestedById");
CREATE UNIQUE INDEX "ApprovalRequest_one_pending_per_subject"
  ON "billing"."ApprovalRequest"("kind", "subjectId") WHERE "status" = 'PENDING';

-- Approval history is never deleted or rewritten (a test reset may, with the reset switch).
CREATE OR REPLACE FUNCTION "billing"."protect_approval_request"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT "billing"."careflow_financial_reset_allowed"() THEN
      RAISE EXCEPTION 'APPROVAL_HISTORY: an approval request cannot be deleted (%)', OLD."id" USING ERRCODE = 'CF001';
    END IF;
    RETURN OLD;
  END IF;
  -- A decided request is final: only a pending one changes, and what was asked for never does.
  IF OLD."status" <> 'PENDING' AND NOT "billing"."careflow_financial_reset_allowed"() THEN
    RAISE EXCEPTION 'APPROVAL_HISTORY: a decided approval request cannot be changed (%)', OLD."id" USING ERRCODE = 'CF001';
  END IF;
  IF NEW."snapshot" IS DISTINCT FROM OLD."snapshot" OR NEW."snapshotHash" IS DISTINCT FROM OLD."snapshotHash"
     OR NEW."requestedById" IS DISTINCT FROM OLD."requestedById" OR NEW."kind" IS DISTINCT FROM OLD."kind"
     OR NEW."subjectId" IS DISTINCT FROM OLD."subjectId" OR NEW."amount" IS DISTINCT FROM OLD."amount"
     OR NEW."preparedByIds" IS DISTINCT FROM OLD."preparedByIds" THEN
    RAISE EXCEPTION 'APPROVAL_HISTORY: what was asked for cannot be changed (%)', OLD."id" USING ERRCODE = 'CF001';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS "protect_approval_request" ON "billing"."ApprovalRequest";
CREATE TRIGGER "protect_approval_request"
  BEFORE UPDATE OR DELETE ON "billing"."ApprovalRequest"
  FOR EACH ROW EXECUTE FUNCTION "billing"."protect_approval_request"();

ALTER TABLE "identity"."OrganisationGeneralSettings"
  ADD COLUMN "financialApprovalPolicy" JSONB NOT NULL DEFAULT '{}';

-- Permissions (additive; given to the roles that hold the matching "manage" permission today).
INSERT INTO "identity"."Permission" ("id", "key", "description", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid(), v.key, v.description, true, NOW(), NOW()
FROM (VALUES
  ('billing.invoice_runs.approve', 'Approve an invoice run prepared by someone else (maker / checker)'),
  ('billing.visit_reconciliations.override_approve', 'Approve a manual change to a visit''s client charge made by someone else (maker / checker)')
) AS v(key, description)
WHERE NOT EXISTS (SELECT 1 FROM "identity"."Permission" p WHERE p."key" = v.key);

INSERT INTO "identity"."RolePermission" ("id", "roleId", "permissionId", "createdAt")
SELECT gen_random_uuid(), rp."roleId", np."id", NOW()
FROM "identity"."RolePermission" rp
JOIN "identity"."Permission" op ON op."id" = rp."permissionId"
JOIN "identity"."Role" r ON r."id" = rp."roleId" AND r."deletedAt" IS NULL
JOIN "identity"."Permission" np ON np."key" = CASE op."key"
    WHEN 'billing.invoice_runs.manage' THEN 'billing.invoice_runs.approve'
    WHEN 'billing.visit_reconciliations.manage' THEN 'billing.visit_reconciliations.override_approve'
  END
WHERE op."key" IN ('billing.invoice_runs.manage', 'billing.visit_reconciliations.manage')
  AND NOT EXISTS (
    SELECT 1 FROM "identity"."RolePermission" x WHERE x."roleId" = rp."roleId" AND x."permissionId" = np."id"
  );

-- Issued invoice runs: frozen in the database.
CREATE OR REPLACE FUNCTION "billing"."protect_issued_invoice_run"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  issued text[] := ARRAY['LOCKED', 'SENT', 'PART_PAID', 'PAID', 'DISPUTED'];
BEGIN
  IF NOT "billing"."careflow_financial_reset_allowed"() AND OLD."status"::text = ANY (issued) THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'ISSUED_INVOICE: an issued invoice run cannot be deleted (%)', OLD."id" USING ERRCODE = 'CF001';
    END IF;
    IF NOT (NEW."status"::text = ANY (issued))
      OR NEW."periodStart" IS DISTINCT FROM OLD."periodStart"
      OR NEW."periodEnd" IS DISTINCT FROM OLD."periodEnd"
      OR NEW."periodLabel" IS DISTINCT FROM OLD."periodLabel"
      OR NEW."netTotal" IS DISTINCT FROM OLD."netTotal"
      OR NEW."serviceUserCount" IS DISTINCT FROM OLD."serviceUserCount"
      OR NEW."funderCount" IS DISTINCT FROM OLD."funderCount"
      OR NEW."exceptionCount" IS DISTINCT FROM OLD."exceptionCount"
      OR NEW."currency" IS DISTINCT FROM OLD."currency"
      OR NEW."approvedAt" IS DISTINCT FROM OLD."approvedAt"
      OR NEW."approvedById" IS DISTINCT FROM OLD."approvedById"
      OR NEW."lockedAt" IS DISTINCT FROM OLD."lockedAt"
      OR NEW."lockedById" IS DISTINCT FROM OLD."lockedById"
      OR NEW."invoiceNumber" IS DISTINCT FROM OLD."invoiceNumber"
      OR NEW."sequenceValue" IS DISTINCT FROM OLD."sequenceValue"
    THEN
      RAISE EXCEPTION 'ISSUED_INVOICE: an issued invoice run cannot be reopened or changed (%)', OLD."id" USING ERRCODE = 'CF001';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS "protect_issued_invoice_run" ON "billing"."InvoiceRun";
CREATE TRIGGER "protect_issued_invoice_run"
  BEFORE UPDATE OR DELETE ON "billing"."InvoiceRun"
  FOR EACH ROW EXECUTE FUNCTION "billing"."protect_issued_invoice_run"();

CREATE OR REPLACE FUNCTION "billing"."protect_issued_invoice_run_line"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  run_id uuid;
  run_status text;
BEGIN
  IF NOT "billing"."careflow_financial_reset_allowed"() THEN
    IF TG_OP = 'INSERT' THEN
      run_id := NEW."invoiceRunId";
    ELSE
      run_id := OLD."invoiceRunId";
    END IF;
    SELECT "status"::text INTO run_status FROM "billing"."InvoiceRun" WHERE "id" = run_id;
    IF run_status IN ('LOCKED', 'SENT', 'PART_PAID', 'PAID', 'DISPUTED') THEN
      RAISE EXCEPTION 'ISSUED_INVOICE: lines of an issued invoice run cannot be added, changed or deleted'
        USING ERRCODE = 'CF001';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS "protect_issued_invoice_run_line" ON "billing"."InvoiceRunLine";
CREATE TRIGGER "protect_issued_invoice_run_line"
  BEFORE INSERT OR UPDATE OR DELETE ON "billing"."InvoiceRunLine"
  FOR EACH ROW EXECUTE FUNCTION "billing"."protect_issued_invoice_run_line"();
