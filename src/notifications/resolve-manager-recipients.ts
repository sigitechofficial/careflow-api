import type { PrismaClient } from '@prisma/client'
import { SYSTEM_ROLE } from '../common/auth/system-roles'

/** Roles that should see manager-attention queues and review notifications. */
export const MANAGER_ATTENTION_ROLE_KEYS = [SYSTEM_ROLE.ADMIN, SYSTEM_ROLE.MANAGER, SYSTEM_ROLE.BRANCH_ADMIN] as const

/**
 * In-app recipients for IA / care-plan / assessment items that need a manager.
 * Branch-scoped users (UserLocation) only get the service user's branch.
 * Admins and users with no location rows are treated as company-wide.
 */
export async function resolveManagerUserIds(
  prisma: Pick<PrismaClient, 'role' | 'userRole' | 'userLocation'>,
  opts?: {
    locationId?: string | null
    excludeUserId?: string
    /** Roles to include (system keys). Default: the manager-attention roles. */
    roleKeys?: readonly string[]
    /**
     * D6 / ALERT_ORG_WIDE_ROLES: leave out organisation-wide admins, unless that would leave nobody,
     * so an alert is never dropped for want of a branch team.
     */
    excludeOrgWide?: boolean
  },
): Promise<string[]> {
  const roleKeys = opts?.roleKeys?.length ? [...opts.roleKeys] : [...MANAGER_ATTENTION_ROLE_KEYS]
  const roles = await prisma.role.findMany({
    where: {
      systemKey: { in: roleKeys },
      deletedAt: null,
      isActive: true,
    },
    select: { id: true, systemKey: true },
  })
  if (!roles.length) return []

  const links = await prisma.userRole.findMany({
    where: { roleId: { in: roles.map((r) => r.id) } },
    select: { userId: true, roleId: true },
  })
  const allUserIds = [...new Set(links.map((l) => l.userId))]
  if (!allUserIds.length) return []

  // Organisation-wide roles see every branch.
  const companyWideKeys = new Set<string>([SYSTEM_ROLE.ADMIN, SYSTEM_ROLE.SUPER_ADMIN])
  const adminRoleIds = new Set(
    roles.filter((r) => r.systemKey && companyWideKeys.has(r.systemKey)).map((r) => r.id),
  )
  const adminUserIds = new Set(
    links.filter((l) => adminRoleIds.has(l.roleId)).map((l) => l.userId),
  )

  const locRows = await prisma.userLocation.findMany({
    where: { userId: { in: allUserIds } },
    select: { userId: true, locationId: true },
  })
  const locationsByUser = new Map<string, string[]>()
  for (const row of locRows) {
    const list = locationsByUser.get(row.userId) ?? []
    list.push(row.locationId)
    locationsByUser.set(row.userId, list)
  }

  const locationId = opts?.locationId?.trim() || null
  const scoped = allUserIds.filter((id) => {
    if (adminUserIds.has(id)) return true
    const locs = locationsByUser.get(id)
    if (!locs?.length) return true
    if (!locationId) return true
    return locs.includes(locationId)
  })

  const result = scoped.filter((id) => id !== opts?.excludeUserId)
  if (opts?.excludeOrgWide) {
    const branchOnly = result.filter((id) => !adminUserIds.has(id))
    if (branchOnly.length) return branchOnly
  }
  return result
}
