-- The office marking a mock CQC inspection action done for a staff member, or with a reason.
ALTER TABLE "quality"."CqcMockInspectionActionCompletion" ADD COLUMN "recordedByUserId" UUID;
ALTER TABLE "quality"."CqcMockInspectionAction" ADD COLUMN "doneNote" TEXT;
ALTER TABLE "quality"."CqcMockInspectionAction" ADD COLUMN "doneById" UUID;
