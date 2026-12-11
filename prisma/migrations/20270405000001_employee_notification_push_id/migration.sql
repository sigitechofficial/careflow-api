-- NT1: one id per send, shared by every carer it went to (the push carries it as notificationId).
ALTER TABLE "notifications"."EmployeeNotification" ADD COLUMN "pushId" UUID;

-- CreateIndex
CREATE INDEX "EmployeeNotification_employeeId_pushId_idx" ON "notifications"."EmployeeNotification"("employeeId", "pushId");
