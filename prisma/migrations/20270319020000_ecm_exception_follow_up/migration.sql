-- RC1 / D2 (X14, A9): the office's follow-up steps on an alert.
CREATE TABLE "scheduling"."EcmExceptionFollowUp" (
    "id" UUID NOT NULL,
    "ecmExceptionId" UUID NOT NULL,
    "actionCode" VARCHAR(64) NOT NULL,
    "actionLabel" VARCHAR(120) NOT NULL,
    "note" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcmExceptionFollowUp_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "EcmExceptionFollowUp_ecmExceptionId_occurredAt_idx" ON "scheduling"."EcmExceptionFollowUp"("ecmExceptionId", "occurredAt");

ALTER TABLE "scheduling"."EcmExceptionFollowUp" ADD CONSTRAINT "EcmExceptionFollowUp_ecmExceptionId_fkey" FOREIGN KEY ("ecmExceptionId") REFERENCES "scheduling"."EcmException"("id") ON DELETE CASCADE ON UPDATE CASCADE;
