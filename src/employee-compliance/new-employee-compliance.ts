import { EmployeeComplianceStatus } from '@prisma/client';
import { SYSTEM_ROLE, holdsAnySystemRole, type HasRoleKeys, type SystemRoleKey } from '../common/auth/system-roles';

/**
 * SET-2: "New employees must complete their compliance first" (General settings › Employee).
 * An employee added after it was switched on can't be given visits until each required item is in date and, where the
 * item needs checking, approved. Everyone added before that day keeps the organisation's usual compliance rule.
 */
export type NewEmployeeComplianceRule = {
  enabled: boolean;
  /** When it was switched on; only employees added from then on are covered. */
  from: Date | null;
  /** ROLE_WORK_AREA: every required item for their role and work area. CITIZENSHIP: their right-to-work items only. */
  requiredBy: 'ROLE_WORK_AREA' | 'CITIZENSHIP';
  approval: 'MANAGER_APPROVAL' | 'HR_APPROVAL';
};

export const NEW_EMPLOYEE_COMPLIANCE_SELECT = {
  mandateComplianceForNewEmployees: true,
  mandateComplianceForNewEmployeesFrom: true,
  complianceRequiredBy: true,
  complianceApprovalForNewEmployee: true,
} as const;

export function parseNewEmployeeComplianceRule(
  row:
    | {
        mandateComplianceForNewEmployees?: boolean | null;
        mandateComplianceForNewEmployeesFrom?: Date | null;
        complianceRequiredBy?: string | null;
        complianceApprovalForNewEmployee?: string | null;
      }
    | null
    | undefined,
): NewEmployeeComplianceRule {
  return {
    enabled: row?.mandateComplianceForNewEmployees === true,
    from: row?.mandateComplianceForNewEmployeesFrom ?? null,
    requiredBy: row?.complianceRequiredBy === 'CITIZENSHIP' ? 'CITIZENSHIP' : 'ROLE_WORK_AREA',
    approval: row?.complianceApprovalForNewEmployee === 'HR_APPROVAL' ? 'HR_APPROVAL' : 'MANAGER_APPROVAL',
  };
}

/** Is this employee held to the rule? Without a start day nobody is (it never reaches back). */
export function isUnderNewEmployeeRule(
  rule: NewEmployeeComplianceRule,
  createdAt: Date | null | undefined,
): boolean {
  return Boolean(rule.enabled && rule.from && createdAt && createdAt.getTime() >= rule.from.getTime());
}

/** The items that show someone may work in the UK. */
export const RIGHT_TO_WORK_ITEM_CODES: ReadonlySet<string> = new Set([
  'RIGHT_TO_WORK',
  'ID_PASSPORT',
  'BIOMETRIC_CARD',
  'EMPLOYEE_SHARE_CODE',
  'HOME_OFFICE_LETTER',
]);

export function ruleCoversItem(rule: NewEmployeeComplianceRule, typeCode: string | null | undefined): boolean {
  return rule.requiredBy === 'ROLE_WORK_AREA' || RIGHT_TO_WORK_ITEM_CODES.has((typeCode ?? '').toUpperCase());
}

/** Why an item still holds a new employee back, in words; null when it is done. */
export function newEmployeeItemGap(
  status: EmployeeComplianceStatus,
  approval: NewEmployeeComplianceRule['approval'],
): string | null {
  switch (status) {
    case EmployeeComplianceStatus.VALID:
    case EmployeeComplianceStatus.EXPIRING_SOON:
    case EmployeeComplianceStatus.NO_LONGER_REQUIRED:
    case EmployeeComplianceStatus.NOT_REQUIRED:
      return null;
    case EmployeeComplianceStatus.PENDING_REVIEW:
    case EmployeeComplianceStatus.SUBMITTED:
      return approval === 'HR_APPROVAL' ? 'waiting for HR to approve' : 'waiting for a manager to approve';
    case EmployeeComplianceStatus.EXPIRED:
      return 'expired';
    case EmployeeComplianceStatus.REJECTED:
      return 'rejected';
    default:
      return 'missing';
  }
}

const MANAGER_APPROVERS: readonly SystemRoleKey[] = [
  SYSTEM_ROLE.SUPER_ADMIN,
  SYSTEM_ROLE.ADMIN,
  SYSTEM_ROLE.BRANCH_ADMIN,
  SYSTEM_ROLE.REGISTERED_MANAGER,
  SYSTEM_ROLE.MANAGER,
];
const HR_APPROVERS: readonly SystemRoleKey[] = [SYSTEM_ROLE.SUPER_ADMIN, SYSTEM_ROLE.ADMIN, SYSTEM_ROLE.HR];

/** May this person approve (or waive) a new employee's items? The role's own permission is checked as well. */
export function mayApproveNewEmployeeItem(rule: NewEmployeeComplianceRule, actor: HasRoleKeys): boolean {
  return holdsAnySystemRole(actor, rule.approval === 'HR_APPROVAL' ? HR_APPROVERS : MANAGER_APPROVERS);
}

export function approverRefusal(rule: NewEmployeeComplianceRule): string {
  return rule.approval === 'HR_APPROVAL'
    ? 'HR must approve a new employee’s compliance items (General settings › Employee › Who approves a new employee’s compliance).'
    : 'A manager must approve a new employee’s compliance items (General settings › Employee › Who approves a new employee’s compliance).';
}
