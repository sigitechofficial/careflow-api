import type { PrismaClient } from '@prisma/client';
import { ORGANISATION_GENERAL_SETTINGS_ID } from '../organisation-general-settings/organisation-general-settings.constants';

const DAY_MS = 86_400_000;

export type BradfordFactor = {
  /** Spells × spells × days. */
  score: number;
  spells: number;
  days: number;
};

const utcDay = (d: Date) => Math.floor(d.getTime() / DAY_MS);

/**
 * The Bradford factor: S × S × D over the 52 weeks up to today. S is how many separate spells of sickness, D the days
 * lost. Records that overlap, or follow on the next day, are one spell. Days are calendar days, as on the absence
 * list; days before the 52 weeks, or still to come, don't count.
 */
export function bradfordFactor(
  absences: ReadonlyArray<{ from: Date; to: Date }>,
  today: Date = new Date(),
): BradfordFactor {
  const last = utcDay(today);
  const first = last - 52 * 7 + 1;
  const spans = absences
    .map((a) => ({ from: Math.max(utcDay(a.from), first), to: Math.min(utcDay(a.to), last) }))
    .filter((s) => s.from <= s.to)
    .sort((a, b) => a.from - b.from);
  let spells = 0;
  let days = 0;
  let end = Number.NEGATIVE_INFINITY;
  for (const s of spans) {
    if (s.from > end + 1) spells += 1;
    days += Math.max(0, s.to - Math.max(s.from, end + 1) + 1);
    end = Math.max(end, s.to);
  }
  return { score: spells * spells * days, spells, days };
}

/** SET-2: the Bradford factor of these employees, or null when General settings › Employee has it switched off. */
export async function loadBradfordFactors(
  prisma: Pick<PrismaClient, 'organisationGeneralSettings' | 'employeeAbsenceRecord'>,
  employeeIds: readonly string[],
  today: Date = new Date(),
): Promise<Map<string, BradfordFactor> | null> {
  const settings = await prisma.organisationGeneralSettings.findUnique({
    where: { id: ORGANISATION_GENERAL_SETTINGS_ID },
    select: { calculateSicknessBradfordScale: true },
  });
  if (!settings?.calculateSicknessBradfordScale) return null;
  const ids = [...new Set(employeeIds)];
  const rows = ids.length
    ? await prisma.employeeAbsenceRecord.findMany({
        where: {
          employeeId: { in: ids },
          deletedAt: null,
          isActive: true,
          sicknessFlag: true,
          fromDateTime: { lte: today },
          toDateTime: { gte: new Date(today.getTime() - 53 * 7 * DAY_MS) },
        },
        select: { employeeId: true, fromDateTime: true, toDateTime: true },
      })
    : [];
  const byEmployee = new Map<string, Array<{ from: Date; to: Date }>>(ids.map((id) => [id, []]));
  for (const r of rows) byEmployee.get(r.employeeId)?.push({ from: r.fromDateTime, to: r.toDateTime });
  return new Map([...byEmployee].map(([id, list]) => [id, bradfordFactor(list, today)]));
}
