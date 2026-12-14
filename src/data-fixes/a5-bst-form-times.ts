/**
 * A5 one-off data correction (decided 14 Dec 2026: "correct only the future summer records").
 *
 * Before the A5 admin fix, two admin forms saved the time a person typed as if it were UTC
 * (`${value}:00.000Z`): Employee → Absences (EmployeeAbsenceRecord.fromDateTime / toDateTime) and
 * Special visits (a ScheduledJob with metadata.special, its ScheduledVisit and JobAllocation, and a
 * special visit still waiting for a manager in Hours approvals). In British Summer Time that is an
 * hour late: "09:00" was stored as 09:00Z, which is 10:00 in London.
 *
 * The correction reads the stored UTC clock face as the time that was typed and converts it the way
 * the fixed forms do (organisation time zone, `combineOperationalDateAndHm`). In winter London is
 * UTC+0, so nothing changes; in summer the result is one hour earlier. Start and end are converted
 * separately, so a span across a clock change gets the right offset at each end.
 *
 * Only records that are all of these are changed:
 * - future: the real start is after the moment the correction runs (nothing started, nothing ongoing);
 * - in summer time: the conversion changes the value (London: BST);
 * - saved by the old forms: last written before `writtenBefore`, the time the fixed admin went live
 *   (absences: updatedAt; special visits: made before it, by the special-visit form, and not moved
 *   since; held requests: made before it). A record saved through a fixed form is newer than that,
 *   so it is never shifted;
 * - not already corrected: each change writes an audit row (`bst_form_time_corrected`) with the old
 *   and new values, and a record that has one is skipped. A second run therefore changes nothing.
 *
 * Not touched: service-user absences (saved as a date plus an "HH:mm" text time: never converted),
 * absences made from a holiday booking (written by the API from the booking), enquiry and referral
 * times (browser time zone, correct on UK computers), anything past, started or ongoing.
 */
import { Prisma, PrismaClient } from '@prisma/client';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import {
  combineOperationalDateAndHm,
  dayKeyInTimeZone,
  formatHmInTimeZone,
  getOperationalTimeZone,
} from '../common/utils/operational-day.util';

export const BST_FIX_ACTION = AuditAction.BST_FORM_TIME_CORRECTED;
const ACTIVE_ALLOCATION = ['PENDING_CONFIRMATION', 'ALLOCATED', 'CONFIRMED'];
const NOT_STARTED_JOB = [
  'DRAFT',
  'UNALLOCATED',
  'ALLOCATED',
  'NEEDS_ATTENTION',
] as const;

/** The real instant for a time the old forms saved as UTC: its UTC clock face is what was typed. */
export function correctedInstant(saved: Date, timeZone: string): Date {
  const iso = saved.toISOString();
  const wall = combineOperationalDateAndHm(
    iso.slice(0, 10),
    iso.slice(11, 16),
    timeZone,
  );
  return new Date(
    wall.getTime() + saved.getUTCSeconds() * 1000 + saved.getUTCMilliseconds(),
  );
}

export type BstFixKind =
  | 'employee_absence'
  | 'special_visit'
  | 'held_special_visit';

export type BstFixItem = {
  kind: BstFixKind;
  /** EmployeeAbsenceRecord, ScheduledJob or EmployeeHoursApproval id. */
  id: string;
  label: string;
  person: string;
  timeZone: string;
  oldStart: Date;
  oldEnd: Date | null;
  newStart: Date;
  newEnd: Date | null;
  /** Set when the record is listed but not changed. */
  skip?: string;
  /** What else this touches or what to check (rota visits, weekly hours…). */
  notes: string[];
};

export type BstFixOptions = {
  /** When the fixed admin went live: only records written before it came from the old forms. */
  writtenBefore: Date;
  now?: Date;
};

type Db = PrismaClient | Prisma.TransactionClient;

