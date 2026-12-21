-- I-7 (admin findings, 15 Dec 2026): nothing could mark an incident "Highly confidential".
--
-- New permission incidents.set_privacy: choose the privacy of an incident on the report and
-- correction forms. The API never lets anyone choose a level above what they can view, and lowering
-- a level also needs incidents.view_highly_confidential, so this key alone gives no extra access.
--
-- Given to Super Admin and Admin, and to every role that can both correct incidents and view
-- confidential ones (Manager and Registered Manager by default). With the default split a Manager can
-- set Restricted; only the Registered Manager, Admin and Super Admin can set Highly confidential.
--
-- Additive only. No incident changes level.

INSERT INTO "identity"."Permission" ("id", "key", "description", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid(), 'incidents.set_privacy',
       'Set the privacy of an incident (Normal, Restricted, Highly confidential), up to the level the person can view',
       true, NOW(), NOW()
WHERE NOT EXISTS (SELECT 1 FROM "identity"."Permission" p WHERE p."key" = 'incidents.set_privacy');

INSERT INTO "identity"."RolePermission" ("id", "roleId", "permissionId", "createdAt")
SELECT gen_random_uuid(), r."id", p."id", NOW()
FROM "identity"."Role" r
JOIN "identity"."Permission" p ON p."key" = 'incidents.set_privacy'
WHERE r."deletedAt" IS NULL
  AND (
    r."systemKey" IN ('SUPER_ADMIN', 'ADMIN')
    OR (
      SELECT COUNT(DISTINCT xp."key") FROM "identity"."RolePermission" x
      JOIN "identity"."Permission" xp ON xp."id" = x."permissionId"
      WHERE x."roleId" = r."id" AND xp."key" IN ('incidents.correct', 'incidents.view_confidential')
    ) = 2
  )
  AND NOT EXISTS (
    SELECT 1 FROM "identity"."RolePermission" x WHERE x."roleId" = r."id" AND x."permissionId" = p."id"
  );
