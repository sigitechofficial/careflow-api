-- SEC-1 (part 2): two-step sign-in for office users. Off for every organisation until the office switches it on.
-- New tables and new columns only; no existing data is changed.

ALTER TABLE "identity"."OrganisationGeneralSettings"
  ADD COLUMN "twoStepMode" TEXT NOT NULL DEFAULT 'OFF',
  ADD COLUMN "twoStepEmailCodes" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "twoStepTrustedDeviceDays" INTEGER NOT NULL DEFAULT 14;

CREATE TABLE "identity"."UserTwoStep" (
  "userId" UUID NOT NULL,
  "encryptedSecret" TEXT,
  "pendingEncryptedSecret" TEXT,
  "enrolledAt" TIMESTAMP(3),
  "lastTotpStep" INTEGER,
  "recoveryCodeHashes" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "UserTwoStep_pkey" PRIMARY KEY ("userId"),
  CONSTRAINT "UserTwoStep_userId_fkey" FOREIGN KEY ("userId") REFERENCES "identity"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "identity"."SignInChallenge" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "purpose" TEXT NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "emailCodeHash" TEXT,
  "emailsSent" INTEGER NOT NULL DEFAULT 0,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "consumedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SignInChallenge_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SignInChallenge_userId_fkey" FOREIGN KEY ("userId") REFERENCES "identity"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "SignInChallenge_userId_createdAt_idx" ON "identity"."SignInChallenge"("userId", "createdAt");

CREATE TABLE "identity"."TrustedDevice" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "userAgent" TEXT,
  "ipAddress" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "TrustedDevice_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TrustedDevice_userId_fkey" FOREIGN KEY ("userId") REFERENCES "identity"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "TrustedDevice_tokenHash_key" ON "identity"."TrustedDevice"("tokenHash");
CREATE INDEX "TrustedDevice_userId_idx" ON "identity"."TrustedDevice"("userId");
