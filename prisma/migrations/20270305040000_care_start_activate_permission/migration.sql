-- RP-63: starting care is a manager's decision, separate from editing any status.
--
-- Until now making a person Active (dashboard "Make active") and re-admitting a discharged person
-- needed service_users.status.update, which only Super Admin holds, while the managers who start care
-- (Registered Manager, Manager) held the care-start override permission but could not use it there.
--
-- New permission service_users.care_start.activate: POST /service-users/:id/activate (readiness checks,
-- manager override with a reason) and POST /service-users/:id/readmit. Given to the same roles as
-- service_users.care_start.override (Super Admin, Admin, Registered Manager, Manager) — every role that
-- already holds the override permission, found from the data rather than by name, so a custom role an
-- organisation gave the override to can also start care. service_users.status.update (any status) is
-- unchanged and stays with Super Admin. Additive only.

INSERT INTO "identity"."Permission" ("id", "key", "description", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid(), 'service_users.care_start.activate',
       'Make a person active (care-start readiness checks apply) and re-admit a discharged person',
       true, NOW(), NOW()
WHERE NOT EXISTS (SELECT 1 FROM "identity"."Permission" p WHERE p."key" = 'service_users.care_start.activate');

INSERT INTO "identity"."RolePermission" ("id", "roleId", "permissionId", "createdAt")
SELECT gen_random_uuid(), r."id", act."id", NOW()
FROM "identity"."Role" r
JOIN "identity"."Permission" act ON act."key" = 'service_users.care_start.activate'
WHERE r."deletedAt" IS NULL
  AND (
    r."name" IN ('Super Admin', 'Admin', 'Registered Manager', 'Manager')
    OR EXISTS (
      SELECT 1
      FROM "identity"."RolePermission" rp
      JOIN "identity"."Permission" ov ON ov."id" = rp."permissionId" AND ov."key" = 'service_users.care_start.override'
      WHERE rp."roleId" = r."id"
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM "identity"."RolePermission" x WHERE x."roleId" = r."id" AND x."permissionId" = act."id"
  );
