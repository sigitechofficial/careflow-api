-- NT1: the carer notification inbox (one row per carer per push; read state; kept for CARER_NOTIFICATION_RETENTION_DAYS).
-- CreateTable
CREATE TABLE "notifications"."EmployeeNotification" (
    "id" UUID NOT NULL,
    "employeeId" UUID NOT NULL,
    "kind" VARCHAR(64) NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "body" TEXT NOT NULL,
    "openScreen" VARCHAR(24) NOT NULL,
    "openId" VARCHAR(64),
    "data" JSONB,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmployeeNotification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EmployeeNotification_employeeId_createdAt_idx" ON "notifications"."EmployeeNotification"("employeeId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "EmployeeNotification_employeeId_readAt_idx" ON "notifications"."EmployeeNotification"("employeeId", "readAt");
