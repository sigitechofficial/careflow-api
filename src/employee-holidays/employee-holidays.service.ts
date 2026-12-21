import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CarePolicyService } from '../care-policies/care-policy.service';
import { AbsenceChecks } from '../employee-absences/absence-checks';
import type {
  AbsenceBookedVisitChoice,
  AbsenceOverlapResolution,
} from '../employee-absences/dto/employee-absence.dto';
import { ScheduleLifecycleImpactService } from '../schedule-lifecycle-impact/schedule-lifecycle-impact.service';
import type { ScheduleImpactResult } from '../schedule-lifecycle-impact/schedule-lifecycle-impact.util';
import { CreateEmployeeHolidayDto } from './dto/create-employee-holiday.dto';
import { UpdateEmployeeHolidayDto } from './dto/update-employee-holiday.dto';

/**
 * Whole-day holiday bookings map to an absence span of
 * start date 00:00 UTC → end date 23:55 UTC (absence tracker convention).
 */
function holidayAbsenceSpan(startDate: Date, endDate: Date): { from: Date; to: Date } {
  const from = new Date(
    Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate()),
  );
  const to = new Date(
    Date.UTC(endDate.getUTCFullYear(), endDate.getUTCMonth(), endDate.getUTCDate(), 23, 55),
  );
  return { from, to };
}

const day = (d: Date) => d.toISOString().slice(0, 10);

type HolidayAnswers = {
  overlapResolution?: AbsenceOverlapResolution;
  bookedVisits?: AbsenceBookedVisitChoice;
  applyToSchedule?: boolean;
};

@Injectable()
export class EmployeeHolidaysService {
  private readonly checks: AbsenceChecks;

  constructor(
    private readonly prisma: PrismaService,
    private readonly scheduleImpact: ScheduleLifecycleImpactService,
    carePolicies: CarePolicyService,
  ) {
    this.checks = new AbsenceChecks(prisma, carePolicies, scheduleImpact);
  }

  /** A holiday is an absence, so it is checked by the same two settings (AB-1, AB-2). */
  private async askBeforeSaving(
    employeeId: string,
    days: { startDate: Date; endDate: Date },
    linkedAbsenceId: string | null,
    answers: HolidayAnswers,
  ) {
    const replacements = await this.checks.checkOverlaps(
      employeeId,
      holidayAbsenceSpan(days.startDate, days.endDate),
      linkedAbsenceId,
      answers.overlapResolution,
    );
    const olderTab =
      answers.applyToSchedule === undefined ? undefined : answers.applyToSchedule ? 'UNASSIGN' : 'KEEP';
    const unassign = await this.checks.checkBookedVisits(
      employeeId,
      { from: days.startDate, to: days.endDate },
      answers.bookedVisits ?? olderTab,
      'holiday',
    );
    return { replacements, unassign };
  }

  /** After the holiday is saved: this also tells the branch's managers which visits need cover. */
  private unassignVisits(
    userId: string,
    holiday: { employeeId: string; startDate: Date; endDate: Date; notes: string | null },
  ): Promise<ScheduleImpactResult> {
    return this.scheduleImpact.unallocateEmployeeJobsInRange(userId, {
      employeeId: holiday.employeeId,
      fromDate: holiday.startDate,
      toDate: holiday.endDate,
      reason: holiday.notes?.trim() ? `Employee holiday: ${holiday.notes.trim()}` : 'Employee holiday',
      source: 'employee_holiday',
    });
  }

  /**
   * Upserts the UKVI absence-tracker record linked to a holiday booking so annual
   * leave only needs to be entered once. Only booking-derived fields (span, notes)
   * are overwritten on sync; compliance fields edited on the tracker are preserved.
   */
  private async syncAbsenceRecord(
    tx: Prisma.TransactionClient,
    userId: string,
    holiday: { id: string; employeeId: string; startDate: Date; endDate: Date; notes: string | null },
  ) {
    const { from, to } = holidayAbsenceSpan(holiday.startDate, holiday.endDate);
    const existing = await tx.employeeAbsenceRecord.findUnique({
      where: { holidayId: holiday.id },
      select: { id: true, deletedAt: true },
    });
    if (existing) {
      await tx.employeeAbsenceRecord.update({
        where: { id: existing.id },
        data: {
          fromDateTime: from,
          toDateTime: to,
          notes: holiday.notes?.trim() || null,
          // Restore the record if the holiday is re-edited after tracker-side deletion.
          deletedAt: null,
          isActive: true,
          updatedById: userId,
        },
      });
      return;
    }
    await tx.employeeAbsenceRecord.create({
      data: {
        employeeId: holiday.employeeId,
        holidayId: holiday.id,
        absenceType: 'Holiday',
        fromDateTime: from,
        toDateTime: to,
        notes: holiday.notes?.trim() || null,
        permissionStatus: 'Authorised',
        evidenceTypeRequired: 'Approved annual leave record',
        evidenceHeld: true,
        evidenceReceivedDate: from,
        evidenceNotesStatus: 'Notes Received',
        managerAction: 'No action unless required',
        responsiblePerson: 'HR / Compliance',
        createdById: userId,
        updatedById: userId,
      },
    });
  }

