-- The period a mock inspection looks at: only CQC evidence for it is taken.
ALTER TABLE "quality"."CqcMockInspection" ADD COLUMN "periodFrom" DATE;
ALTER TABLE "quality"."CqcMockInspection" ADD COLUMN "periodTo" DATE;
