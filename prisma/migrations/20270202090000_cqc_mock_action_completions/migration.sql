-- Mock CQC inspection: each assigned staff member marks an action done on My CQC actions with their own
-- note. The action is done only when every assigned staff member has done so (or the office marks it done).
-- Replaces the single completedByEmployeeId / completionNote pair on the action.

-- CreateTable
CREATE TABLE "quality"."CqcMockInspectionActionCompletion" (
    "id" UUID NOT NULL,
    "actionId" UUID NOT NULL,
    "employeeId" UUID NOT NULL,
    "note" TEXT NOT NULL,
    "completedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CqcMockInspectionActionCompletion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CqcMockInspectionActionCompletion_actionId_employeeId_key" ON "quality"."CqcMockInspectionActionCompletion"("actionId", "employeeId");

-- AddForeignKey
ALTER TABLE "quality"."CqcMockInspectionActionCompletion" ADD CONSTRAINT "CqcMockInspectionActionCompletion_actionId_fkey" FOREIGN KEY ("actionId") REFERENCES "quality"."CqcMockInspectionAction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Keep what staff already wrote.
INSERT INTO "quality"."CqcMockInspectionActionCompletion" ("id", "actionId", "employeeId", "note", "completedAt")
SELECT gen_random_uuid(), "id", "completedByEmployeeId", COALESCE("completionNote", ''), COALESCE("completedAt", CURRENT_TIMESTAMP)
FROM "quality"."CqcMockInspectionAction"
WHERE "completedByEmployeeId" IS NOT NULL;

-- An action a staff member marked done while others assigned to it have not: open again until they all have.
UPDATE "quality"."CqcMockInspectionAction" a
SET "status" = 'OPEN', "completedAt" = NULL
WHERE a."completedByEmployeeId" IS NOT NULL
  AND a."status" = 'DONE'
  AND EXISTS (
    SELECT 1 FROM unnest(a."assignedEmployeeIds") AS e(id)
    WHERE NOT EXISTS (
      SELECT 1 FROM "quality"."CqcMockInspectionActionCompletion" c
      WHERE c."actionId" = a."id" AND c."employeeId" = e.id
    )
  );

-- AlterTable
ALTER TABLE "quality"."CqcMockInspectionAction" DROP COLUMN "completedByEmployeeId",
DROP COLUMN "completionNote";
