-- RP-02: connecting, changing and removing referral / recruitment mailboxes, and the referral automation
-- settings that apply to every branch, are organisation-level. They now need crm.mailboxes.manage instead
-- of crm.manage (which branch managers hold). Create the permission and give it to the organisation-wide
-- roles that already run the CRM (Admin; Super Admin passes every permission anyway). Additive only:
-- an administrator can give it to another role from Roles & responsibilities ("Manage referral mailboxes").

INSERT INTO "identity"."Permission" ("id", "key", "description", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid(), 'crm.mailboxes.manage',
       'Connect, change and remove referral and recruitment mailboxes; change referral automation settings for every branch',
       true, NOW(), NOW()
WHERE NOT EXISTS (SELECT 1 FROM "identity"."Permission" p WHERE p."key" = 'crm.mailboxes.manage');

INSERT INTO "identity"."RolePermission" ("id", "roleId", "permissionId", "createdAt")
SELECT gen_random_uuid(), r."id", p."id", NOW()
FROM "identity"."Role" r
JOIN "identity"."Permission" p ON p."key" = 'crm.mailboxes.manage'
WHERE r."name" IN ('Super Admin', 'Admin')
  AND r."deletedAt" IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM "identity"."RolePermission" x WHERE x."roleId" = r."id" AND x."permissionId" = p."id"
  );
