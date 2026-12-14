-- B4 / B2 settings (admin findings, 14 Dec 2026).
ALTER TABLE "identity"."OrganisationGeneralSettings" ADD COLUMN "carePlanMinFieldsToPublish" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "identity"."OrganisationGeneralSettings" ADD COLUMN "assessmentBookingInPast" TEXT NOT NULL DEFAULT 'WARN';
