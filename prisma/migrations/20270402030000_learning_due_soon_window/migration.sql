-- NTF-028: courses get their own "due soon" window (the certificate expiry window was reused, so
-- carers were told every day for a whole month).
ALTER TABLE "learning"."LearningSettings" ADD COLUMN "assignmentDueSoonDays" INTEGER NOT NULL DEFAULT 7;
