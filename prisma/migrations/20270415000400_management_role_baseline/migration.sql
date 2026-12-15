-- R-1 / R-2 (admin findings, 14 Dec 2026): the two management roles were built separately.
--
-- R-2: Manager had none of the management oversight permissions (training, policy approval, staff
--      compliance checks, alerts, highly confidential incidents). It is given them here
--      (MANAGEMENT_OVERSIGHT_KEYS in prisma/seeds/additional-roles.seed.ts; keep the two in step).
-- R-1: the Registered Manager, the person CQC holds accountable, was created once as a filtered copy
--      of Manager, so it lacked CQC evidence, care plan approval, invoice and rate approvals, payroll
--      read, record deletes and everything given to Manager since. It is given every permission the
--      Manager role holds now, except the powers that are only ever given on purpose
--      (EXPLICIT_GRANT_PERMISSIONS: authorising pay, settling payouts, closing payroll...).
--
-- Additive only: nothing is taken away from either role, so changes the office made are kept.
-- Roles are found by their immutable system key (QA-V4-001), never by name.

-- 1. Manager: the oversight permissions.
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
    ('policies.approve'),
    ('policies.publish'),
    ('policies.audit.read'),
    ('policies.acknowledgements.me'),
    ('policies.acknowledgements.manage'),
    ('incidents.view_confidential'),
    ('incidents.view_highly_confidential'),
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

-- 2. Registered Manager: everything Manager holds (after step 1), except explicit-grant powers.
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
