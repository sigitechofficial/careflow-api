-- R-1 / R-2 (admin findings, 14-15 Dec 2026): the two management roles were built separately.
--
-- R-2: Manager had none of the management oversight permissions (training, policy review and audit,
--      staff compliance checks, alerts). It is given them here (MANAGEMENT_OVERSIGHT_KEYS in
--      prisma/seeds/additional-roles.seed.ts; keep the two in step: a spec compares them).
-- R-1: the Registered Manager, the person CQC holds accountable, was created once as a filtered copy
--      of Manager, so it lacked CQC evidence, care plan approval, invoice and rate approvals, payroll,
--      record deletes and everything given to Manager since. It is given every permission the Manager
--      role holds now (except the explicit-grant powers: authorising pay, settling payouts, closing
--      payroll...) plus the Registered Manager only keys (REGISTERED_MANAGER_ONLY_KEYS):
--      highly confidential incidents, recording a CQC notification as sent, the CQC evidence pack
--      export, approving and publishing policies.
--
-- New permission cqc_notifications.submit: recording that a notification was sent (until now part of
-- cqc_notifications.manage). Given to Super Admin, Admin and the Registered Manager, and to every role
-- that can manage notifications today, Manager included, so nobody loses "Record submission" on
-- deploy (decided 15 Dec 2026: nothing is taken away from an existing Manager; the office can untick
-- it in Roles & permissions). New organisations: the seed never gives it to Manager (no roles exist
-- yet when this runs on an empty database).
--
-- Additive only: nothing is taken away from any role. Built-in roles are found by their immutable
-- system key (QA-V4-001), never by name.

