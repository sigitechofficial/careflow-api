-- RP-40: invoice runs, payments and organisation billing configuration (organisation funders, organisation /
-- funder / service-type charge cards, the bank holiday calendar) cover every branch. Branch-limited users
-- now reach them only with billing.scope.organisation ("WHERE, not WHAT", like payroll.scope.organisation);
-- they keep the branch-filtered invoice run list and their own people's invoices without it.
-- Create the permission and give it to the roles that are company-wide today (Super Admin, Admin, Master
-- Staff Allocation: they see every branch already, the grant makes the access explicit). Additive only:
-- an administrator gives it to another role from Roles & responsibilities ("Invoices & funder billing").

INSERT INTO "identity"."Permission" ("id", "key", "description", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid(), 'billing.scope.organisation',
       'Invoice runs, payments and organisation billing settings for every branch (for a user otherwise limited to their branches)',
       true, NOW(), NOW()
WHERE NOT EXISTS (SELECT 1 FROM "identity"."Permission" p WHERE p."key" = 'billing.scope.organisation');

INSERT INTO "identity"."RolePermission" ("id", "roleId", "permissionId", "createdAt")
SELECT gen_random_uuid(), r."id", p."id", NOW()
FROM "identity"."Role" r
JOIN "identity"."Permission" p ON p."key" = 'billing.scope.organisation'
WHERE r."name" IN ('Super Admin', 'Admin', 'Master Staff Allocation')
  AND r."deletedAt" IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM "identity"."RolePermission" x WHERE x."roleId" = r."id" AND x."permissionId" = p."id"
  );
