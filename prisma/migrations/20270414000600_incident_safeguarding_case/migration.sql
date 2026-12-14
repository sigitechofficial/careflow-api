-- SG-1: an incident that is a safeguarding concern opens or links a Safeguarding register case
-- (admin findings, 14 Dec 2026). Additive: nullable column, index, FK set null on case delete.
ALTER TABLE "incidents"."Incident" ADD COLUMN "safeguardingCaseId" UUID;

CREATE INDEX "Incident_safeguardingCaseId_idx" ON "incidents"."Incident"("safeguardingCaseId");

ALTER TABLE "incidents"."Incident" ADD CONSTRAINT "Incident_safeguardingCaseId_fkey" FOREIGN KEY ("safeguardingCaseId") REFERENCES "incidents"."SafeguardingCase"("id") ON DELETE SET NULL ON UPDATE CASCADE;
