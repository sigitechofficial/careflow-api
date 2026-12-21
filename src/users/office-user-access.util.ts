import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  COMPANY_WIDE_SYSTEM_ROLES,
  SYSTEM_ROLE,
} from '../common/auth/system-roles';

/** Care policies › Staff records › "Office users with no access". */
export const OFFICE_USER_NO_ACCESS_RULE = 'OFFICE_USER_NO_ACCESS';
export const OFFICE_USER_NO_ACCESS_CODE = 'OFFICE_USER_NO_ACCESS';
export type OfficeUserNoAccessMode = 'WARN' | 'REFUSE';

/** U-2: why an office user would sign in and find nothing. */
export type OfficeUserAccessGap = 'NO_ROLE' | 'NO_BRANCH';

export const OFFICE_USER_ACCESS_GAP_MESSAGE: Record<
  OfficeUserAccessGap,
  string
> = {
  NO_ROLE:
    'No role is chosen, so this person could sign in but not open anything.',
  NO_BRANCH:
    'No branch is chosen, so this person could sign in but not see any records.',
};

/**
 * Same rules as sign-in (UsersService.getAuthContext): no role gives no permissions; company-wide roles see every
 * branch; any other role sees its own branches, else the branches on the staff record with the same email. An
 * independent reviewer sees only the surveys they were given, so needs no branch.
 */
export function officeUserAccessGap(p: {
  roleCount: number;
  roleKeys: readonly string[];
  branchCount: number;
  staffRecordBranchCount?: number;
}): OfficeUserAccessGap | null {
  if (p.roleCount === 0) return 'NO_ROLE';
  if (
    p.roleKeys.some((k) =>
      (COMPANY_WIDE_SYSTEM_ROLES as readonly string[]).includes(k),
    )
  ) {
    return null;
  }
  if (p.roleCount === 1 && p.roleKeys[0] === SYSTEM_ROLE.INDEPENDENT_REVIEWER) {
    return null;
  }
  return p.branchCount || p.staffRecordBranchCount ? null : 'NO_BRANCH';
}

/** Refuses the save, or asks the office to confirm it, as the policy says. */
export function assertOfficeUserAccess(
  gap: OfficeUserAccessGap | null,
  mode: OfficeUserNoAccessMode,
  confirmed: boolean,
): void {
  if (!gap) return;
  const message = OFFICE_USER_ACCESS_GAP_MESSAGE[gap];
  if (mode === 'REFUSE') {
    throw new BadRequestException({
      code: OFFICE_USER_NO_ACCESS_CODE,
      gap,
      canConfirm: false,
      message: `${message} ${gap === 'NO_ROLE' ? 'Choose at least one role.' : 'Choose at least one branch.'}`,
    });
  }
  if (!confirmed) {
    throw new ConflictException({
      code: OFFICE_USER_NO_ACCESS_CODE,
      gap,
      canConfirm: true,
      message: `${message} Save anyway?`,
    });
  }
}
