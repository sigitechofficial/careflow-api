-- A1 / D5: a notification whose alert was handled shows "Handled by X" to every recipient.
ALTER TABLE "notifications"."Notification"
  ADD COLUMN "handledAt" TIMESTAMP(3),
  ADD COLUMN "handledByName" VARCHAR(200),
  ADD COLUMN "handledAction" VARCHAR(32);
