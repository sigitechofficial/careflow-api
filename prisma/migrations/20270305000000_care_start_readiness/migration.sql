-- RP-12: one care-start readiness model.
-- 1. The organisation's policy (which gates are hard, soft or off; override reason length and lifetime).
--    Empty = the defaults in src/care-start-readiness/care-start-readiness.policy.ts.
-- 2. The signed care agreement for private clients, recorded on the person.
-- 3. Manager overrides of hard gates: one row per override (gates covered, reason, who, when, expiry).
-- 4. Permission service_users.care_start.override, given to the roles that manage care start today
--    (Super Admin, Admin, Registered Manager, Manager). Additive only.

ALTER TABLE "identity"."OrganisationGeneralSettings"
  ADD COLUMN "careStartReadinessPolicy" JSONB NOT NULL DEFAULT '{}';

ALTER TABLE "service_users"."ServiceUser"
  ADD COLUMN "careAgreementRecordedAt" TIMESTAMP(3),
  ADD COLUMN "careAgreementRecordedById" UUID,
  ADD COLUMN "careAgreementReference" TEXT;

CREATE TABLE "service_users"."CareStartReadinessOverride" (
    "id" UUID NOT NULL,
    "serviceUserId" UUID NOT NULL,
    "gates" TEXT[],
    "reason" TEXT NOT NULL,
    "context" VARCHAR(40) NOT NULL,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "revokedById" UUID,
    "revokeReason" TEXT,
    CONSTRAINT "CareStartReadinessOverride_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CareStartReadinessOverride_serviceUserId_revokedAt_idx"
  ON "service_users"."CareStartReadinessOverride"("serviceUserId", "revokedAt");

ALTER TABLE "service_users"."CareStartReadinessOverride"
  ADD CONSTRAINT "CareStartReadinessOverride_serviceUserId_fkey" FOREIGN KEY ("serviceUserId")
  REFERENCES "service_users"."ServiceUser"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

INSERT INTO "identity"."Permission" ("id", "key", "description", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid(), 'service_users.care_start.override',
       'Start care (make a person active, activate a care package, roster visits) when a hard care-start readiness gate is not met, with a reason',
       true, NOW(), NOW()
WHERE NOT EXISTS (SELECT 1 FROM "identity"."Permission" p WHERE p."key" = 'service_users.care_start.override');

INSERT INTO "identity"."RolePermission" ("id", "roleId", "permissionId", "createdAt")
SELECT gen_random_uuid(), r."id", p."id", NOW()
FROM "identity"."Role" r
JOIN "identity"."Permission" p ON p."key" = 'service_users.care_start.override'
WHERE r."name" IN ('Super Admin', 'Admin', 'Registered Manager', 'Manager')
  AND r."deletedAt" IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM "identity"."RolePermission" x WHERE x."roleId" = r."id" AND x."permissionId" = p."id"
  );
