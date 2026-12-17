import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import type { CarePolicyService } from '../care-policies/care-policy.service';
import type { ScheduleLifecycleImpactService } from '../schedule-lifecycle-impact/schedule-lifecycle-impact.service';
import type { ScheduleImpactResult } from '../schedule-lifecycle-impact/schedule-lifecycle-impact.util';
import { describeAbsenceReplacement, planAbsenceReplacement, type AbsenceReplacement } from './absence-overlap.util';
import type { AbsenceBookedVisitChoice, AbsenceOverlapResolution } from './dto/employee-absence.dto';

/** Office reference shown on the Absences page, e.g. ABS-0001. */
export function absenceRef(recordNo: number): string {
  return `ABS-${String(recordNo).padStart(4, '0')}`;
}

/**
 * The two questions asked before time off is saved, whether it is typed on the Absences page or comes
 * from a holiday booking: overlapping absences (AB-1) and booked visits (AB-2).
 */
export class AbsenceChecks {
  constructor(
    private readonly prisma: PrismaService,
    private readonly carePolicies: CarePolicyService,
    private readonly scheduleImpact: ScheduleLifecycleImpactService,
  ) {}

  /**
   * AB-1: other absences of the same person over this time (Care policies › Overlapping absences).
   * Returns the changes to make to them when the office chose to replace the overlapping part;
   * otherwise refuses with the overlapping records so the office can choose.
   */
  async checkOverlaps(
    employeeId: string,
    span: { from: Date; to: Date },
    excludeId: string | null,
    resolution: AbsenceOverlapResolution | undefined,
  ): Promise<AbsenceReplacement[]> {
    const overlapping = await this.prisma.employeeAbsenceRecord.findMany({
      where: {
        employeeId,
        deletedAt: null,
        ...(excludeId ? { id: { not: excludeId } } : {}),
        fromDateTime: { lt: span.to },
        toDateTime: { gt: span.from },
      },
      orderBy: { fromDateTime: 'asc' },
      select: { id: true, recordNo: true, absenceType: true, fromDateTime: true, toDateTime: true, holidayId: true },
    });
    if (!overlapping.length) return [];
    const mode = await this.carePolicies.value<string>('ABSENCE_OVERLAP');
    const incoming = { fromDateTime: span.from, toDateTime: span.to };
    const plans = overlapping.map((row) => ({ row, change: planAbsenceReplacement(incoming, row)! }));
    const fromHoliday = overlapping.filter((row) => row.holidayId);

    if (resolution === 'REPLACE') {
      if (fromHoliday.length) {
        throw new ConflictException({
          code: 'ABSENCE_OVERLAP_HOLIDAY',
          message: `${fromHoliday.map((r) => absenceRef(r.recordNo)).join(', ')} comes from a holiday booking. Change the dates on the holiday first, then record this absence.`,
        });
      }
      return plans.map((p) => p.change);
    }
    if (mode === 'ALLOW') return [];
    if (resolution === 'SAVE_ANYWAY' && mode === 'WARN') return [];

    const canSaveAnyway = mode === 'WARN';
    throw new ConflictException({
      code: 'ABSENCE_OVERLAP',
      message: canSaveAnyway
        ? 'This overlaps another absence for the same person. Both would count in totals, holiday balance and pay.'
        : 'This overlaps another absence for the same person. Replace the overlapping part or change the dates.',
      mode,
      canSaveAnyway,
      canReplace: fromHoliday.length === 0,
      overlaps: plans.map(({ row, change }) => ({
        id: row.id,
        recordId: absenceRef(row.recordNo),
        absenceType: row.absenceType,
        fromDateTime: row.fromDateTime.toISOString(),
        toDateTime: row.toDateTime.toISOString(),
        fromHoliday: Boolean(row.holidayId),
        ifReplaced: describeAbsenceReplacement(change),
      })),
    });
  }

  async applyReplacements(
    tx: Prisma.TransactionClient,
    userId: string,
    replacements: AbsenceReplacement[],
  ): Promise<void> {
    for (const change of replacements) {
      if (change.kind === 'REMOVE') {
        await tx.employeeAbsenceRecord.update({
          where: { id: change.id },
          data: { deletedAt: new Date(), isActive: false, updatedById: userId },
        });
      } else if (change.kind === 'TRIM_END') {
        await tx.employeeAbsenceRecord.update({
          where: { id: change.id },
          data: { toDateTime: change.toDateTime, updatedById: userId },
        });
      } else if (change.kind === 'TRIM_START') {
        await tx.employeeAbsenceRecord.update({
          where: { id: change.id },
          data: { fromDateTime: change.fromDateTime, updatedById: userId },
        });
      } else {
        const original = await tx.employeeAbsenceRecord.update({
          where: { id: change.id },
          data: { toDateTime: change.toDateTime, updatedById: userId },
        });
        const {
          id: _id,
          recordNo: _recordNo,
          holidayId: _holidayId,
          createdAt: _createdAt,
          updatedAt: _updatedAt,
          ...copy
        } = original;
        await tx.employeeAbsenceRecord.create({
          data: {
            ...copy,
            fromDateTime: change.secondPart.fromDateTime,
            toDateTime: change.secondPart.toDateTime,
            createdById: userId,
            updatedById: userId,
          },
        });
      }
    }
  }

  /**
   * AB-2: visits the person is booked on during the absence (Care policies › When an absence is
   * recorded). Returns whether to take them off; when the office must choose, refuses with the visits.
   */
  async checkBookedVisits(
    employeeId: string,
    span: { from: Date; to: Date },
    choice: AbsenceBookedVisitChoice | undefined,
    what: 'absence' | 'holiday' = 'absence',
  ): Promise<boolean> {
    const mode = await this.carePolicies.value<string>('ABSENCE_BOOKED_VISITS');
    if (mode === 'LEAVE' || choice === 'KEEP') return false;
    if (mode === 'UNASSIGN' || choice === 'UNASSIGN') return true;
    const booked = await this.scheduleImpact.previewEmployeeVisitsInWindow({ employeeId, ...span, wholeDays: what === 'holiday' });
    if (booked.total === 0) return false;
    throw new ConflictException({
      code: 'ABSENCE_HAS_BOOKED_VISITS',
      message: `They are booked on ${booked.total} visit${booked.total === 1 ? '' : 's'} during this ${what}. Take them off, or keep the visits as they are?`,
      total: booked.total,
      visits: booked.visits.map((v) => ({
        scheduledJobId: v.scheduledJobId,
        jobName: v.jobName,
        serviceUserName: v.serviceUserName,
        start: v.start.toISOString(),
        end: v.end?.toISOString() ?? null,
      })),
    });
  }

  unassignVisits(
    tx: Prisma.TransactionClient,
    userId: string,
    employeeId: string,
    span: { from: Date; to: Date },
    absenceType: string,
  ): Promise<ScheduleImpactResult> {
    return this.scheduleImpact.unallocateEmployeeJobsInRange(
      userId,
      {
        employeeId,
        fromDate: span.from,
        toDate: span.to,
        reason: `Absence: ${absenceType}`,
        source: 'employee_absence',
        // Absences have real start and end times: only visits in that window are affected.
        exactWindow: true,
      },
      undefined,
      tx,
    );
  }
}
