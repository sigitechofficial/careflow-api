import { ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  AllocationStatus,
  ScheduledJobStatus,
  VisitPlanStatus,
} from '@prisma/client';
import {
  addDaysToOperationalIso,
  getOperationalTimeZone,
  operationalDayBounds,
  operationalTodayIso,
} from '../common/utils/operational-day.util';
import {
  CARER_WEB_ROLES,
  isCarerOnly,
} from '../auth/sign-in-sessions/carer-web-login';
import { FIELD_RBAC_LEVELS } from '../staff-access/staff-access.util';

/**
 * SET-2: General settings › Service management › Restrict carer to allocated service users, and
 * "Also show people the carer visits in the next N days" (`carerPeopleLookaheadDays`, 0 to 28, default 14).
 *
 * One rule for the people a carer sees, in the Care app and on the website:
 * - Switch Yes, carer-only: people they have visits with today and in the next N days, plus anyone whose visit
 *   they have started and not finished. Nobody else: not in lists, profiles or searches.
 * - Switch No (the release default): the Care app shows their round as before (standing visit plans plus visits
 *   in the next N days); the website is not narrowed.
 * - Office staff and anyone holding another role are not affected.
 */
export const BOOKED_ONLY_CODE = 'ONLY_BOOKED_PEOPLE';
export const BOOKED_ONLY_MESSAGE =
  'You can only see the people you are booked to visit. Please contact the office.';

export function bookedOnlyException(): ForbiddenException {
  return new ForbiddenException({
    statusCode: 403,
    code: BOOKED_ONLY_CODE,
    message: BOOKED_ONLY_MESSAGE,
  });
}

export type CarerPeopleRule = { restricted: boolean; lookaheadDays: number };

/** Allocation and job statuses the app's schedule shows (employee-app-schedule.service). */
const ACTIVE_ALLOCATION: AllocationStatus[] = [
  AllocationStatus.PENDING_CONFIRMATION,
  AllocationStatus.ALLOCATED,
  AllocationStatus.CONFIRMED,
];
const EXCLUDED_JOB_STATUSES: ScheduledJobStatus[] = [
  ScheduledJobStatus.CANCELLED,
  ScheduledJobStatus.CALLED_OFF,
  ScheduledJobStatus.DRAFT,
];

/** Any Prisma client or transaction (and test fakes). */
type Db = {
  organisationGeneralSettings: {
    findFirst: (args: object) => Promise<unknown>;
  };
  jobAllocation: { findMany: (args: object) => Promise<unknown> };
  visitPlanSlotCarerAssignment: {
    findMany: (args: object) => Promise<unknown>;
  };
  visitPlanSlot: { findMany: (args: object) => Promise<unknown> };
  employeePortalAccount: { findFirst: (args: object) => Promise<unknown> };
  employee: { findFirst: (args: object) => Promise<unknown> };
  userRole: { findMany: (args: object) => Promise<unknown> };
};

export async function loadCarerPeopleRule(
  db: Pick<Db, 'organisationGeneralSettings'>,
): Promise<CarerPeopleRule> {
  const row = (await db.organisationGeneralSettings.findFirst({
    select: {
      restrictCarerToAllocatedServiceUsers: true,
      carerPeopleLookaheadDays: true,
    },
  })) as {
    restrictCarerToAllocatedServiceUsers?: boolean;
    carerPeopleLookaheadDays?: number;
  } | null;
  const days = row?.carerPeopleLookaheadDays;
  return {
    restricted: row?.restrictCarerToAllocatedServiceUsers === true,
    lookaheadDays:
      typeof days === 'number' && Number.isFinite(days)
        ? Math.min(28, Math.max(0, Math.round(days)))
        : 14,
  };
}

/** People this carer is booked to visit: today through the next `lookaheadDays` days, plus started visits. */
export async function bookedServiceUserIds(
  db: Pick<Db, 'jobAllocation'>,
  input: {
    employeeId: string;
    now: Date;
    timeZone: string;
    lookaheadDays: number;
    includeStarted: boolean;
  },
): Promise<string[]> {
  const today = operationalTodayIso(input.now, input.timeZone);
  const { start } = operationalDayBounds(today, input.timeZone);
  const { end } = operationalDayBounds(
    addDaysToOperationalIso(today, input.lookaheadDays),
    input.timeZone,
  );
  const base = {
    employeeId: input.employeeId,
    deletedAt: null,
    isActive: true,
    status: { in: ACTIVE_ALLOCATION },
  };
  const job = {
    deletedAt: null,
    isActive: true,
    status: { notIn: EXCLUDED_JOB_STATUSES },
  };
  const [booked, started] = (await Promise.all([
    db.jobAllocation.findMany({
      where: {
        ...base,
        scheduledJob: {
          ...job,
          scheduledStartDateTime: { gte: start, lte: end },
        },
      },
      select: { scheduledJob: { select: { serviceUserId: true } } },
    }),
    // Started and not finished (an overnight visit from yesterday still counts).
    input.includeStarted
      ? db.jobAllocation.findMany({
          where: {
            ...base,
            actualStartDateTime: { not: null },
            actualEndDateTime: null,
            scheduledJob: job,
          },
          select: { scheduledJob: { select: { serviceUserId: true } } },
        })
      : Promise.resolve([]),
  ])) as Array<Array<{ scheduledJob: { serviceUserId: string } }>>;
  return [
    ...new Set(
      [...booked, ...started].map((a) => a.scheduledJob.serviceUserId),
    ),
  ];
}

