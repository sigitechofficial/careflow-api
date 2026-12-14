-- A4 (option a): a person can have more than one enquiry or referral over time.
--
-- RP-11 put a partial unique index on Enquiry.convertedServiceUserId: one live enquiry per person.
-- It protected against (1) two enquiries being worked on, and converted, for the same person at
-- the same time, and (2) code that finds "the" enquiry of a person getting an arbitrary one.
-- (1) still matters, so it stays: at most one OPEN enquiry (any stage but WON or LOST) per person.
-- A WON or LOST enquiry no longer blocks a new referral for the same person, so a re-referral for
-- someone already in care (or added directly) is linked to their existing record instead of making
-- a second person. (2) is handled in the code: those lookups now choose the open enquiry, the
-- person's source enquiry, or the latest, explicitly.
-- "One person per enquiry" is unchanged (ServiceUser.sourceEnquiryId stays unique).
DROP INDEX IF EXISTS "service_users"."Enquiry_convertedServiceUserId_live_key";

CREATE UNIQUE INDEX "Enquiry_convertedServiceUserId_open_key"
  ON "service_users"."Enquiry"("convertedServiceUserId")
  WHERE "convertedServiceUserId" IS NOT NULL AND "deletedAt" IS NULL AND "stage" NOT IN ('WON', 'LOST');

-- Every enquiry of a person, for their referral history.
CREATE INDEX "Enquiry_convertedServiceUserId_idx" ON "service_users"."Enquiry"("convertedServiceUserId");

-- A4: the NHS number on an enquiry or referral (10 digits, optional), for the duplicate check.
ALTER TABLE "service_users"."Enquiry" ADD COLUMN "nhsNumber" VARCHAR(10);
CREATE INDEX "Enquiry_nhsNumber_idx" ON "service_users"."Enquiry"("nhsNumber");

-- Service users' NHS numbers are free text (may hold spaces); the duplicate check compares digits.
CREATE INDEX "ServiceUser_nhsNumber_digits_idx"
  ON "service_users"."ServiceUser"((regexp_replace(COALESCE("nhsNumber", ''), '[^0-9]', '', 'g')))
  WHERE "deletedAt" IS NULL;
