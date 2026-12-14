-- RP-28: typed per-payer charge shares, stored when a visit is priced and copied as they are by invoicing.
-- Replaces splitting by funder display name and by money parsed from the pricing snapshot's text.
-- Additive: no existing data is changed. Visits priced before this change get their shares the next time
-- they are evaluated (Recalculate amounts / re-evaluate); until then invoicing bills a visit with a single
-- payer in force to that payer, and asks for a re-evaluation for anything else.

CREATE TABLE "billing"."VisitChargeShare" (
  "id" UUID NOT NULL,
  "visitReconciliationId" UUID NOT NULL,
  "serviceUserFundingId" UUID NOT NULL,
  "funderId" UUID,
  "amount" DECIMAL(12,2) NOT NULL,
  "chargeCardId" UUID,
  "splitPercent" DECIMAL(5,2),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "VisitChargeShare_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "VisitChargeShare_visitReconciliationId_serviceUserFundingId_key"
  ON "billing"."VisitChargeShare"("visitReconciliationId", "serviceUserFundingId");
CREATE INDEX "VisitChargeShare_serviceUserFundingId_idx" ON "billing"."VisitChargeShare"("serviceUserFundingId");
CREATE INDEX "VisitChargeShare_funderId_idx" ON "billing"."VisitChargeShare"("funderId");

ALTER TABLE "billing"."VisitChargeShare"
  ADD CONSTRAINT "VisitChargeShare_visitReconciliationId_fkey" FOREIGN KEY ("visitReconciliationId")
  REFERENCES "billing"."VisitReconciliation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "billing"."VisitChargeShare"
  ADD CONSTRAINT "VisitChargeShare_serviceUserFundingId_fkey" FOREIGN KEY ("serviceUserFundingId")
  REFERENCES "service_users"."ServiceUserFunding"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "billing"."VisitChargeShare"
  ADD CONSTRAINT "VisitChargeShare_funderId_fkey" FOREIGN KEY ("funderId")
  REFERENCES "service_users"."Funder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "billing"."VisitChargeShare"
  ADD CONSTRAINT "VisitChargeShare_chargeCardId_fkey" FOREIGN KEY ("chargeCardId")
  REFERENCES "billing"."ChargeCard"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- RP-24 parity: the shares are part of the frozen charge. While the reconciliation is charge-locked by an
-- invoice run, no share may be added, changed or removed. (When the reconciliation itself is deleted its
-- shares go with it: the parent row is gone by the time the cascade runs, so the check passes.)
CREATE OR REPLACE FUNCTION "billing"."visit_charge_share_lock_guard"() RETURNS trigger AS $$
DECLARE
  recon_id UUID;
  locked_by UUID;
BEGIN
  IF TG_OP = 'DELETE' THEN
    recon_id := OLD."visitReconciliationId";
  ELSE
    recon_id := NEW."visitReconciliationId";
  END IF;
  SELECT r."chargeLockedByInvoiceRunId" INTO locked_by
    FROM "billing"."VisitReconciliation" r WHERE r."id" = recon_id;
  IF locked_by IS NULL AND TG_OP = 'UPDATE' AND OLD."visitReconciliationId" <> NEW."visitReconciliationId" THEN
    SELECT r."chargeLockedByInvoiceRunId" INTO locked_by
      FROM "billing"."VisitReconciliation" r WHERE r."id" = OLD."visitReconciliationId";
  END IF;
  IF locked_by IS NOT NULL THEN
    RAISE EXCEPTION 'CHARGE_LOCKED: the charge shares of visit reconciliation % are frozen by invoice run %', recon_id, locked_by
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "visit_charge_share_lock_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "billing"."VisitChargeShare"
  FOR EACH ROW EXECUTE FUNCTION "billing"."visit_charge_share_lock_guard"();
