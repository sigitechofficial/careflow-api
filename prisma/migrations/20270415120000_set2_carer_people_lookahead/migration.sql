-- SET-2: General settings › Service management › Restrict carer to allocated service users ›
-- Also show people the carer visits in the next N days (0 to 28). Default 14, the Care app's round until now.
ALTER TABLE "identity"."OrganisationGeneralSettings"
  ADD COLUMN "carerPeopleLookaheadDays" INTEGER NOT NULL DEFAULT 14;
