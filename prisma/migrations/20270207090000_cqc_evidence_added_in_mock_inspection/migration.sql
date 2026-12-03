-- The mock inspection a piece of CQC evidence was added from.
ALTER TABLE "quality"."CqcEvidence" ADD COLUMN "mockInspectionId" UUID;

CREATE INDEX "CqcEvidence_mockInspectionId_idx" ON "quality"."CqcEvidence"("mockInspectionId");

ALTER TABLE "quality"."CqcEvidence" ADD CONSTRAINT "CqcEvidence_mockInspectionId_fkey" FOREIGN KEY ("mockInspectionId") REFERENCES "quality"."CqcMockInspection"("id") ON DELETE SET NULL ON UPDATE CASCADE;
