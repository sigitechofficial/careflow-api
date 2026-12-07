import { isCompanyWideRoles, maxRolePrivilege, resolveScopeType } from './org-scope.types';
import { BRANCH_SCOPED_SYSTEM_ROLES, COMPANY_WIDE_SYSTEM_ROLES, SYSTEM_ROLE, SYSTEM_ROLE_RANK } from '../auth/system-roles';

describe('org-scope.types (by system key, QA-V4-001)', () => {
  it('maps Super Admin to platform scope', () => {
    expect(resolveScopeType([SYSTEM_ROLE.SUPER_ADMIN])).toBe('platform');
  });

  it('maps Admin and Master Staff Allocation to company scope', () => {
    expect(resolveScopeType([SYSTEM_ROLE.ADMIN])).toBe('company');
    expect(resolveScopeType([SYSTEM_ROLE.MASTER_STAFF_ALLOCATION])).toBe('company');
  });

  it('maps Branch Admin and Staff Allocation to branch scope', () => {
    expect(resolveScopeType([SYSTEM_ROLE.BRANCH_ADMIN])).toBe('branch');
    expect(resolveScopeType([SYSTEM_ROLE.STAFF_ALLOCATION])).toBe('branch');
  });

  it('maps Manager / HR / Care Coordinator to branch scope', () => {
    expect(resolveScopeType([SYSTEM_ROLE.MANAGER])).toBe('branch');
    expect(resolveScopeType([SYSTEM_ROLE.HR])).toBe('branch');
    expect(resolveScopeType([SYSTEM_ROLE.CARE_COORDINATOR])).toBe('branch');
    expect(isCompanyWideRoles([SYSTEM_ROLE.MANAGER])).toBe(false);
  });

  it('company-wide wins when Admin is combined with Staff Allocation', () => {
    expect(resolveScopeType([SYSTEM_ROLE.ADMIN, SYSTEM_ROLE.STAFF_ALLOCATION])).toBe('company');
  });

  it('a role NAME gives no scope: only the system key counts', () => {
    expect(resolveScopeType(['Admin', 'Super Admin'])).toBe('branch');
    expect(isCompanyWideRoles(['Admin'])).toBe(false);
    expect(maxRolePrivilege(['Super Admin'])).toBe(0);
  });

  it('prevents privilege escalation rank checks', () => {
    expect(maxRolePrivilege([SYSTEM_ROLE.BRANCH_ADMIN])).toBe(SYSTEM_ROLE_RANK.BRANCH_ADMIN);
    expect(maxRolePrivilege([SYSTEM_ROLE.ADMIN])).toBeGreaterThan(maxRolePrivilege([SYSTEM_ROLE.BRANCH_ADMIN]));
    expect(COMPANY_WIDE_SYSTEM_ROLES).toContain(SYSTEM_ROLE.ADMIN);
    expect(BRANCH_SCOPED_SYSTEM_ROLES).toContain(SYSTEM_ROLE.BRANCH_ADMIN);
    expect(BRANCH_SCOPED_SYSTEM_ROLES).toContain(SYSTEM_ROLE.MANAGER);
  });
});
