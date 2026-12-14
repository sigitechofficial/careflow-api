import { ConflictException } from '@nestjs/common';
import { Prisma, ScheduledVisitStatus, VisitPlanScheduleFrequency, VisitPlanStatus } from '@prisma/client';
import { dayKeyInTimeZone, formatHmInTimeZone, getOperationalTimeZone } from '../common/utils/operational-day.util';
import { MEDICATION_DOW } from '../medications/medication-schedule-applies.util';
import { dueTimeFallsInHmWindow } from '../service-user-visit-plans/visit-medication-window.util';

/**
 * Which visits a medicine's dose times fall in (JRY-144). A carer only sees a dose when its due
 * time is inside a visit's planned clock window (`dueTimeFallsInHmWindow`, the same rule as the
 * carer MAR), so a dose time no visit covers is never given by a carer.
 */
export type CoverageSlot = {
  slotCode: string;
  /** 0 = Sunday … 6 = Saturday (as `VisitPlanSlot.daysOfWeek`). */
  daysOfWeek: number[];
  plannedStartTime: string;
  plannedEndTime: string;
  scheduleFrequency: VisitPlanScheduleFrequency;
  isEnabled: boolean;
};

export type CoverageDose = { dueTime: string; daysOfWeek?: string[] | null };

export type DoseCoverage = {
  dueTime: string;
  coveredBy: Array<{ slotCode: string; startHm: string; endHm: string; days: string[] }>;
  /** Days the dose is due with no visit covering its time (MEDICATION_DOW names). */
  uncoveredDays: string[];
};

const dayName = (d: number) => MEDICATION_DOW[d];

/** Weekdays a dose is due: its own days for a weekly schedule, otherwise every day. */
function doseDays(dose: CoverageDose): number[] {
  const own = (dose.daysOfWeek ?? [])
    .map((d) => MEDICATION_DOW.indexOf(d.trim().toUpperCase() as (typeof MEDICATION_DOW)[number]))
    .filter((i) => i >= 0);
  return own.length ? own : [0, 1, 2, 3, 4, 5, 6];
}

/**
 * Coverage of each dose time by the visit plan's weekly slots. Monthly slots are not counted:
 * they cover a few dates a month, never a weekday-recurring dose.
 */
export function assessDoseCoverage(doses: CoverageDose[], slots: CoverageSlot[]): DoseCoverage[] {
  const weekly = slots.filter((s) => s.isEnabled && s.scheduleFrequency !== VisitPlanScheduleFrequency.MONTHLY);
  return doses.map((dose) => {
    const days = doseDays(dose);
    const covering = weekly.filter((s) => dueTimeFallsInHmWindow(dose.dueTime, s.plannedStartTime, s.plannedEndTime));
    const coveredDays = new Set(covering.flatMap((s) => s.daysOfWeek));
    return {
      dueTime: dose.dueTime,
      coveredBy: covering
        .map((s) => ({
          slotCode: s.slotCode,
          startHm: s.plannedStartTime,
          endHm: s.plannedEndTime,
          days: s.daysOfWeek.filter((d) => days.includes(d)).map(dayName),
        }))
        .filter((c) => c.days.length > 0),
      uncoveredDays: days.filter((d) => !coveredDays.has(d)).map(dayName),
    };
  });
}

export function uncoveredDoses(coverage: DoseCoverage[]): DoseCoverage[] {
  return coverage.filter((c) => c.uncoveredDays.length > 0);
}

/** One line per uncovered dose, e.g. "08:00 (every day)" or "18:00 (Saturday, Sunday)". */
export function describeUncovered(coverage: DoseCoverage[]): string {
  return uncoveredDoses(coverage)
    .map((c) => {
      const days =
        c.uncoveredDays.length === 7
          ? 'every day'
          : c.uncoveredDays.map((d) => d.charAt(0) + d.slice(1).toLowerCase()).join(', ');
      return `${c.dueTime} (${days})`;
    })
    .join('; ');
}

