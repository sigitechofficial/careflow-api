-- W-4: each compliance document type can block or only warn on the rota.
-- Existing types get NULL (follow the organisation's "Compliance and allocation" mode), so an
-- existing organisation's rota behaves exactly as before. New organisations get the safer
-- per-type defaults from the seed when their types are first created.
ALTER TABLE "lookups"."ComplianceType" ADD COLUMN "allocationMode" "identity"."ComplianceAllocationMode";
