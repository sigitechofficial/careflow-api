import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
  EcmAuditEventType,
  ScheduledVisitStatus,
  VisitAttendanceEventType,
  VisitAttendanceVerificationMethod,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { VisitReconciliationsService } from '../billing/visit-reconciliations.service';
import { recordOfficeAttendanceTime } from '../visit-attendance/visit-attendance-verification.store';
import { VisitAttendanceService } from '../visit-attendance/visit-attendance.service';
import { humaniseCode } from '../notifications/notification-kinds';
import { EcmAuditService } from './ecm-audit.service';
import { EcmEvaluationService } from './ecm-evaluation.service';
import { CarePolicyService } from '../care-policies/care-policy.service';
import { ScheduledJobsHousekeepingService } from '../scheduled-jobs-housekeeping/scheduled-jobs-housekeeping.service';
import { ScheduledVisitStatus as LocalVisitStatus } from '../scheduled-visits/enums/scheduled-visit-status.enum';

export type ManualAttendanceInput = {
  scheduledJobId: string;
  employeeId: string;
  eventType: 'CHECK_IN' | 'CHECK_OUT';
  occurredAt: string;
  reasonCode: string;
  note?: string;
  approvedByUserId: string;
  overrideGeofence?: boolean;
};

/**
 * Office manual attendance + amendments (BE1.10).
 * Append-only: never mutate prior VisitAttendanceEvent rows.
 */
