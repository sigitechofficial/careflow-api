import { AllocationStatus, Prisma, ScheduledJobStatus } from '@prisma/client';
import {
  formatHmInTimeZone,
  operationalDayBounds,
  operationalTodayIso,
} from '../common/utils/operational-day.util';
import { resolveAllocationWindow } from '../job-allocations/allocation-window.util';

/**
 * SET-2: General settings › Service management › Restrict login to shift times.
 *
 * A carer's shift today runs from their first visit's start to their last visit's end (each visit's own times
 * for this carer, as on the app's schedule), widened by "minutes before" and "minutes after". Outside it, and
 * on a day with no visits, the Care app refuses sign-in and renewal. A visit the carer has started and not
 * finished keeps them in. The office can let one carer in for a while (the shift sign-in override).
 */
export const OUTSIDE_SHIFT_CODE = 'OUTSIDE_SHIFT_TIMES';

export type ShiftLoginRefusal =
  | 'NO_VISITS_TODAY'
  | 'BEFORE_SHIFT'
  | 'AFTER_SHIFT';

export type ShiftLoginDecision =
  | { allowed: true; opensAt?: Date; closesAt?: Date }
  | {
      allowed: false;
      reason: ShiftLoginRefusal;
      opensAt?: Date;
      closesAt?: Date;
      message: string;
    };

/** Allocation statuses and job statuses the app's schedule shows (employee-app-schedule.service). */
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

/* Any Prisma client or transaction (and test fakes). */
type Db = {
  jobAllocation: { findMany: (args: any) => Promise<unknown> };
};

type AllocationRow = {
  scheduledStartDateTime: Date | null;
  scheduledEndDateTime: Date | null;
  durationMinutes: number | null;
  actualStartDateTime: Date | null;
  actualEndDateTime: Date | null;
  scheduledJob: {
    scheduledStartDateTime: Date;
    scheduledEndDateTime: Date | null;
    estimatedDurationMinutes: number | null;
  };
};

export function shiftRefusalMessage(
  reason: ShiftLoginRefusal,
  timeZone: string,
  opensAt?: Date,
  closesAt?: Date,
): string {
  const hm = (d?: Date) => (d ? formatHmInTimeZone(d, timeZone) : '');
  if (reason === 'NO_VISITS_TODAY') {
    return 'You have no visits today, so the Care app is closed for you. If you need to sign in, please contact the office.';
  }
  if (reason === 'BEFORE_SHIFT') {
    return `The Care app opens for you at ${hm(opensAt)}, before your first visit today. If you need to sign in now, please contact the office.`;
  }
  return `The Care app closed for you at ${hm(closesAt)}, after your last visit today. If you need to sign in, please contact the office.`;
}

export async function decideShiftLogin(
  db: Db,
  input: {
    employeeId: string;
    now: Date;
    timeZone: string;
    minutesBefore: number;
    minutesAfter: number;
  },
): Promise<ShiftLoginDecision> {
  const today = operationalTodayIso(input.now, input.timeZone);
  const day = operationalDayBounds(today, input.timeZone);
  const rows = (await db.jobAllocation.findMany({
    where: {
      employeeId: input.employeeId,
      deletedAt: null,
      isActive: true,
      status: { in: ACTIVE_ALLOCATION },
      scheduledJob: {
        deletedAt: null,
        isActive: true,
        scheduledStartDateTime: { gte: day.start, lte: day.end },
        status: { notIn: EXCLUDED_JOB_STATUSES },
      },
    },
    select: {
      scheduledStartDateTime: true,
      scheduledEndDateTime: true,
      durationMinutes: true,
      actualStartDateTime: true,
      actualEndDateTime: true,
      scheduledJob: {
        select: {
          scheduledStartDateTime: true,
          scheduledEndDateTime: true,
          estimatedDurationMinutes: true,
        },
      },
    },
  })) as AllocationRow[];
  if (!rows.length) {
    return {
      allowed: false,
      reason: 'NO_VISITS_TODAY',
      message: shiftRefusalMessage('NO_VISITS_TODAY', input.timeZone),
    };
  }
  const windows = rows.map((r) => resolveAllocationWindow(r, r.scheduledJob));
  const first = Math.min(...windows.map((w) => w.start.getTime()));
  const last = Math.max(...windows.map((w) => w.end.getTime()));
  const opensAt = new Date(first - Math.max(0, input.minutesBefore) * 60_000);
  const closesAt = new Date(last + Math.max(0, input.minutesAfter) * 60_000);
  const t = input.now.getTime();
  if (t >= opensAt.getTime() && t <= closesAt.getTime())
    return { allowed: true, opensAt, closesAt };
  // A visit started and not finished (running late) keeps the carer in.
  if (rows.some((r) => r.actualStartDateTime && !r.actualEndDateTime))
    return { allowed: true, opensAt, closesAt };
  const reason: ShiftLoginRefusal =
    t < opensAt.getTime() ? 'BEFORE_SHIFT' : 'AFTER_SHIFT';
  return {
    allowed: false,
    reason,
    opensAt,
    closesAt,
    message: shiftRefusalMessage(reason, input.timeZone, opensAt, closesAt),
  };
}

/** What the audit entry keeps, so office staff can be told why a sign-in was refused. */
export function shiftRefusalMetadata(
  portalAccountId: string,
  refusal: {
    reason: ShiftLoginRefusal;
    opensAt?: Date;
    closesAt?: Date;
    message: string;
  },
) {
  return {
    portalAccountId,
    shiftRefusal: refusal.reason,
    opensAt: refusal.opensAt?.toISOString() ?? null,
    closesAt: refusal.closesAt?.toISOString() ?? null,
    message: refusal.message,
  };
}

/**
 * For office staff on a carer's Care app access: whether shift times apply, the office's override, and the
 * last refused sign-in with the reason the carer was given.
 */
export async function shiftLoginStatus(
  db: {
    organisationGeneralSettings: { findFirst: (args: any) => Promise<unknown> };
    auditLog: { findFirst: (args: any) => Promise<unknown> };
  },
  account: {
    id: string;
    shiftLoginOverrideUntil: Date | null;
    shiftLoginOverrideReason: string | null;
  },
  now = new Date(),
) {
  const settings = (await db.organisationGeneralSettings.findFirst({
    select: { restrictLoginToShiftTimes: true },
  })) as { restrictLoginToShiftTimes?: boolean } | null;
  const overrideActive = Boolean(
    account.shiftLoginOverrideUntil && account.shiftLoginOverrideUntil > now,
  );
  const refused = (await db.auditLog.findFirst({
    where: {
      recordType: 'EmployeePortalAccount',
      recordId: account.id,
      metadata: { path: ['shiftRefusal'], not: Prisma.AnyNull },
    },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true, metadata: true },
  })) as {
    createdAt: Date;
    metadata: { message?: string; shiftRefusal?: string } | null;
  } | null;
  return {
    restricted: settings?.restrictLoginToShiftTimes === true,
    overrideUntil: overrideActive
      ? account.shiftLoginOverrideUntil!.toISOString()
      : null,
    overrideReason: overrideActive ? account.shiftLoginOverrideReason : null,
    lastRefused: refused
      ? {
          at: refused.createdAt.toISOString(),
          reason: refused.metadata?.shiftRefusal ?? null,
          message: refused.metadata?.message ?? null,
        }
      : null,
  };
}
