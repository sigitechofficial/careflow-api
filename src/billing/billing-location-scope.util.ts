import { PrismaService } from '../prisma/prisma.service';

/** Service-user ids at a branch — used to scope billing lists that join via serviceUserId. */
export async function serviceUserIdsForLocation(
  prisma: PrismaService,
  locationId: string,
): Promise<string[]> {
  const rows = await prisma.serviceUser.findMany({
    where: { deletedAt: null, locationId },
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

/**
 * RP-40: service-user ids of these branches as the organisation's scope model counts them: home
 * branch or an active assignment branch (the same rule as `OrgScopeService.assertServiceUserInScope`).
 */
export async function serviceUserIdsInBranches(
  prisma: PrismaService,
  locationIds: string[],
): Promise<string[]> {
  if (!locationIds.length) return [];
  const rows = await prisma.serviceUser.findMany({
    where: {
      deletedAt: null,
      OR: [
        { locationId: { in: locationIds } },
        { assignments: { some: { deletedAt: null, locationId: { in: locationIds } } } },
      ],
    },
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

/** Employee ids whose employment is linked to a branch (primary, base, or floor). */
export async function employeeIdsForLocation(
  prisma: PrismaService,
  locationId: string,
): Promise<string[]> {
  const rows = await prisma.employeeEmployment.findMany({
    where: {
      OR: [
        { locationId },
        { baseLocationId: locationId },
        { floorLocations: { some: { locationId } } },
      ],
    },
    select: { employeeId: true },
  });
  return [...new Set(rows.map((r) => r.employeeId))];
}