@Injectable()
export class EcmManualAttendanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly attendance: VisitAttendanceService,
    private readonly evaluation: EcmEvaluationService,
    private readonly audit: EcmAuditService,
    private readonly reconciliations: VisitReconciliationsService,
    // The completion path lives in housekeeping, which already depends on ECM: resolved when used.
    @Optional() private readonly moduleRef?: ModuleRef,
    @Optional() private readonly carePolicies?: CarePolicyService,
  ) {}

  async recordManual(input: ManualAttendanceInput) {
    if (!input.reasonCode?.trim()) {
      throw new BadRequestException('reasonCode is required for manual attendance');
    }
    const job = await this.prisma.scheduledJob.findFirst({
      where: { id: input.scheduledJobId, deletedAt: null },
      include: {
        visits: {
          where: { deletedAt: null, isActive: true },
          orderBy: { scheduledStartDateTime: 'asc' },
          take: 1,
        },
        allocations: {
          where: {
            deletedAt: null,
            isActive: true,
            unallocatedAt: null,
            employeeId: input.employeeId,
          },
          take: 1,
        },
      },
    });
    if (!job) throw new NotFoundException('Scheduled job not found');

    const employee = await this.prisma.employee.findFirst({
      where: { id: input.employeeId, deletedAt: null },
      select: { id: true },
    });
    if (!employee) throw new NotFoundException('Employee not found');

    const occurredAt = new Date(input.occurredAt);
    if (Number.isNaN(occurredAt.getTime())) {
      throw new BadRequestException('occurredAt must be a valid ISO datetime');
    }

    const eventType =
      input.eventType === 'CHECK_OUT'
        ? VisitAttendanceEventType.CHECK_OUT
        : VisitAttendanceEventType.CHECK_IN;

    const notes = [
      `MANUAL:${input.reasonCode.trim()}`,
      input.note?.trim() || null,
      `approvedBy:${input.approvedByUserId}`,
      input.overrideGeofence ? 'geofenceOverride:true' : null,
    ]
      .filter(Boolean)
      .join(' | ');

    const event = await this.attendance.recordEvent({
      scheduledJobId: job.id,
      scheduledVisitId: job.visits[0]?.id ?? null,
      jobAllocationId: job.allocations[0]?.id ?? null,
      employeeId: input.employeeId,
      eventType,
      verificationMethod: VisitAttendanceVerificationMethod.MANUAL_OFFICE,
      occurredAt,
      outsideGeofence: Boolean(input.overrideGeofence),
      outsideGeofenceReason: input.overrideGeofence
        ? 'Office manual entry with geofence override'
        : null,
      identityConfirmed: true,
      notes,
      recordedByUserId: input.approvedByUserId,
    });

    await this.audit.append({
      eventType: EcmAuditEventType.ATTENDANCE_AMENDED,
      scheduledJobId: job.id,
      actorUserId: input.approvedByUserId,
      summary: `Office recorded the ${eventType === VisitAttendanceEventType.CHECK_OUT ? 'check-out' : 'check-in'}: ${humaniseCode(input.reasonCode.trim())}`,
      detail: {
        eventId: event.id,
        eventType,
        reasonCode: input.reasonCode.trim(),
        note: input.note ?? null,
        occurredAt: occurredAt.toISOString(),
        employeeId: input.employeeId,
        overrideGeofence: Boolean(input.overrideGeofence),
      },
    });

    await this.evaluation.evaluateJobSafe(job.id);
    const pay = await this.carryIntoPay(job, input, occurredAt);
    return { data: { eventId: event.id, eventType, confidenceImpact: 'MANUALLY_VERIFIED', pay } };
  }

  /**
   * VW-15: an office-verified time on a completed visit becomes the recorded attendance of that
   * carer, and pay follows it: draft pay is repriced, pay already settled gets a pay correction
   * (see VisitReconciliationsService.applyAttendanceCorrection). The original events stay as they
   * are; this is a new, attributed fact on top of them.
   * A visit that is not completed yet is left alone: its times are settled when it completes.
   */
  private async carryIntoPay(
    job: {
      id: string;
      serviceUserId?: string | null;
      metadata: unknown;
      visits: Array<{ id: string; status: ScheduledVisitStatus; actualStartDateTime: Date | null; actualEndDateTime: Date | null }>;
      allocations: Array<{ id: string; actualStartDateTime: Date | null; actualEndDateTime: Date | null }>;
    },
    input: ManualAttendanceInput,
    occurredAt: Date,
  ) {
    const visit = job.visits[0];
    const allocation = job.allocations[0];
    if (!visit) return null;
    const reason = [input.reasonCode.trim(), input.note?.trim()].filter(Boolean).join(': ');

    // R-04: the visit is still open. The carer's live record is left alone (a correction must not
    // overwrite what the carer is doing on the device); the office time is recorded for this carer
    // and becomes the recorded time when the visit completes. If the carer then reports something
    // different, the difference is flagged for review rather than one side silently winning.
    if (
      visit.status !== ScheduledVisitStatus.COMPLETED &&
      visit.status !== ScheduledVisitStatus.PARTIALLY_COMPLETED &&
      visit.status !== ScheduledVisitStatus.NOT_DELIVERED
    ) {
      // RT1: an office check-out finishes the carer's part the way their own clock-out would
      // (setting OFFICE_CHECK_OUT_OPEN_VISIT, default "finish"). Without this the allocation kept
      // no end time and the carer showed as busy for every new visit.
      if (input.eventType === 'CHECK_OUT' && (await this.officeCheckOutFinishes(job.serviceUserId))) {
        return this.finishOpenVisitForCarer(job, input, occurredAt, reason);
      }
      const { record } = await recordOfficeAttendanceTime(this.prisma, {
        scheduledJobId: job.id,
        employeeId: input.employeeId,
        jobAllocationId: allocation?.id,
        eventType: input.eventType,
        occurredAt,
        byUserId: input.approvedByUserId,
        reason,
        verified: false,
      });
      // The carer's completion arrived while this was being entered: the time could not be used
      // at completion. The record now asks for review; refresh the pay record so it is held.
      if (record.evidence) await this.reconciliations.ensureForVisitSafe(visit.id);
      return [
        {
          reconciliationId: null,
          visitRef: null,
          outcome: 'RECORDED_FOR_COMPLETION' as const,
          message:
            'The visit is still open. This time is recorded and will be used as the time for this carer when the visit is completed.',
          payableBefore: null,
          payableAfter: null,
        },
      ];
    }

    const isStart = input.eventType === 'CHECK_IN';
    const current = allocation ?? visit;
    const start = isStart ? occurredAt : (current.actualStartDateTime ?? visit.actualStartDateTime);
    const end = isStart ? (current.actualEndDateTime ?? visit.actualEndDateTime) : occurredAt;
    if (start && end && start.getTime() >= end.getTime()) {
      throw new BadRequestException(
        'The corrected time would put the start at or after the finish. Correct the other time first.',
      );
    }
    const timeField = isStart ? { actualStartDateTime: occurredAt } : { actualEndDateTime: occurredAt };

    const otherCarers = await this.prisma.jobAllocation.count({
      where: {
        scheduledJobId: job.id,
        deletedAt: null,
        isActive: true,
        unallocatedAt: null,
        employeeId: { not: input.employeeId },
      },
    });
    await this.prisma.$transaction(async (tx) => {
      if (allocation) {
        await tx.jobAllocation.update({ where: { id: allocation.id }, data: timeField });
      }
      // On a single-carer visit the visit carries the same times as its carer.
      if (!allocation || otherCarers === 0) {
        await tx.scheduledVisit.update({ where: { id: visit.id }, data: timeField });
      }
      // The office has now verified this carer's times: they no longer need review. Another
      // carer on the same visit keeps their own record (R-03).
      await recordOfficeAttendanceTime(tx, {
        scheduledJobId: job.id,
        employeeId: input.employeeId,
        jobAllocationId: allocation?.id,
        eventType: input.eventType,
        occurredAt,
        byUserId: input.approvedByUserId,
        reason,
        verified: true,
      });
    });

    const result = await this.reconciliations.applyAttendanceCorrection(visit.id, {
      userId: input.approvedByUserId,
      reason,
      jobAllocationId: allocation?.id ?? null,
    });
    return result.data;
  }

  private async officeCheckOutFinishes(serviceUserId: string | null | undefined): Promise<boolean> {
    if (!this.carePolicies) return true;
    const rule = await this.carePolicies.value<string>(
      'OFFICE_CHECK_OUT_OPEN_VISIT',
      serviceUserId ? { serviceUserId } : {},
    );
    return rule !== 'RECORD_ONLY';
  }

  /**
   * RT1: close this carer's part of an open visit at the office's time. Other carers still on the
   * visit keep it open; when nobody is left on it, the visit is completed through the same path as a
   * carer clock-out (housekeeping completeJob: visit and job status, times, pay records, audit).
   */
  private async finishOpenVisitForCarer(
    job: { id: string; visits: Array<{ id: string; actualStartDateTime: Date | null }> },
    input: ManualAttendanceInput,
    occurredAt: Date,
    reason: string,
  ) {
    const visit = job.visits[0];
    const allocations = await this.prisma.jobAllocation.findMany({
      where: { scheduledJobId: job.id, deletedAt: null, isActive: true, unallocatedAt: null },
      select: { id: true, employeeId: true, actualStartDateTime: true, actualEndDateTime: true },
    });
    const mine = allocations.find((a) => a.employeeId === input.employeeId) ?? null;
    const start = mine?.actualStartDateTime ?? visit.actualStartDateTime;
    if (!start) {
      throw new BadRequestException(
        'This carer has no start time on the visit. Record the check-in first, then the check-out.',
      );
    }
    if (start.getTime() >= occurredAt.getTime()) {
      throw new BadRequestException('The check-out time must be later than the check-in time.');
    }
    const stillOn = allocations.filter(
      (a) => a.id !== mine?.id && a.actualStartDateTime && !a.actualEndDateTime,
    );

    if (mine && stillOn.length > 0) {
      await this.prisma.$transaction(async (tx) => {
        await tx.jobAllocation.update({ where: { id: mine.id }, data: { actualEndDateTime: occurredAt } });
        await recordOfficeAttendanceTime(tx, {
          scheduledJobId: job.id,
          employeeId: input.employeeId,
          jobAllocationId: mine.id,
          eventType: input.eventType,
          occurredAt,
          byUserId: input.approvedByUserId,
          reason,
          verified: true,
        });
      });
      return [
        {
          reconciliationId: null,
          visitRef: null,
          outcome: 'CARER_FINISHED' as const,
          message: `Checked out. The visit stays open for the ${stillOn.length === 1 ? 'other carer' : `${stillOn.length} other carers`}.`,
          payableBefore: null,
          payableAfter: null,
        },
      ];
    }

    const housekeeping = this.moduleRef?.get(ScheduledJobsHousekeepingService, { strict: false });
    if (!housekeeping) throw new Error('Visit completion is not available');
    // Every carer who worked keeps their own times; this carer ends at the office's time.
    const carerActuals = allocations
      .filter((a) => a.id === mine?.id || a.actualStartDateTime)
      .map((a) => ({
        allocationId: a.id,
        actualStartDateTime: (a.id === mine?.id ? start : a.actualStartDateTime!).toISOString(),
        actualEndDateTime: (a.id === mine?.id ? occurredAt : (a.actualEndDateTime ?? occurredAt)).toISOString(),
      }));
    await housekeeping.completeJob(input.approvedByUserId, job.id, {
      status: LocalVisitStatus.COMPLETED,
      actualStartDateTime: start.toISOString(),
      actualEndDateTime: occurredAt.toISOString(),
      ...(carerActuals.length ? { carerActuals } : {}),
    });
    await recordOfficeAttendanceTime(this.prisma, {
      scheduledJobId: job.id,
      employeeId: input.employeeId,
      jobAllocationId: mine?.id,
      eventType: input.eventType,
      occurredAt,
      byUserId: input.approvedByUserId,
      reason,
      verified: true,
    });
    return [
      {
        reconciliationId: null,
        visitRef: null,
        outcome: 'VISIT_COMPLETED' as const,
        message: 'Checked out. The visit is completed and its pay records are updated.',
        payableBefore: null,
        payableAfter: null,
      },
    ];
  }

  async amendAttendance(input: ManualAttendanceInput & { originalEventId?: string }) {
    const result = await this.recordManual(input);
    if (input.originalEventId) {
      await this.audit.append({
        eventType: EcmAuditEventType.ATTENDANCE_AMENDED,
        scheduledJobId: input.scheduledJobId,
        actorUserId: input.approvedByUserId,
        summary: 'Office corrected an earlier attendance time (the earlier entry is kept)',
        detail: {
          originalEventId: input.originalEventId,
          newEventId: result.data.eventId,
          reasonCode: input.reasonCode.trim(),
        },
      });
    }
    return result;
  }
}