const same = (a: Date | null | undefined, b: Date | null | undefined) =>
  (a?.getTime() ?? null) === (b?.getTime() ?? null);
const fmt = (d: Date | null, tz: string) =>
  d
    ? `${dayKeyInTimeZone(d, tz)} ${formatHmInTimeZone(d, tz)} (${d.toISOString()})`
    : '—';

async function correctedIds(
  db: Db,
  recordType: string,
  ids: string[],
): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await db.auditLog.findMany({
    where: { action: BST_FIX_ACTION, recordType, recordId: { in: ids } },
    select: { recordId: true },
  });
  return new Set(rows.map((r) => r.recordId!).filter(Boolean));
}

/** Branch time zones that apply; the fixed forms use the organisation's, so a different one is checked by hand. */
function branchSkip(
  branchZones: string[],
  orgZone: string,
): string | undefined {
  const other = [...new Set(branchZones)].filter((z) => z && z !== orgZone);
  return other.length
    ? `Branch time zone ${other.join(', ')} differs from the organisation's ${orgZone}; the fixed forms use the organisation's. Check by hand.`
    : undefined;
}

/** Everything the correction would change (and what it lists but leaves), without changing anything. */
export async function planBstFormTimeFix(
  db: Db,
  options: BstFixOptions,
): Promise<BstFixItem[]> {
  const now = options.now ?? new Date();
  if (options.writtenBefore.getTime() > now.getTime()) {
    throw new Error(
      'writtenBefore is in the future: run this after the fixed admin is live, with its go-live time.',
    );
  }
  const org = await db.organisationGeneralSettings.findFirst({
    select: { timezone: true },
  });
  const orgZone = getOperationalTimeZone(org?.timezone);
  // A summer time typed in the old form is stored up to an hour late: look a little before now.
  const from = new Date(now.getTime() - 2 * 3_600_000);
  const items: BstFixItem[] = [];

  // ---- Employee absences ------------------------------------------------------------------------
  const absences = await db.employeeAbsenceRecord.findMany({
    where: {
      deletedAt: null,
      holidayId: null,
      updatedAt: { lt: options.writtenBefore },
      fromDateTime: { gt: from },
    },
    select: {
      id: true,
      recordNo: true,
      absenceType: true,
      fromDateTime: true,
      toDateTime: true,
      employee: {
        select: {
          id: true,
          employment: { select: { locationId: true } },
          personalDetail: { select: { firstName: true, lastName: true } },
        },
      },
    },
    orderBy: { fromDateTime: 'asc' },
  });
  const absenceDone = await correctedIds(
    db,
    'EmployeeAbsenceRecord',
    absences.map((a) => a.id),
  );
  const locationIds = [
    ...new Set(
      absences
        .map((a) => a.employee.employment?.locationId)
        .filter((x): x is string => !!x),
    ),
  ];
  const branchesByLocation = new Map<string, string[]>();
  if (locationIds.length) {
    const areas = await db.scheduleArea.findMany({
      where: { locationId: { in: locationIds }, deletedAt: null },
      select: { locationId: true, timezone: true },
    });
    for (const a of areas) {
      branchesByLocation.set(a.locationId!, [
        ...(branchesByLocation.get(a.locationId!) ?? []),
        a.timezone,
      ]);
    }
  }
  for (const a of absences) {
    const newStart = correctedInstant(a.fromDateTime, orgZone);
    const newEnd = correctedInstant(a.toDateTime, orgZone);
    if (newStart.getTime() <= now.getTime()) continue; // started, ongoing or past
    if (same(newStart, a.fromDateTime) && same(newEnd, a.toDateTime)) continue; // winter: nothing to do
    const pd = a.employee.personalDetail;
    const item: BstFixItem = {
      kind: 'employee_absence',
      id: a.id,
      label: `ABS-${String(a.recordNo).padStart(4, '0')} ${a.absenceType}`,
      person: pd ? `${pd.firstName} ${pd.lastName}`.trim() : a.employee.id,
      timeZone: orgZone,
      oldStart: a.fromDateTime,
      oldEnd: a.toDateTime,
      newStart,
      newEnd,
      notes: [],
    };
    if (absenceDone.has(a.id)) item.skip = 'Already corrected.';
    else
      item.skip = branchSkip(
        branchesByLocation.get(a.employee.employment?.locationId ?? '') ?? [],
        orgZone,
      );
    if (!item.skip) {
      // Absences are read live when a carer is put on a visit; visits already given out are not re-checked.
      const overlap = (s: Date, e: Date) => ({
        scheduledStartDateTime: { lt: e },
        scheduledEndDateTime: { gt: s },
      });
      const base = {
        employeeId: a.employee.id,
        deletedAt: null,
        isActive: true,
        status: { in: ACTIVE_ALLOCATION },
      } as unknown as Prisma.JobAllocationWhereInput;
      const [nowClash, noLongerClash] = await Promise.all([
        db.jobAllocation.findMany({
          where: {
            AND: [
              base,
              overlap(newStart, newEnd),
              { NOT: overlap(a.fromDateTime, a.toDateTime) },
            ],
          },
          select: { scheduledJobId: true, scheduledStartDateTime: true },
        }),
        db.jobAllocation.findMany({
          where: {
            AND: [
              base,
              overlap(a.fromDateTime, a.toDateTime),
              { NOT: overlap(newStart, newEnd) },
            ],
          },
          select: { scheduledJobId: true, scheduledStartDateTime: true },
        }),
      ]);
      for (const v of nowClash) {
        item.notes.push(
          `Rota: the carer is on a visit at ${fmt(v.scheduledStartDateTime, orgZone)} (job ${v.scheduledJobId}) that the corrected absence now covers. Reallocate it.`,
        );
      }
      for (const v of noLongerClash) {
        item.notes.push(
          `Rota: the carer is on a visit at ${fmt(v.scheduledStartDateTime, orgZone)} (job ${v.scheduledJobId}) inside the old, wrong hour; the corrected absence no longer covers it.`,
        );
      }
    }
    items.push(item);
  }

  // ---- Special visits (on the rota) --------------------------------------------------------------
  const jobs = await db.scheduledJob.findMany({
    where: {
      deletedAt: null,
      isActive: true,
      metadata: { path: ['special'], equals: true },
      createdAt: { lt: options.writtenBefore },
      scheduledStartDateTime: { gt: from },
      status: { in: [...NOT_STARTED_JOB] },
    },
    select: {
      id: true,
      jobName: true,
      scheduledStartDateTime: true,
      scheduledEndDateTime: true,
      serviceUser: {
        select: {
          firstName: true,
          lastName: true,
          serviceUserArea: {
            select: { scheduleArea: { select: { timezone: true } } },
          },
        },
      },
    },
    orderBy: { scheduledStartDateTime: 'asc' },
  });
  const jobIds = jobs.map((j) => j.id);
  const [jobDone, created] = await Promise.all([
    correctedIds(db, 'ScheduledJob', jobIds),
    jobIds.length
      ? db.auditLog.findMany({
          where: {
            action: AuditAction.SCHEDULED_JOB_CREATED,
            recordType: 'ScheduledJob',
            recordId: { in: jobIds },
          },
          select: {
            recordId: true,
            newValues: true,
            metadata: true,
            createdAt: true,
          },
        })
      : Promise.resolve([]),
  ]);
  const createdById = new Map(created.map((c) => [c.recordId!, c]));
  for (const j of jobs) {
    const newStart = correctedInstant(j.scheduledStartDateTime, orgZone);
    const newEnd = j.scheduledEndDateTime
      ? correctedInstant(j.scheduledEndDateTime, orgZone)
      : null;
    if (newStart.getTime() <= now.getTime()) continue;
    if (
      same(newStart, j.scheduledStartDateTime) &&
      same(newEnd, j.scheduledEndDateTime)
    )
      continue;
    const su = j.serviceUser;
    const item: BstFixItem = {
      kind: 'special_visit',
      id: j.id,
      label: `Special visit "${j.jobName}"`,
      person: su ? `${su.firstName} ${su.lastName}`.trim() : '—',
      timeZone: orgZone,
      oldStart: j.scheduledStartDateTime,
      oldEnd: j.scheduledEndDateTime,
      newStart,
      newEnd,
      notes: [],
    };
    const c = createdById.get(j.id);
    const made = (c?.newValues ?? {}) as {
      scheduledStartDateTime?: string;
      scheduledEndDateTime?: string | null;
    };
    const source = (c?.metadata as { source?: string } | null)?.source;
    if (jobDone.has(j.id)) item.skip = 'Already corrected.';
    else if (!c || source !== 'special_visit')
      item.skip =
        'Not made by the special-visit form (no creation record): left alone.';
    else if (c.createdAt.getTime() >= options.writtenBefore.getTime())
      item.skip = 'Made after the fixed admin went live.';
    else if (
      !same(
        made.scheduledStartDateTime
          ? new Date(made.scheduledStartDateTime)
          : null,
        j.scheduledStartDateTime,
      ) ||
      !same(
        made.scheduledEndDateTime ? new Date(made.scheduledEndDateTime) : null,
        j.scheduledEndDateTime,
      )
    ) {
      item.skip =
        'Moved on the rota since it was made (the new time was chosen on the rota): left alone.';
    } else {
      item.skip = branchSkip(
        [su?.serviceUserArea?.scheduleArea?.timezone ?? ''],
        orgZone,
      );
    }
    if (!item.skip) {
      item.notes.push(
        'Moves the rota job, its visit and the carer allocation together (it is the rota visit).',
      );
      if (
        dayKeyInTimeZone(newStart, orgZone) !==
        dayKeyInTimeZone(j.scheduledStartDateTime, orgZone)
      ) {
        item.notes.push(
          'Typed for 23:00-23:59, it showed on the next day; it moves back to the day it was typed for. Check both days on the rota.',
        );
      }
    }
    items.push(item);
  }

  // ---- Special visits waiting for a manager (Hours approvals) ------------------------------------
  const held = await db.employeeHoursApproval.findMany({
    where: {
      status: 'PENDING',
      requestType: 'SERVICE_USER_VISIT_OVER_HOURS',
      createdAt: { lt: options.writtenBefore },
      requestPayload: { path: ['kind'], equals: 'SPECIAL_VISIT' },
    },
    select: { id: true, requestPayload: true, serviceUserId: true },
  });
  const heldPeople = new Map(
    (
      await db.serviceUser.findMany({
        where: {
          id: {
            in: held
              .map((h) => h.serviceUserId)
              .filter((x): x is string => !!x),
          },
        },
        select: { id: true, firstName: true, lastName: true },
      })
    ).map((s) => [s.id, `${s.firstName} ${s.lastName}`.trim()]),
  );
  const heldDone = await correctedIds(
    db,
    'EmployeeHoursApproval',
    held.map((h) => h.id),
  );
  for (const h of held) {
    const p = (h.requestPayload ?? {}) as {
      specialVisit?: {
        startDateTime?: string;
        endDateTime?: string;
        title?: string;
      };
    };
    const s = p.specialVisit?.startDateTime
      ? new Date(p.specialVisit.startDateTime)
      : null;
    const e = p.specialVisit?.endDateTime
      ? new Date(p.specialVisit.endDateTime)
      : null;
    if (!s || !e || Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()))
      continue;
    const newStart = correctedInstant(s, orgZone);
    const newEnd = correctedInstant(e, orgZone);
    if (newStart.getTime() <= now.getTime()) continue;
    if (same(newStart, s) && same(newEnd, e)) continue;
    const item: BstFixItem = {
      kind: 'held_special_visit',
      id: h.id,
      label: `Special visit waiting for approval "${p.specialVisit?.title ?? ''}"`,
      person: heldPeople.get(h.serviceUserId ?? '') ?? '—',
      timeZone: orgZone,
      oldStart: s,
      oldEnd: e,
      newStart,
      newEnd,
      notes: [
        'Corrects the request, so the visit is made at the right time when a manager approves it.',
      ],
    };
    if (heldDone.has(h.id)) item.skip = 'Already corrected.';
    items.push(item);
  }
  return items;
}

