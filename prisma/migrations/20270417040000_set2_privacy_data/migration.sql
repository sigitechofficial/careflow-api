-- SET-2 (wave 6): privacy and data.
-- "Archive service user after N months" and "non active service users for N days" were saved with a number by
-- default but never did anything. Each gets its own switch, off for every organisation, so nobody's record is
-- archived and no notice is sent until the office switches it on. Archiving only marks a record; nothing is deleted.
-- New empty columns only: no data is changed and no table is rewritten.

ALTER TABLE "identity"."OrganisationGeneralSettings"
  ADD COLUMN "archiveServiceUsersEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "privacyNonActiveReviewEnabled" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "service_users"."ServiceUser"
  ADD COLUMN "leftCareAt" TIMESTAMP(3),
  ADD COLUMN "archivedAt" TIMESTAMP(3),
  ADD COLUMN "recordReviewDueAt" TIMESTAMP(3),
  ADD COLUMN "recordKeptAt" TIMESTAMP(3);
