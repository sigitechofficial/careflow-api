import type { Prisma, PrismaClient } from '@prisma/client';

/**
 * Carers who can't be put on visits from a visit plan: not active (an incident suspension sets the
 * carer inactive), deleted, or with the "Inactive" status. The same rule as manual allocate
 * (allocation-checks.service.ts → checkEmployeeAvailability). The carer stays on the visit plan, so
 * once they are active again (suspension lifted) the next rota run puts them back.
 * (7 Dec 2026: "Regenerate rota" put a suspended carer back on the visits the suspension had unassigned.)
 */
export async function findInactiveCarerIds(
  client: Prisma.TransactionClient | PrismaClient,
  employeeIds: string[],
): Promise<Set<string>> {
  const ids = [...new Set(employeeIds.filter(Boolean))];
  if (!ids.length) return new Set();
  const [rows, inactiveStatus] = await Promise.all([
    client.employee.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        isActive: true,
        deletedAt: true,
        personalDetail: { select: { statusId: true } },
      },
    }),
    client.employeeStatus.findFirst({
      where: { deletedAt: null, name: { equals: 'Inactive', mode: 'insensitive' } },
      select: { id: true },
    }),
  ]);
  const usable = new Set(
    rows
      .filter(
        (e) =>
          e.isActive &&
          !e.deletedAt &&
          !(inactiveStatus && e.personalDetail?.statusId === inactiveStatus.id),
      )
      .map((e) => e.id),
  );
  return new Set(ids.filter((id) => !usable.has(id)));
}

export const INACTIVE_CARER_NOT_ASSIGNED = 'not active (suspended or switched off) — not assigned';
