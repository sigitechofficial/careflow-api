-- RP-05: reopening a lost enquiry is a manager's decision (with a reason, audited as enquiry_reopened).
-- New permission crm.enquiries.reopen, given to the roles that manage the pipeline and already decide
-- care start: Super Admin, Admin, Registered Manager, Manager. Additive only.

INSERT INTO "identity"."Permission" ("id", "key", "description", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid(), 'crm.enquiries.reopen',
       'Reopen a lost enquiry at an open stage, with a reason',
       true, NOW(), NOW()
WHERE NOT EXISTS (SELECT 1 FROM "identity"."Permission" p WHERE p."key" = 'crm.enquiries.reopen');

INSERT INTO "identity"."RolePermission" ("id", "roleId", "permissionId", "createdAt")
SELECT gen_random_uuid(), r."id", p."id", NOW()
FROM "identity"."Role" r
JOIN "identity"."Permission" p ON p."key" = 'crm.enquiries.reopen'
WHERE r."name" IN ('Super Admin', 'Admin', 'Registered Manager', 'Manager')
  AND r."deletedAt" IS NULL
  AND NOT EXISTS (SELECT 1 FROM "identity"."RolePermission" x WHERE x."roleId" = r."id" AND x."permissionId" = p."id");
