-- Prescribing against a recorded allergy (JRY-134): a setting and a manager override permission.
ALTER TABLE "identity"."OrganisationGeneralSettings"
  ADD COLUMN "marAllergyConflictMode" VARCHAR(16) NOT NULL DEFAULT 'BLOCK';

ALTER TABLE "identity"."OrganisationGeneralSettings"
  ADD CONSTRAINT "OrganisationGeneralSettings_marAllergyConflictMode_chk"
  CHECK ("marAllergyConflictMode" IN ('BLOCK', 'WARN'));

INSERT INTO "identity"."Permission" ("id", "key", "description", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid(), 'service_users.medications.allergy_override',
       'Manager override: prescribe a medicine in the class of a recorded allergy, with a reason (audited)',
       true, NOW(), NOW()
WHERE NOT EXISTS (
  SELECT 1 FROM "identity"."Permission" p WHERE p."key" = 'service_users.medications.allergy_override'
);

INSERT INTO "identity"."RolePermission" ("id", "roleId", "permissionId", "createdAt")
SELECT gen_random_uuid(), r."id", p."id", NOW()
FROM "identity"."Role" r
JOIN "identity"."Permission" p ON p."key" = 'service_users.medications.allergy_override'
WHERE r."deletedAt" IS NULL
  AND r."name" IN ('Super Admin', 'Admin', 'Registered Manager', 'Manager')
  AND NOT EXISTS (
    SELECT 1 FROM "identity"."RolePermission" x WHERE x."roleId" = r."id" AND x."permissionId" = p."id"
  );
