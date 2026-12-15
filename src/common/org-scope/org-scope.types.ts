import {
  BRANCH_SCOPED_SYSTEM_ROLES,
  COMPANY_WIDE_SYSTEM_ROLES,
  SYSTEM_ROLE,
  maxSystemRoleRank,
} from '../auth/system-roles';

/**
 * Approach A organizational scope (single-tenant company per deployment).
 *
 * Role → WHAT (via Permission keys). Scope → WHERE (locations / branches).
 * Existing display names are preserved; new roles are additive.
 */

export type OrgScopeType = 'platform' | 'company' | 'branch';

export type OrgScope = {
  /** Super Admin: no company/branch restriction. */
  platformWide: boolean;
  /** Company-wide within this deployment (Admin, Master Staff Allocation, legacy roles). */
  companyWide: boolean;
  /**
   * null = all locations in the company (unrestricted within tenant).
   * string[] = must filter to these Location ids (branch scope).
   */
  locationIds: string[] | null;
  scopeType: OrgScopeType;
  /** Display names of the roles held (for messages only, never for privilege). */
  roles: string[];
  /** System keys of the built-in roles held: the only role identity used for privilege. */
  roleKeys: string[];
  permissions: string[];
  /** The signed-in office user (set by `fromRequestUser`); used for "staff I added" visibility. */
  userId?: string;
  /**
   * SET-2: a carer limited to the people they are booked to visit (Restrict carer to allocated service users):
   * only these service users, on top of the branch scope. Absent or null = not narrowed.
   */
  serviceUserIds?: string[] | null;
};

/**
 * Identity roles are recognised by their immutable system key, never by their editable display name
 * (QA-V4-001). See `src/common/auth/system-roles.ts`.
 */
/** Highest built-in role rank among the given system keys (custom roles are judged by their permissions). */
export function maxRolePrivilege(roleKeys: readonly string[] | null | undefined): number {
  return maxSystemRoleRank(roleKeys);
}

/** Scope type from the system keys of the roles held. */
export function resolveScopeType(roleKeys: readonly string[] | null | undefined): OrgScopeType {
  const keys = roleKeys ?? [];
  if (keys.includes(SYSTEM_ROLE.SUPER_ADMIN)) return 'platform';
  if (COMPANY_WIDE_SYSTEM_ROLES.some((k) => keys.includes(k))) return 'company';
  // Manager / HR / Coordinator / Branch Admin / Staff Allocation, custom and unknown roles → branch ACL.
  if (BRANCH_SCOPED_SYSTEM_ROLES.some((k) => keys.includes(k))) return 'branch';
  return 'branch';
}

export function isCompanyWideRoles(roleKeys: readonly string[] | null | undefined): boolean {
  const t = resolveScopeType(roleKeys);
  return t === 'platform' || t === 'company';
}
