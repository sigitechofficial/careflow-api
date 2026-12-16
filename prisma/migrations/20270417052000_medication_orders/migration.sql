-- M-2: medicines ordered from the pharmacy: when ordered, when due and when received.
CREATE TABLE "service_users"."MedicationOrder" (
    "id" UUID NOT NULL,
    "serviceUserId" UUID NOT NULL,
    "medicationIds" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
    "pharmacyName" VARCHAR(200) NOT NULL,
    "orderedOn" DATE NOT NULL,
    "dueOn" DATE NOT NULL,
    "notes" VARCHAR(1000),
    "receivedOn" DATE,
    "receivedNotes" VARCHAR(1000),
    "receivedById" UUID,
    "cancelledAt" TIMESTAMP(3),
    "cancelReason" VARCHAR(500),
    "cancelledById" UUID,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MedicationOrder_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "MedicationOrder_serviceUserId_idx" ON "service_users"."MedicationOrder"("serviceUserId");
CREATE INDEX "MedicationOrder_dueOn_idx" ON "service_users"."MedicationOrder"("dueOn");
ALTER TABLE "service_users"."MedicationOrder"
  ADD CONSTRAINT "MedicationOrder_serviceUserId_fkey" FOREIGN KEY ("serviceUserId")
    REFERENCES "service_users"."ServiceUser"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