/** True when any of a day's visit windows covers the dose time. */
export function doseOnAVisit(dueTime: string | null, windows: Array<{ startHm: string; endHm: string }>): boolean {
  if (!dueTime) return false;
  return windows.some((w) => dueTimeFallsInHmWindow(dueTime, w.startHm, w.endHm));
}

type PlanDb = Pick<Prisma.TransactionClient, 'serviceUserVisitPlan'>;

export type VisitCoverageResult = {
  /** NO_ACTIVE_PLAN: the person has no active visit plan yet, so coverage cannot be judged. */
  planStatus: 'ACTIVE' | 'NO_ACTIVE_PLAN';
  doses: DoseCoverage[];
  uncoveredCount: number;
  uncoveredSummary: string;
};

/** The person's active visit plan's slots at `at` (the plan visits are generated from). */
export async function loadActivePlanSlots(db: PlanDb, serviceUserId: string, at = new Date()): Promise<CoverageSlot[] | null> {
  const plan = await db.serviceUserVisitPlan.findFirst({
    where: {
      serviceUserId,
      deletedAt: null,
      status: VisitPlanStatus.ACTIVE,
      effectiveFrom: { lte: at },
      OR: [{ effectiveTo: null }, { effectiveTo: { gte: at } }],
    },
    orderBy: { effectiveFrom: 'desc' },
    select: {
      id: true,
      slots: {
        where: { isEnabled: true, isActive: true },
        select: {
          slotCode: true,
          daysOfWeek: true,
          plannedStartTime: true,
          plannedEndTime: true,
          scheduleFrequency: true,
          isEnabled: true,
        },
      },
    },
  });
  return plan ? plan.slots : null;
}

export async function assessVisitCoverage(db: PlanDb, serviceUserId: string, doses: CoverageDose[]): Promise<VisitCoverageResult> {
  const slots = await loadActivePlanSlots(db, serviceUserId);
  if (!slots) return { planStatus: 'NO_ACTIVE_PLAN', doses: [], uncoveredCount: 0, uncoveredSummary: '' };
  const coverage = assessDoseCoverage(doses, slots);
  return {
    planStatus: 'ACTIVE',
    doses: coverage,
    uncoveredCount: uncoveredDoses(coverage).length,
    uncoveredSummary: describeUncovered(coverage),
  };
}

/** How a dose time with no covering visit is handled (JRY-144). */
export const DOSE_COVERAGE_RESOLUTIONS = ['FAMILY_OR_SELF', 'VISIT_TO_BE_ADDED'] as const;
export type DoseCoverageResolution = (typeof DOSE_COVERAGE_RESOLUTIONS)[number];
export const DOSE_COVERAGE_NOTE_MIN_LENGTH = 10;

type GateDb = PlanDb & Pick<Prisma.TransactionClient, 'organisationGeneralSettings'>;

/**
 * Refuses a regular medicine whose dose times no visit covers, unless the user says how those
 * doses will be given (setting `marUncoveredDoseMode`: BLOCK, the default, or WARN). With no
 * active visit plan the check cannot be made and nothing is refused.
 */
export async function assertDosesCovered(
  db: GateDb,
  input: {
    serviceUserId: string;
    medicationKind: string | null | undefined;
    doses: CoverageDose[];
    resolution?: string | null;
    note?: string | null;
  },
): Promise<VisitCoverageResult & { resolution: DoseCoverageResolution | null; note: string | null }> {
  const none = { resolution: null, note: null };
  if (input.medicationKind === 'PRN' || input.doses.length === 0) {
    return { planStatus: 'ACTIVE', doses: [], uncoveredCount: 0, uncoveredSummary: '', ...none };
  }
  const coverage = await assessVisitCoverage(db, input.serviceUserId, input.doses);
  if (coverage.uncoveredCount === 0) return { ...coverage, ...none };
  const resolution = (DOSE_COVERAGE_RESOLUTIONS as readonly string[]).includes(input.resolution ?? '')
    ? (input.resolution as DoseCoverageResolution)
    : null;
  const note = input.note?.trim() ?? '';
  if (resolution && note.length >= DOSE_COVERAGE_NOTE_MIN_LENGTH) return { ...coverage, resolution, note };
  const settings = await db.organisationGeneralSettings.findFirst({ select: { marUncoveredDoseMode: true } });
  if ((settings?.marUncoveredDoseMode ?? 'BLOCK') !== 'BLOCK') return { ...coverage, ...none };
  throw new ConflictException({
    code: 'MEDICATION_DOSE_NOT_ON_A_VISIT',
    message: `No visit covers ${coverage.uncoveredSummary}. Move the time into a visit, add a visit, or say how these doses will be given (family or the person themselves, or a visit to be added) with a note of at least ${DOSE_COVERAGE_NOTE_MIN_LENGTH} characters.`,
    uncovered: uncoveredDoses(coverage.doses),
    resolutions: DOSE_COVERAGE_RESOLUTIONS,
  });
}

