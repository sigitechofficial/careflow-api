-- C6: "Default visit length (minutes)" for new visit plan visits (admin findings, 14 Dec 2026).
ALTER TABLE "identity"."OrganisationGeneralSettings" ADD COLUMN "domDefaultVisitMinutes" INTEGER NOT NULL DEFAULT 60;
