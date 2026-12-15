-- SU events for carers (P-E1): additive only; no existing row loses data.

-- CreateEnum
CREATE TYPE "service_users"."CalendarEventCarerVisibility" AS ENUM ('INHERIT', 'SHOW', 'HIDE');

-- AlterTable
ALTER TABLE "service_users"."CalendarEventType" ADD COLUMN "showToCarers" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "service_users"."ServiceUserCalendarEvent" ADD COLUMN "carerVisibility" "service_users"."CalendarEventCarerVisibility" NOT NULL DEFAULT 'INHERIT';

-- Decision 15 Dec 2026: these seeded types are shown to carers by default
-- (Assessment, Care Plan Review and Other stay hidden). The office can change each type.
UPDATE "service_users"."CalendarEventType"
SET "showToCarers" = true
WHERE "code" IN (
  'BIRTHDAY', 'FAMILY_VISIT', 'SOCIAL_ACTIVITY', 'APPOINTMENT', 'GP_APPOINTMENT',
  'HOSPITAL_APPOINTMENT', 'CUSTOMER_EVENT', 'REMINDER', 'MEDICATION_REVIEW', 'CARE_REVIEW'
);