type VisitDb = Pick<Prisma.TransactionClient, 'scheduledVisit' | 'organisationGeneralSettings'>;

export type VisitWindowsByDay = {
  /** Day key (YYYY-MM-DD, organisation timezone) → that day's visit windows (HH:mm). */
  byDay: Map<string, Array<{ startHm: string; endHm: string }>>;
  /** Last day visits have been generated for; later days fall back to the visit plan. */
  generatedThrough: string | null;
};

/**
 * Real visits for the person between two days (JRY-144), so the MAR only shows a dose as due on a
 * day a carer visits at that time. Cancelled and called-off visits do not count.
 */
export async function loadVisitWindowsByDay(db: VisitDb, serviceUserId: string, fromDay: string, toDay: string): Promise<VisitWindowsByDay> {
  const settings = await db.organisationGeneralSettings.findFirst({ select: { timezone: true } });
  const tz = getOperationalTimeZone(settings?.timezone);
  const from = new Date(`${fromDay}T00:00:00.000Z`);
  from.setUTCDate(from.getUTCDate() - 1);
  const to = new Date(`${toDay}T00:00:00.000Z`);
  to.setUTCDate(to.getUTCDate() + 2);
  const [visits, latest] = await Promise.all([
    db.scheduledVisit.findMany({
      where: {
        serviceUserId,
        deletedAt: null,
        status: { notIn: [ScheduledVisitStatus.CANCELLED, ScheduledVisitStatus.CALLED_OFF] },
        scheduledStartDateTime: { gte: from, lt: to },
      },
      select: { scheduledStartDateTime: true, scheduledEndDateTime: true },
    }),
    db.scheduledVisit.findFirst({
      where: { serviceUserId, deletedAt: null },
      orderBy: { scheduledStartDateTime: 'desc' },
      select: { scheduledStartDateTime: true },
    }),
  ]);
  const byDay = new Map<string, Array<{ startHm: string; endHm: string }>>();
  for (const v of visits) {
    const end = v.scheduledEndDateTime ?? new Date(v.scheduledStartDateTime.getTime() + 30 * 60_000);
    const day = dayKeyInTimeZone(v.scheduledStartDateTime, tz);
    const list = byDay.get(day) ?? [];
    list.push({ startHm: formatHmInTimeZone(v.scheduledStartDateTime, tz), endHm: formatHmInTimeZone(end, tz) });
    byDay.set(day, list);
  }
  return { byDay, generatedThrough: latest ? dayKeyInTimeZone(latest.scheduledStartDateTime, tz) : null };
}

/**
 * Whether a dose due at `dueTime` on `day` falls in a visit: the day's real visits up to the last
 * generated day, the visit plan's slots after it.
 */
export function doseOnAVisitOnDay(
  day: string,
  dueTime: string,
  windows: VisitWindowsByDay,
  planSlots: CoverageSlot[] | null,
): boolean {
  if (windows.generatedThrough && day <= windows.generatedThrough) {
    return doseOnAVisit(dueTime, windows.byDay.get(day) ?? []);
  }
  if (!planSlots) return false;
  const weekday = MEDICATION_DOW[new Date(`${day}T12:00:00.000Z`).getUTCDay()];
  const [c] = assessDoseCoverage([{ dueTime, daysOfWeek: [weekday] }], planSlots);
  return c.uncoveredDays.length === 0;
}