/** People on the carer's standing visit plans (the Care app round when the switch is No). */
export async function standingRosterServiceUserIds(
  db: Pick<Db, 'visitPlanSlotCarerAssignment' | 'visitPlanSlot'>,
  employeeId: string,
): Promise<string[]> {
  const [assignments, legacySlots] = (await Promise.all([
    db.visitPlanSlotCarerAssignment.findMany({
      where: {
        employeeId,
        visitPlanSlot: {
          isEnabled: true,
          visitPlan: {
            status: VisitPlanStatus.ACTIVE,
            deletedAt: null,
            isActive: true,
          },
        },
      },
      select: {
        visitPlanSlot: {
          select: { visitPlan: { select: { serviceUserId: true } } },
        },
      },
    }),
    db.visitPlanSlot.findMany({
      where: {
        isEnabled: true,
        assignedEmployeeIds: { has: employeeId },
        visitPlan: {
          status: VisitPlanStatus.ACTIVE,
          deletedAt: null,
          isActive: true,
        },
      },
      select: { visitPlan: { select: { serviceUserId: true } } },
    }),
  ])) as [
    Array<{ visitPlanSlot: { visitPlan: { serviceUserId: string } } }>,
    Array<{ visitPlan: { serviceUserId: string } }>,
  ];
  return [
    ...new Set([
      ...assignments.map((a) => a.visitPlanSlot.visitPlan.serviceUserId),
      ...legacySlots.map((s) => s.visitPlan.serviceUserId),
    ]),
  ];
}

const isCarerKey = (k: string | null | undefined) =>
  Boolean(k && (CARER_WEB_ROLES as readonly string[]).includes(k));

/**
 * Whether a Care app user (an employee) counts as a carer for this rule. Their office login decides when they
 * have one with roles (only carer roles: a carer); otherwise their RBAC level (an office level: not a carer;
 * Senior Carer/Nurse, Carer/Domestic or none: a carer).
 */
export async function isCarerEmployee(
  db: Pick<Db, 'employeePortalAccount' | 'employee' | 'userRole'>,
  employeeId: string,
): Promise<boolean> {
  const account = (await db.employeePortalAccount.findFirst({
    where: { employeeId, deletedAt: null },
    select: { userId: true },
  })) as { userId: string | null } | null;
  if (account?.userId) {
    const roles = (await db.userRole.findMany({
      where: {
        userId: account.userId,
        role: { deletedAt: null, isActive: true },
      },
      select: { role: { select: { systemKey: true } } },
    })) as Array<{ role: { systemKey: string | null } }>;
    if (roles.length) return roles.every((r) => isCarerKey(r.role.systemKey));
  }
  const emp = (await db.employee.findFirst({
    where: { id: employeeId },
    select: {
      employment: { select: { rbacLevel: { select: { name: true } } } },
    },
  })) as { employment: { rbacLevel: { name: string } | null } | null } | null;
  const level = emp?.employment?.rbacLevel?.name?.trim();
  return !level || FIELD_RBAC_LEVELS.has(level);
}

/** The employee record linked to an office login (one password for both), if any. */
export async function employeeIdForUser(
  db: Pick<Db, 'employeePortalAccount'>,
  userId: string,
): Promise<string | null> {
  const account = (await db.employeePortalAccount.findFirst({
    where: { userId, deletedAt: null },
    select: { employeeId: true },
  })) as { employeeId: string } | null;
  return account?.employeeId ?? null;
}

const RULE_CACHE_MS = 5_000;

/** The rule for office website requests: the switch and lookahead read at most every few seconds. */
@Injectable()
export class CarerPeopleService {
  private cache: {
    at: number;
    rule: CarerPeopleRule & { timeZone: string };
  } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  private async rule(): Promise<CarerPeopleRule & { timeZone: string }> {
    if (this.cache && Date.now() - this.cache.at < RULE_CACHE_MS)
      return this.cache.rule;
    const [rule, row] = await Promise.all([
      loadCarerPeopleRule(this.prisma),
      this.prisma.organisationGeneralSettings.findFirst({
        select: { timezone: true },
      }),
    ]);
    const full = { ...rule, timeZone: getOperationalTimeZone(row?.timezone) };
    this.cache = { at: Date.now(), rule: full };
    return full;
  }

  /**
   * A signed-in office user: the people they may see, or null when they are not narrowed (switch off, or not
   * carer-only). A carer-only login with no Care app record linked sees nobody.
   */
  async forWebUser(user: {
    id: string;
    roles?: readonly string[] | null;
    roleKeys?: readonly string[] | null;
  }) {
    if (!isCarerOnly(user)) return null;
    const rule = await this.rule();
    if (!rule.restricted) return null;
    const employeeId = await employeeIdForUser(this.prisma, user.id);
    if (!employeeId) return [];
    return bookedServiceUserIds(this.prisma, {
      employeeId,
      now: new Date(),
      timeZone: rule.timeZone,
      lookaheadDays: rule.lookaheadDays,
      includeStarted: true,
    });
  }
}