  async list(employeeId: string) {
    const items = await this.prisma.employeeHoliday.findMany({
      where: { employeeId, deletedAt: null },
      orderBy: { startDate: 'desc' },
    });
    return { data: items };
  }

  async create(userId: string, employeeId: string, dto: CreateEmployeeHolidayDto) {
    await this.ensureEmployee(employeeId);
    if (dto.endDate.getTime() < dto.startDate.getTime()) {
      throw new BadRequestException('endDate must be on or after startDate');
    }
    const { applyToSchedule, overlapResolution, bookedVisits, ...holidayData } = dto;
    const { replacements, unassign } = await this.askBeforeSaving(employeeId, dto, null, {
      applyToSchedule,
      overlapResolution,
      bookedVisits,
    });
    const holiday = await this.prisma.$transaction(async (tx) => {
      await this.checks.applyReplacements(tx, userId, replacements);
      const holiday = await tx.employeeHoliday.create({
        data: { employeeId, ...holidayData, createdById: userId },
      });
      await this.syncAbsenceRecord(tx, userId, holiday);
      return holiday;
    });
    const scheduleImpact = unassign ? await this.unassignVisits(userId, holiday) : undefined;
    return {
      message: 'Holiday created',
      data: holiday,
      meta: this.saved(replacements.length, scheduleImpact),
    };
  }

  async update(userId: string, employeeId: string, holidayId: string, dto: UpdateEmployeeHolidayDto) {
    await this.ensureEmployee(employeeId);
    const existing = await this.prisma.employeeHoliday.findFirst({
      where: { id: holidayId, employeeId, deletedAt: null },
    });
    if (!existing) throw new NotFoundException('Holiday not found');

    const startDate = dto.startDate ?? existing.startDate;
    const endDate = dto.endDate ?? existing.endDate;
    if (endDate.getTime() < startDate.getTime()) {
      throw new BadRequestException('endDate must be on or after startDate');
    }

    const { applyToSchedule, overlapResolution, bookedVisits, ...changes } = dto;
    // Asked again only when the dates change, as on the Absences page.
    const datesChanged = day(startDate) !== day(existing.startDate) || day(endDate) !== day(existing.endDate);
    const linked = datesChanged
      ? await this.prisma.employeeAbsenceRecord.findUnique({ where: { holidayId }, select: { id: true } })
      : null;
    const { replacements, unassign } = datesChanged
      ? await this.askBeforeSaving(employeeId, { startDate, endDate }, linked?.id ?? null, {
          applyToSchedule,
          overlapResolution,
          bookedVisits,
        })
      : { replacements: [], unassign: false };

    const holiday = await this.prisma.$transaction(async (tx) => {
      await this.checks.applyReplacements(tx, userId, replacements);
      const holiday = await tx.employeeHoliday.update({
        where: { id: holidayId },
        data: { ...changes, updatedById: userId },
      });
      await this.syncAbsenceRecord(tx, userId, holiday);
      return holiday;
    });
    const scheduleImpact = unassign ? await this.unassignVisits(userId, holiday) : undefined;
    return {
      message: 'Holiday updated',
      data: holiday,
      meta: this.saved(replacements.length, scheduleImpact),
    };
  }

  private saved(overlapsReplaced: number, scheduleImpact: ScheduleImpactResult | undefined) {
    return {
      ...(overlapsReplaced ? { overlapsReplaced } : {}),
      ...(scheduleImpact ? { scheduleImpact } : {}),
    };
  }

  async remove(userId: string, employeeId: string, holidayId: string) {
    await this.ensureEmployee(employeeId);
    const existing = await this.prisma.employeeHoliday.findFirst({
      where: { id: holidayId, employeeId, deletedAt: null },
    });
    if (!existing) throw new NotFoundException('Holiday not found');

    await this.prisma.$transaction(async (tx) => {
      await tx.employeeHoliday.update({
        where: { id: holidayId },
        data: { deletedAt: new Date(), deletedById: userId, isActive: false },
      });
      await tx.employeeAbsenceRecord.updateMany({
        where: { holidayId, deletedAt: null },
        data: { deletedAt: new Date(), isActive: false, updatedById: userId },
      });
    });
    return { message: 'Holiday deleted', data: {} };
  }

  private async ensureEmployee(employeeId: string) {
    const exists = await this.prisma.employee.findFirst({ where: { id: employeeId, deletedAt: null } });
    if (!exists) throw new NotFoundException('Employee not found');
  }
}

