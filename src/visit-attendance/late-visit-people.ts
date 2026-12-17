import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { parseDomLateVisitZoneAlerts } from '../organisation-general-settings/dom-care-settings.util';

/** Office logins to alert (bell) and to email about late visits in one branch. */
export type LateVisitPeople = { notify: string[]; email: string[] };

/**
 * SET-2 "Also alert the people chosen for each branch": the staff picked per branch (schedule area), as their
 * office logins. Staff without an active office login can't open the alert, so they are left out.
 */
export async function chosenLateVisitPeople(
  prisma: PrismaService,
  saved: Prisma.JsonValue,
): Promise<Map<string, LateVisitPeople>> {
  const branches = parseDomLateVisitZoneAlerts(saved).filter((b) => b.scheduleAreaId);
  const employeeIds = [...new Set(branches.flatMap((b) => [...b.notificationEmployeeIds, ...b.emailEmployeeIds]))];
  if (!employeeIds.length) return new Map();
  const accounts = await prisma.employeePortalAccount.findMany({
    where: {
      employeeId: { in: employeeIds },
      deletedAt: null,
      user: { deletedAt: null, isActive: true },
      employee: { deletedAt: null, isActive: true },
    },
    select: { employeeId: true, userId: true },
  });
  const loginOf = new Map(accounts.map((a) => [a.employeeId, a.userId]));
  const logins = (ids: string[]) => ids.flatMap((id) => loginOf.get(id) ?? []);
  return new Map(
    branches.map((b) => [
      b.scheduleAreaId as string,
      { notify: logins(b.notificationEmployeeIds), email: logins(b.emailEmployeeIds) },
    ]),
  );
}