/** Shift one planned item; re-checks it in the transaction and writes the audit row. */
async function applyItem(
  tx: Prisma.TransactionClient,
  item: BstFixItem,
  runId: string,
): Promise<boolean> {
  const audit = (
    recordType: string,
    oldValues: object,
    newValues: object,
    description: string,
  ) =>
    tx.auditLog.create({
      data: {
        module: AuditModule.SCRIPTS,
        action: BST_FIX_ACTION,
        recordType,
        recordId: item.id,
        description,
        oldValues: oldValues,
        newValues: newValues,
        metadata: {
          runId,
          script: 'a5-bst-form-times',
          timeZone: item.timeZone,
          label: item.label,
          person: item.person,
        },
      },
    });

  if (item.kind === 'employee_absence') {
    const res = await tx.employeeAbsenceRecord.updateMany({
      where: {
        id: item.id,
        fromDateTime: item.oldStart,
        toDateTime: item.oldEnd!,
        deletedAt: null,
      },
      data: { fromDateTime: item.newStart, toDateTime: item.newEnd! },
    });
    if (res.count !== 1) return false;
    await audit(
      'EmployeeAbsenceRecord',
      { fromDateTime: item.oldStart, toDateTime: item.oldEnd },
      { fromDateTime: item.newStart, toDateTime: item.newEnd },
      `${item.label} for ${item.person}: time typed in the old form moved to the real time`,
    );
    return true;
  }

  if (item.kind === 'special_visit') {
    const res = await tx.scheduledJob.updateMany({
      where: {
        id: item.id,
        scheduledStartDateTime: item.oldStart,
        scheduledEndDateTime: item.oldEnd,
      },
      data: {
        scheduledStartDateTime: item.newStart,
        scheduledEndDateTime: item.newEnd,
      },
    });
    if (res.count !== 1) return false;
    const visits = await tx.scheduledVisit.updateMany({
      where: {
        scheduledJobId: item.id,
        deletedAt: null,
        scheduledStartDateTime: item.oldStart,
        scheduledEndDateTime: item.oldEnd,
      },
      data: {
        scheduledStartDateTime: item.newStart,
        scheduledEndDateTime: item.newEnd,
      },
    });
    const allocations = await tx.jobAllocation.updateMany({
      where: {
        scheduledJobId: item.id,
        deletedAt: null,
        scheduledStartDateTime: item.oldStart,
        scheduledEndDateTime: item.oldEnd,
      },
      data: {
        scheduledStartDateTime: item.newStart,
        scheduledEndDateTime: item.newEnd,
      },
    });
    // A carer-hours request waiting on this visit puts the carer on it at its own copy of the time.
    const waiting = await tx.employeeHoursApproval.findMany({
      where: {
        status: 'PENDING',
        requestPayload: { path: ['scheduledJobId'], equals: item.id },
      },
      select: { id: true, requestPayload: true },
    });
    let requests = 0;
    for (const w of waiting) {
      const p = (w.requestPayload ?? {}) as Record<string, unknown>;
      if (p.start !== item.oldStart.toISOString()) continue;
      await tx.employeeHoursApproval.update({
        where: { id: w.id },
        data: {
          requestPayload: {
            ...p,
            start: item.newStart.toISOString(),
            end: item.newEnd?.toISOString() ?? p.end,
          } as Prisma.InputJsonValue,
        },
      });
      requests += 1;
    }
    await audit(
      'ScheduledJob',
      {
        scheduledStartDateTime: item.oldStart,
        scheduledEndDateTime: item.oldEnd,
      },
      {
        scheduledStartDateTime: item.newStart,
        scheduledEndDateTime: item.newEnd,
      },
      `${item.label} for ${item.person}: time typed in the old form moved to the real time (visits ${visits.count}, allocations ${allocations.count}, waiting requests ${requests})`,
    );
    return true;
  }

  const row = await tx.employeeHoursApproval.findFirst({
    where: { id: item.id, status: 'PENDING' },
    select: { requestPayload: true },
  });
  const p = (row?.requestPayload ?? null) as
    | (Record<string, unknown> & { specialVisit?: Record<string, unknown> })
    | null;
  if (
    !p?.specialVisit ||
    p.specialVisit.startDateTime !== item.oldStart.toISOString()
  )
    return false;
  const tz = item.timeZone;
  const next = {
    ...p,
    date: dayKeyInTimeZone(item.newStart, tz),
    startsAt: item.newStart.toISOString(),
    endsAt: item.newEnd!.toISOString(),
    startTime: formatHmInTimeZone(item.newStart, tz),
    endTime: formatHmInTimeZone(item.newEnd!, tz),
    specialVisit: {
      ...p.specialVisit,
      startDateTime: item.newStart.toISOString(),
      endDateTime: item.newEnd!.toISOString(),
    },
  };
  await tx.employeeHoursApproval.update({
    where: { id: item.id },
    data: { requestPayload: next },
  });
  await audit(
    'EmployeeHoursApproval',
    { startDateTime: item.oldStart, endDateTime: item.oldEnd },
    { startDateTime: item.newStart, endDateTime: item.newEnd },
    `${item.label} for ${item.person}: time typed in the old form moved to the real time`,
  );
  return true;
}

