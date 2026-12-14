import type { PrismaClient } from '@prisma/client';

/**
 * QA-V4-001: built-in roles and their immutable system keys.
 * Implementation lives here so `prisma db seed` can run without `src/`; the app re-exports it from
 * src/common/auth/system-roles.ts. Keep the list in step with migration 20270308000000_role_system_keys.
 */
export const SYSTEM_ROLE = {
  SUPER_ADMIN: 'SUPER_ADMIN',
  ADMIN: 'ADMIN',
  BRANCH_ADMIN: 'BRANCH_ADMIN',
  MASTER_STAFF_ALLOCATION: 'MASTER_STAFF_ALLOCATION',
  STAFF_ALLOCATION: 'STAFF_ALLOCATION',
  REGISTERED_MANAGER: 'REGISTERED_MANAGER',
  MANAGER: 'MANAGER',
  CARE_COORDINATOR: 'CARE_COORDINATOR',
  HR: 'HR',
  SENIOR_CARER_NURSE: 'SENIOR_CARER_NURSE',
  CARER_DOMESTIC: 'CARER_DOMESTIC',
  CQC_INSPECTOR: 'CQC_INSPECTOR',
  PAYROLL_APPROVER: 'PAYROLL_APPROVER',
  ACCOUNTANT: 'ACCOUNTANT',
  PRIVACY_OFFICER: 'PRIVACY_OFFICER',
  INDEPENDENT_REVIEWER: 'INDEPENDENT_REVIEWER',
} as const;

export type SystemRoleKey = (typeof SYSTEM_ROLE)[keyof typeof SYSTEM_ROLE];

/** Canonical display name of each built-in role (as the seed creates it; immutable in the database). */
export const SYSTEM_ROLE_NAME: Readonly<Record<SystemRoleKey, string>> = {
  SUPER_ADMIN: 'Super Admin',
  ADMIN: 'Admin',
  BRANCH_ADMIN: 'Branch Admin',
  MASTER_STAFF_ALLOCATION: 'Master Staff Allocation',
  STAFF_ALLOCATION: 'Staff Allocation',
  REGISTERED_MANAGER: 'Registered Manager',
  MANAGER: 'Manager',
  CARE_COORDINATOR: 'Care Coordinator',
  HR: 'HR',
  SENIOR_CARER_NURSE: 'Senior Carer/Nurse',
  CARER_DOMESTIC: 'Carer/Domestic',
  CQC_INSPECTOR: 'CQC Inspector',
  PAYROLL_APPROVER: 'Payroll Approver',
  ACCOUNTANT: 'Accountant',
  PRIVACY_OFFICER: 'Privacy Officer',
  INDEPENDENT_REVIEWER: 'Independent reviewer',
};

/**
 * Give each built-in role the seed created its system key (fresh databases: the migration ran before
 * the roles existed). Only sets a key that is missing, on the role with the canonical name, and only
 * when no role holds that key yet. The database trigger allows this only with the transaction-local
 * setting careflow.assign_system_role_key = 'on'.
 */
export async function ensureSystemRoleKeys(prisma: PrismaClient): Promise<void> {
  for (const [key, name] of Object.entries(SYSTEM_ROLE_NAME)) {
    await prisma.$transaction([
      prisma.$executeRaw`SELECT set_config('careflow.assign_system_role_key', 'on', true)`,
      prisma.$executeRaw`
        UPDATE "identity"."Role" SET "systemKey" = ${key}, "updatedAt" = NOW()
        WHERE "name" = ${name} AND "systemKey" IS NULL
          AND NOT EXISTS (SELECT 1 FROM "identity"."Role" x WHERE x."systemKey" = ${key})`,
    ]);
  }
}
