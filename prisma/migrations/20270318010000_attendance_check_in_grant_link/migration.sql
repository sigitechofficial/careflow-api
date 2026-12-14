-- RC2 / A2: attendance records how a check-in was authorised.
-- The carer-app Manual method gets its own value (it was logged as MOBILE_GPS), and the check-in
-- event links to the office authorisation it used.
ALTER TYPE "scheduling"."VisitAttendanceVerificationMethod" ADD VALUE IF NOT EXISTS 'MOBILE_MANUAL';

ALTER TABLE "scheduling"."VisitAttendanceEvent" ADD COLUMN "checkInMethodGrantId" UUID;

CREATE INDEX "VisitAttendanceEvent_checkInMethodGrantId_idx"
  ON "scheduling"."VisitAttendanceEvent"("checkInMethodGrantId");

ALTER TABLE "scheduling"."VisitAttendanceEvent"
  ADD CONSTRAINT "VisitAttendanceEvent_checkInMethodGrantId_fkey"
  FOREIGN KEY ("checkInMethodGrantId") REFERENCES "scheduling"."VisitCheckInMethodGrant"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
