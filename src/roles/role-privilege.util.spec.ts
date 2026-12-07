import {
  PrivilegeEscalationError,
  assertCanAssignRoles,
  assertCanChangeRoleDefinitions,
  assertCanEditRole,
  assertCanGrantPermissions,
  assertCanManageUser,
  permissionsBeyondActor,
} from './role-privilege.util';

const G = 'branch-g';
const M = 'branch-m';
const SUPER = { id: 's', roleKeys: ['SUPER_ADMIN'], permissions: [], assignedLocationIds: null };
const ADMIN = { id: 'a', roleKeys: ['ADMIN'], permissions: ['roles.manage', 'users.create', 'crm.manage'], assignedLocationIds: null };
const BRANCH = { id: 'b', roleKeys: ['BRANCH_ADMIN'], permissions: ['roles.manage', 'users.create'], assignedLocationIds: [G] };
const NO_BRANCH = { ...BRANCH, assignedLocationIds: [] as string[] };

const refused = (fn: () => void, code: string) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(PrivilegeEscalationError);
    expect((e as PrivilegeEscalationError).code).toBe(code);
    return;
  }
  throw new Error(`expected refusal ${code}`);
};

describe('role-privilege.util (QA-V4-001)', () => {
  it('a Super Admin holds every permission; others only their own', () => {
    expect(permissionsBeyondActor(SUPER, ['audit_logs.delete'])).toEqual([]);
    expect(permissionsBeyondActor(ADMIN, ['crm.manage', 'audit_logs.delete'])).toEqual(['audit_logs.delete']);
  });

  it('role definitions need company-wide scope (an empty branch list is still branch-limited)', () => {
    expect(() => assertCanChangeRoleDefinitions(ADMIN)).not.toThrow();
    refused(() => assertCanChangeRoleDefinitions(BRANCH), 'ROLE_DEFINITION_NEEDS_COMPANY_SCOPE');
    refused(() => assertCanChangeRoleDefinitions(NO_BRANCH), 'ROLE_DEFINITION_NEEDS_COMPANY_SCOPE');
  });

  it('company-wide built-in roles are edited by a Super Admin only; others never above the actor', () => {
    refused(() => assertCanEditRole(ADMIN, { name: 'Admin', systemKey: 'ADMIN', permissionKeys: [] }), 'COMPANY_WIDE_ROLE_SUPER_ADMIN_ONLY');
    refused(() => assertCanEditRole(ADMIN, { name: 'Master Staff Allocation', systemKey: 'MASTER_STAFF_ALLOCATION', permissionKeys: [] }), 'COMPANY_WIDE_ROLE_SUPER_ADMIN_ONLY');
    refused(() => assertCanEditRole(ADMIN, { name: 'Ops', systemKey: null, permissionKeys: ['payroll.runs.close'] }), 'ROLE_ABOVE_ACTOR');
    expect(() => assertCanEditRole(SUPER, { name: 'Super Admin', systemKey: 'SUPER_ADMIN', permissionKeys: ['x'] })).not.toThrow();
  });

  it('nobody grants a permission they do not hold', () => {
    refused(() => assertCanGrantPermissions(ADMIN, 'Ops', ['permissions.manage']), 'PERMISSION_ABOVE_ACTOR');
    expect(() => assertCanGrantPermissions(ADMIN, 'Ops', ['crm.manage'])).not.toThrow();
  });

  it('assigning: company-wide roles by Super Admin only, rank and permissions within the actor', () => {
    refused(() => assertCanAssignRoles(BRANCH, [{ name: 'Admin', systemKey: 'ADMIN', permissionKeys: [] }]), 'COMPANY_WIDE_ROLE_SUPER_ADMIN_ONLY');
    refused(() => assertCanAssignRoles(ADMIN, [{ name: 'Master Staff Allocation', systemKey: 'MASTER_STAFF_ALLOCATION', permissionKeys: [] }]), 'COMPANY_WIDE_ROLE_SUPER_ADMIN_ONLY');
    const MANAGER = { id: 'm', roleKeys: ['MANAGER'], permissions: ['roles.manage'], assignedLocationIds: [G] };
    refused(() => assertCanAssignRoles(MANAGER, [{ name: 'Branch Admin', systemKey: 'BRANCH_ADMIN', permissionKeys: [] }]), 'ROLE_RANK_ABOVE_ACTOR');
    refused(() => assertCanAssignRoles(BRANCH, [{ name: 'Ops', systemKey: null, permissionKeys: ['crm.manage'] }]), 'ROLE_PERMISSIONS_ABOVE_ACTOR');
    // built-in roles below the actor are judged by rank, whatever permissions the organisation gave them
    expect(() => assertCanAssignRoles(BRANCH, [{ name: 'Carer/Domestic', systemKey: 'CARER_DOMESTIC', permissionKeys: ['service_users.medications.administer'] }])).not.toThrow();
    expect(() => assertCanAssignRoles(SUPER, [{ name: 'Admin', systemKey: 'ADMIN', permissionKeys: ['anything'] }])).not.toThrow();
  });

  it('a role NAMED like a built-in role carries no rank (custom roles are judged by their permissions)', () => {
    const renamed = { name: 'Admin', systemKey: null, permissionKeys: [] };
    expect(() => assertCanAssignRoles(BRANCH, [renamed])).not.toThrow();
    const fakeAdminActor = { ...BRANCH, roles: ['Admin'], roleKeys: [] };
    refused(() => assertCanAssignRoles(fakeAdminActor, [{ name: 'Branch Admin', systemKey: 'BRANCH_ADMIN', permissionKeys: [] }]), 'ROLE_RANK_ABOVE_ACTOR');
  });

  it('managing a user: never a Super Admin, never above the actor, only inside the actor branches', () => {
    refused(() => assertCanManageUser(ADMIN, { roleKeys: ['SUPER_ADMIN'], customRolePermissionKeys: [], locationIds: [] }), 'TARGET_SUPER_ADMIN');
    refused(() => assertCanManageUser(BRANCH, { roleKeys: ['ADMIN'], customRolePermissionKeys: [], locationIds: [] }), 'TARGET_RANK_ABOVE_ACTOR');
    refused(() => assertCanManageUser(BRANCH, { roleKeys: [], customRolePermissionKeys: ['crm.manage'], locationIds: [G] }), 'TARGET_PERMISSIONS_ABOVE_ACTOR');
    // self-service permissions (own notifications, *.me) give no power over others
    expect(() => assertCanManageUser(BRANCH, { roleKeys: [], customRolePermissionKeys: ['notifications.dismiss', 'policies.acknowledgements.me'], locationIds: [G] })).not.toThrow();
    refused(() => assertCanManageUser(BRANCH, { roleKeys: [], customRolePermissionKeys: [], locationIds: [G, M] }), 'TARGET_OUTSIDE_BRANCH_SCOPE');
    refused(() => assertCanManageUser(NO_BRANCH, { roleKeys: [], customRolePermissionKeys: [], locationIds: [G] }), 'TARGET_OUTSIDE_BRANCH_SCOPE');
    // a carer whose built-in role carries permissions the Branch Admin lacks is still below it by rank
    expect(() => assertCanManageUser(BRANCH, { roleKeys: ['CARER_DOMESTIC'], customRolePermissionKeys: [], locationIds: [G] })).not.toThrow();
    expect(() => assertCanManageUser(BRANCH, { roleKeys: [], customRolePermissionKeys: [], locationIds: [] })).not.toThrow();
  });
});