/** Apply the plan: each record in its own transaction, re-checked so nothing is shifted twice. */
export async function applyBstFormTimeFix(
  db: PrismaClient,
  items: BstFixItem[],
  runId: string,
): Promise<{ changed: BstFixItem[]; unchanged: BstFixItem[] }> {
  const changed: BstFixItem[] = [];
  const unchanged: BstFixItem[] = [];
  for (const item of items) {
    if (item.skip) continue;
    const ok = await db.$transaction(async (tx) => {
      const already = await tx.auditLog.findFirst({
        where: { action: BST_FIX_ACTION, recordId: item.id },
        select: { id: true },
      });
      return already ? false : applyItem(tx, item, runId);
    });
    (ok ? changed : unchanged).push(item);
  }
  return { changed, unchanged };
}

/** One line per record for the dry-run list: record, person, old time, new time. */
export function describeBstFixItem(item: BstFixItem): string {
  const tz = item.timeZone;
  const span = (s: Date, e: Date | null) => `${fmt(s, tz)} → ${fmt(e, tz)}`;
  // Already moved by an earlier run: its times are the corrected ones; the old/new lines would mislead.
  if (item.skip === 'Already corrected.') {
    return `LEAVE  ${item.kind} ${item.id} | ${item.label} | ${item.person}\n       why left: already corrected by an earlier run (now ${span(item.oldStart, item.oldEnd)})`;
  }
  return [
    `${item.skip ? 'LEAVE ' : 'CHANGE'} ${item.kind} ${item.id} | ${item.label} | ${item.person}`,
    `       old: ${span(item.oldStart, item.oldEnd)}`,
    `       new: ${span(item.newStart, item.newEnd)}`,
    ...(item.skip ? [`       why left: ${item.skip}`] : []),
    ...item.notes.map((n) => `       note: ${n}`),
  ].join('\n');
}
