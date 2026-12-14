-- Medication stock ledger and controlled-drug register (JRY-81). Deliveries add stock, doses given
-- take it away, corrections reverse it, and returns / destruction / count corrections are recorded
-- with a reason (and a witness for controlled drugs). The balance is the sum of the ledger.
ALTER TABLE "service_users"."MedicationStockRecord"
  ADD COLUMN "deliveryId" UUID,
  ADD COLUMN "administrationEventId" UUID,
  ADD COLUMN "reason" VARCHAR(500),
  ADD COLUMN "witnessName" VARCHAR(200),
  ADD COLUMN "recordedByUserId" UUID;

CREATE UNIQUE INDEX "MedicationStockRecord_deliveryId_key"
  ON "service_users"."MedicationStockRecord"("deliveryId");

-- One USED row per dose and one ADJUSTED reversal per superseded dose: a replay never double-counts.
CREATE UNIQUE INDEX "MedicationStockRecord_administrationEventId_movementType_key"
  ON "service_users"."MedicationStockRecord"("administrationEventId", "movementType");

-- A manual movement (no delivery and no dose behind it) must say why.
ALTER TABLE "service_users"."MedicationStockRecord"
  ADD CONSTRAINT "MedicationStockRecord_manual_reason_chk"
  CHECK ("deliveryId" IS NOT NULL OR "administrationEventId" IS NOT NULL OR length(trim(coalesce("reason", ''))) > 0);

ALTER TABLE "identity"."OrganisationGeneralSettings"
  ADD COLUMN "marPrnLimitsRequired" BOOLEAN NOT NULL DEFAULT true;
