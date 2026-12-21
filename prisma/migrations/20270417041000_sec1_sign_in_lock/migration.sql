-- SEC-1 (part 1): lock an office account, or a temporary inspector login, after too many wrong passwords.
-- New table and new columns only; no existing data is changed. On by default (5 wrong passwords, 15 minutes):
-- a normal sign-in is not affected.

ALTER TABLE "identity"."OrganisationGeneralSettings"
  ADD COLUMN "signInLockEnabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "signInLockAfterAttempts" INTEGER NOT NULL DEFAULT 5,
  ADD COLUMN "signInLockMinutes" INTEGER NOT NULL DEFAULT 15,
  ADD COLUMN "signInLockEmailPerson" BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE "identity"."SignInLock" (
  "accountKind" TEXT NOT NULL,
  "accountId" UUID NOT NULL,
  "failedCount" INTEGER NOT NULL DEFAULT 0,
  "firstFailedAt" TIMESTAMP(3),
  "lockedUntil" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SignInLock_pkey" PRIMARY KEY ("accountKind", "accountId")
);
