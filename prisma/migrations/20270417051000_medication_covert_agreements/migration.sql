-- M-2: the agreement behind giving a medicine covertly: the best-interests decision, who agreed it, how the
-- medicine is given and when it is next reviewed. Nothing is filled in for medicines already given covertly;
-- the office sees them as "no agreement recorded".
CREATE TABLE "service_users"."MedicationCovertAgreement" (
    "id" UUID NOT NULL,
    "serviceUserId" UUID NOT NULL,
    "serviceUserMedicationId" UUID NOT NULL,
    "decisionDate" DATE NOT NULL,
    "reviewDate" DATE NOT NULL,
    "bestInterestsReason" VARCHAR(2000) NOT NULL,
    "peopleInvolved" VARCHAR(1000) NOT NULL,
    "prescriberName" VARCHAR(200) NOT NULL,
    "pharmacistName" VARCHAR(200),
    "howGiven" VARCHAR(1000) NOT NULL,
    "endedAt" TIMESTAMP(3),
    "endedReason" VARCHAR(500),
    "endedById" UUID,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MedicationCovertAgreement_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "MedicationCovertAgreement_serviceUserId_idx" ON "service_users"."MedicationCovertAgreement"("serviceUserId");
CREATE INDEX "MedicationCovertAgreement_reviewDate_idx" ON "service_users"."MedicationCovertAgreement"("reviewDate");
CREATE INDEX "MedicationCovertAgreement_serviceUserMedicationId_idx" ON "service_users"."MedicationCovertAgreement"("serviceUserMedicationId");
-- One agreement in force per medicine.
CREATE UNIQUE INDEX "MedicationCovertAgreement_in_force_key"
  ON "service_users"."MedicationCovertAgreement"("serviceUserMedicationId") WHERE "endedAt" IS NULL;
ALTER TABLE "service_users"."MedicationCovertAgreement"
  ADD CONSTRAINT "MedicationCovertAgreement_serviceUserId_fkey" FOREIGN KEY ("serviceUserId")
    REFERENCES "service_users"."ServiceUser"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "MedicationCovertAgreement_serviceUserMedicationId_fkey" FOREIGN KEY ("serviceUserMedicationId")
    REFERENCES "service_users"."ServiceUserMedication"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
