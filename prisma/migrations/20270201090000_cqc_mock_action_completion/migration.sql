-- Mock CQC inspection: the assigned staff member can mark an action done on My CQC actions, saying what
-- they did. Who did it and the note are kept with the action (cleared again if the office reopens it).

-- AlterTable
ALTER TABLE "quality"."CqcMockInspectionAction" ADD COLUMN     "completedByEmployeeId" UUID,
ADD COLUMN     "completionNote" TEXT;