-- 1. The new permission.
INSERT INTO "identity"."Permission" ("id", "key", "description", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid(), 'cqc_notifications.submit',
       'Record that a CQC statutory notification was sent (Registered Manager)',
       true, NOW(), NOW()
WHERE NOT EXISTS (SELECT 1 FROM "identity"."Permission" p WHERE p."key" = 'cqc_notifications.submit');

-- 2. Who records submissions: Super Admin, Admin, and every role that manages notifications today.
INSERT INTO "identity"."RolePermission" ("id", "roleId", "permissionId", "createdAt")
SELECT gen_random_uuid(), r."id", p."id", NOW()
FROM "identity"."Role" r
JOIN "identity"."Permission" p ON p."key" = 'cqc_notifications.submit'
WHERE r."deletedAt" IS NULL
  AND (
    r."systemKey" IN ('SUPER_ADMIN', 'ADMIN')
    OR EXISTS (
      SELECT 1 FROM "identity"."RolePermission" x
      JOIN "identity"."Permission" xp ON xp."id" = x."permissionId"
      WHERE x."roleId" = r."id" AND xp."key" = 'cqc_notifications.manage'
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM "identity"."RolePermission" x WHERE x."roleId" = r."id" AND x."permissionId" = p."id"
  );

-- 3. Manager: the oversight permissions.
INSERT INTO "identity"."RolePermission" ("id", "roleId", "permissionId", "createdAt")
SELECT gen_random_uuid(), r."id", p."id", NOW()
FROM "identity"."Role" r
JOIN "identity"."Permission" p ON p."key" IN (
  SELECT k FROM (VALUES
    ('learning.dashboard.read'),
    ('learning.me.read'),
    ('learning.me.progress'),
    ('learning.assignments.read'),
    ('learning.assignments.manage'),
    ('learning.categories.read'),
    ('learning.courses.read'),
    ('learning.certificates.read'),
    ('learning.certificates.manage'),
    ('learning.competencies.read'),
    ('learning.compliance.read'),
    ('learning.compliance.export'),
    ('learning.external_training.read'),
    ('learning.external_training.manage'),
    ('learning.training_events.read'),
    ('learning.training_events.manage'),
    ('learning.reports.read'),
    ('learning.reports.export'),
    ('policies.read'),
    ('policies.review'),
    ('policies.audit.read'),
    ('policies.acknowledgements.me'),
    ('policies.acknowledgements.manage'),
    ('incidents.view_confidential'),
    ('employees.read'),
    ('employees.documents.read'),
    ('employees.reports.read'),
    ('employees.compliance.read'),
    ('employees.compliance.create'),
    ('employees.compliance.update'),
    ('employees.compliance.verify'),
    ('employees.compliance.reject'),
    ('employees.compliance.documents.upload'),
    ('employees.compliance.documents.download'),
    ('employees.compliance.reports.read'),
    ('employees.compliance.reports.export'),
    ('alerts.read'),
    ('alerts.acknowledge'),
    ('alerts.assign'),
    ('alerts.resolve'),
    ('alerts.dismiss'),
    ('alerts.update'),
    ('hours_approvals.read'),
    ('hours_approvals.manage'),
    ('surveys.read'),
    ('surveys.manage'),
    ('surveys.respond'),
    ('audit_logs.read')
  ) AS v(k)
)
WHERE r."systemKey" = 'MANAGER'
  AND r."deletedAt" IS NULL
  AND p."deletedAt" IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM "identity"."RolePermission" x WHERE x."roleId" = r."id" AND x."permissionId" = p."id"
  );

-- 4. Registered Manager: everything Manager holds (after step 3), except explicit-grant powers.
INSERT INTO "identity"."RolePermission" ("id", "roleId", "permissionId", "createdAt")
SELECT gen_random_uuid(), rm."id", mp."permissionId", NOW()
FROM "identity"."Role" rm
JOIN "identity"."Role" m ON m."systemKey" = 'MANAGER' AND m."deletedAt" IS NULL
JOIN "identity"."RolePermission" mp ON mp."roleId" = m."id"
JOIN "identity"."Permission" p ON p."id" = mp."permissionId"
WHERE rm."systemKey" = 'REGISTERED_MANAGER'
  AND rm."deletedAt" IS NULL
  AND p."deletedAt" IS NULL
  AND p."key" NOT IN (
    'billing.payroll_runs.approve',
    'billing.employee_payouts.approve',
    'billing.employee_payouts.settle',
    'billing.financial_reset',
    'payroll.runs.close',
    'payroll.runs.reopen',
    'payroll.pay_agreements.approve',
    'audit_logs.delete'
  )
  AND NOT EXISTS (
    SELECT 1 FROM "identity"."RolePermission" x WHERE x."roleId" = rm."id" AND x."permissionId" = mp."permissionId"
  );

-- 5. Registered Manager: the oversight and Registered Manager only permissions.
INSERT INTO "identity"."RolePermission" ("id", "roleId", "permissionId", "createdAt")
SELECT gen_random_uuid(), r."id", p."id", NOW()
FROM "identity"."Role" r
JOIN "identity"."Permission" p ON p."key" IN (
  SELECT k FROM (VALUES
    ('learning.dashboard.read'),
    ('learning.me.read'),
    ('learning.me.progress'),
    ('learning.assignments.read'),
    ('learning.assignments.manage'),
    ('learning.categories.read'),
    ('learning.courses.read'),
    ('learning.certificates.read'),
    ('learning.certificates.manage'),
    ('learning.competencies.read'),
    ('learning.compliance.read'),
    ('learning.compliance.export'),
    ('learning.external_training.read'),
    ('learning.external_training.manage'),
    ('learning.training_events.read'),
    ('learning.training_events.manage'),
    ('learning.reports.read'),
    ('learning.reports.export'),
    ('policies.read'),
    ('policies.review'),
    ('policies.audit.read'),
    ('policies.acknowledgements.me'),
    ('policies.acknowledgements.manage'),
    ('incidents.view_confidential'),
    ('employees.read'),
    ('employees.documents.read'),
    ('employees.reports.read'),
    ('employees.compliance.read'),
    ('employees.compliance.create'),
    ('employees.compliance.update'),
    ('employees.compliance.verify'),
    ('employees.compliance.reject'),
    ('employees.compliance.documents.upload'),
    ('employees.compliance.documents.download'),
    ('employees.compliance.reports.read'),
    ('employees.compliance.reports.export'),
    ('alerts.read'),
    ('alerts.acknowledge'),
    ('alerts.assign'),
    ('alerts.resolve'),
    ('alerts.dismiss'),
    ('alerts.update'),
    ('hours_approvals.read'),
    ('hours_approvals.manage'),
    ('surveys.read'),
    ('surveys.manage'),
    ('surveys.respond'),
    ('audit_logs.read'),
    ('incidents.view_highly_confidential'),
    ('cqc_notifications.submit'),
    ('cqc_evidence.export'),
    ('policies.approve'),
    ('policies.publish')
  ) AS v(k)
)
WHERE r."systemKey" = 'REGISTERED_MANAGER'
  AND r."deletedAt" IS NULL
  AND p."deletedAt" IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM "identity"."RolePermission" x WHERE x."roleId" = r."id" AND x."permissionId" = p."id"
  );
