/**
 * M-7 one-off data correction: due times of doses the office recorded in summer time.
 *
 * The office medication screens saved a dose's due time as if it were UTC ("08:00" → 08:00Z, which is 09:00 in
 * London in July). The carer app saved the real time. New records are right and also keep the due day and clock
 * time; the MAR chart already reads old records correctly (mar-due-time.util.ts). This makes the stored values
 * right too, so nothing that reads the column directly is an hour out.
 *
 * Changed: current records saved before M-7 (no `dueDate`), written by the office, where the stored UTC clock
 * time differs from the organisation's. Only `scheduledDateTime`, `dueDate` and `dueTime` change. The time the
 * dose was given, its outcome, notes and who recorded it are never touched.
 * Not changed: winter records (already right), carer-app records, PRN doses (no due time), replaced
 * (superseded) and deleted records, which stay exactly as they were written.
 *
 * Running it again changes nothing: a corrected record has a `dueDate`. Every change writes an audit entry.
 */
import { Prisma, PrismaClient } from '@prisma/client';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import {
  dayKeyInTimeZone,
  formatHmInTimeZone,
} from '../common/utils/operational-day.util';
import {
  isOfficeUtcDue,
  loadMarTimeZone,
  MAR_DUE_SELECT,
  marDue,
} from '../medications/mar-due-time.util';

export type MarDueFixItem = {
  id: string;
  medicine: string;
  person: string;
  timeZone: string;
  oldAt: Date;
  newAt: Date;
  dueDate: string;
  dueTime: string;
  /** How we know the office wrote it as UTC. */
  evidence: 'MEDICINE_SLOT' | 'RECORDED_BY_OFFICE';
  notes: string[];
};

type Db = PrismaClient | Prisma.TransactionClient;

const PAGE = 1_000;

export async function planMarDueFix(db: Db): Promise<MarDueFixItem[]> {
  const timeZone = await loadMarTimeZone(db);
  const items: MarDueFixItem[] = [];
  let after: string | undefined;
  for (;;) {
    const rows = await db.medicationAdministrationEvent.findMany({
      where: {
        dueDate: null,
        scheduledDateTime: { not: null },
        isPrn: false,
        deletedAt: null,
        supersededAt: null,
        createdById: { not: null },
      },
      select: {
        ...MAR_DUE_SELECT,
        id: true,
        serviceUserMedicationId: true,
        medicationNameSnapshot: true,
        medication: { select: { medicationName: true } },
        serviceUser: { select: { firstName: true, lastName: true } },
      },
      orderBy: { id: 'asc' },
      take: PAGE,
      ...(after ? { cursor: { id: after }, skip: 1 } : {}),
    });
    for (const r of rows) {
      if (!isOfficeUtcDue(r, timeZone)) continue;
      const due = marDue(r, timeZone)!;
      if (!due.at || !due.hm) continue;
      const item: MarDueFixItem = {
        id: r.id,
        medicine: r.medicationNameSnapshot ?? r.medication.medicationName,
        person: `${r.serviceUser.firstName} ${r.serviceUser.lastName}`.trim(),
        timeZone,
        oldAt: r.scheduledDateTime!,
        newAt: due.at,
        dueDate: due.date,
        dueTime: due.hm,
        evidence:
          r.schedule?.dueTime?.trim() === due.hm
            ? 'MEDICINE_SLOT'
            : 'RECORDED_BY_OFFICE',
        notes: [],
      };
      const twin = await db.medicationAdministrationEvent.findFirst({
        where: {
          id: { not: r.id },
          serviceUserMedicationId: r.serviceUserMedicationId,
          scheduledDateTime: due.at,
          deletedAt: null,
          supersededAt: null,
        },
        select: { id: true },
      });
      if (twin) {
        item.notes.push(
          `Another current record (${twin.id}) is already due at that time: the dose may be recorded twice. Check both.`,
        );
      }
      items.push(item);
    }
    if (rows.length < PAGE) return items;
    after = rows[rows.length - 1].id;
  }
}

export async function applyMarDueFix(
  db: PrismaClient,
  items: MarDueFixItem[],
  runId: string,
): Promise<{ changed: MarDueFixItem[]; unchanged: MarDueFixItem[] }> {
  const changed: MarDueFixItem[] = [];
  const unchanged: MarDueFixItem[] = [];
  for (const item of items) {
    const ok = await db.$transaction(async (tx) => {
      // Only if the record is still as it was listed.
      const { count } = await tx.medicationAdministrationEvent.updateMany({
        where: {
          id: item.id,
          scheduledDateTime: item.oldAt,
          dueDate: null,
          supersededAt: null,
          deletedAt: null,
        },
        data: {
          scheduledDateTime: item.newAt,
          dueDate: new Date(`${item.dueDate}T00:00:00.000Z`),
          dueTime: item.dueTime,
        },
      });
      if (count !== 1) return false;
      await tx.auditLog.create({
        data: {
          module: AuditModule.SCRIPTS,
          action: AuditAction.MAR_DUE_TIME_CORRECTED,
          recordType: 'MedicationAdministrationEvent',
          recordId: item.id,
          oldValues: {
            scheduledDateTime: item.oldAt.toISOString(),
            dueDate: null,
            dueTime: null,
          },
          newValues: {
            scheduledDateTime: item.newAt.toISOString(),
            dueDate: item.dueDate,
            dueTime: item.dueTime,
          },
          metadata: {
            runId,
            finding: 'M-7',
            evidence: item.evidence,
            timeZone: item.timeZone,
          },
        },
      });
      return true;
    });
    (ok ? changed : unchanged).push(item);
  }
  return { changed, unchanged };
}

export function describeMarDueFixItem(item: MarDueFixItem): string {
  const show = (d: Date) =>
    `${dayKeyInTimeZone(d, item.timeZone)} ${formatHmInTimeZone(d, item.timeZone)} (${d.toISOString()})`;
  return [
    `CHANGE ${item.id} | ${item.medicine} | ${item.person}`,
    `       old: ${show(item.oldAt)}`,
    `       new: ${show(item.newAt)}`,
    `       why: ${
      item.evidence === 'MEDICINE_SLOT'
        ? `the medicine's own time is ${item.dueTime}`
        : 'recorded by the office, with no medicine time to compare. Check it.'
    }`,
    ...item.notes.map((n) => `       note: ${n}`),
  ].join('\n');
}
