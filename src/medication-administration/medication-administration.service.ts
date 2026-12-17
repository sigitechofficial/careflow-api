import { medicineIsTimeSensitive } from '../scheduling/time-sensitive-visit.util';
import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import {
  MedicationAdministrationStatus,
  MedicationKind,
  Prisma,
} from '@prisma/client';
import { DataAccessType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { auditSnapshot } from '../common/utils/audit-snapshot.util';
import { USER_DISPLAY_SELECT } from '../common/security/secret-fields';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { buildPaginationMeta } from '../common/utils/pagination.util';
import { assertActiveEmployee, assertServiceUserExists } from '../medications/medication.asserts';
import { supersedeMarEvent } from '../medications/mar-record.util';
import { recordDoseUsed, reverseDoseUsed } from '../medications/medication-stock-ledger.util';
import { validateMedicationAdministrationPayload } from '../medications/medication-administration.validation';
import { MedicationNotificationHook } from '../medications/medication-notification.hook';
import { MedicationAdministrationQueryDto, MedicationEventReportTypeFilter } from './dto/medication-administration-query.dto';
import { CreateMedicationAdministrationEventDto } from './dto/create-medication-administration-event.dto';
import { UpdateMedicationAdministrationEventDto } from './dto/update-medication-administration-event.dto';
import { administrationStatusToCode } from '../medication-charts/medication-chart-display.util';
import {
  resolveAdministrationFromEnumOnly,
  resolveAdministrationFromStatusCode,
  type StatusCodeResolution,
} from '../medication-status-codes/medication-status-code-resolution.util';
import { resolveMedicationWitnessColumns } from '../medications/medication-witness.util';
import { VisitTimelineService } from '../employee-app/visit-timeline.service';
import { medicationOutcomeLabel, medicationTimelineTone } from '../employee-app/visit-timeline.util';
import { CarePolicyService } from '../care-policies/care-policy.service';
import { getOperationalTimeZone } from '../common/utils/operational-day.util';
import {
  assertDoseTimeAllowed,
  checkPrnDoseLimits,
  type DoseRuleMedication,
  type PrnDoseCheck,
} from '../medications/medication-dose-rules.util';
import { loadMarTimeZone, marDueColumns, marDueAt, withMarDue } from '../medications/mar-due-time.util';

const eventInclude = {
  medication: {
    include: { medicationType: true, medicationPack: true, route: true, category: true },
  },
  schedule: { include: { round: true, frequency: true } },
  round: true,
  administeredBy: { include: { personalDetail: true } },
  // identity.User relations: display fields only (the full row carries passwordHash / refreshTokenHash).
  enteredBy: { select: USER_DISPLAY_SELECT },
  createdBy: { select: USER_DISPLAY_SELECT },
  managerReviewedBy: { select: USER_DISPLAY_SELECT },
  route: true,
  notGivenReason: true,
} satisfies Prisma.MedicationAdministrationEventInclude;

const REVIEWABLE_STATUSES: MedicationAdministrationStatus[] = [
  MedicationAdministrationStatus.REFUSED,
  MedicationAdministrationStatus.MISSED,
  MedicationAdministrationStatus.NOT_GIVEN,
  MedicationAdministrationStatus.HELD,
];

function auditActionForStatus(status: MedicationAdministrationStatus): AuditAction {
  switch (status) {
    case MedicationAdministrationStatus.GIVEN:
      return AuditAction.MEDICATION_ADMINISTERED;
    case MedicationAdministrationStatus.NOT_GIVEN:
      return AuditAction.MEDICATION_NOT_GIVEN;
    case MedicationAdministrationStatus.REFUSED:
      return AuditAction.MEDICATION_REFUSED;
    case MedicationAdministrationStatus.MISSED:
      return AuditAction.MEDICATION_MISSED;
    case MedicationAdministrationStatus.HELD:
      return AuditAction.MEDICATION_HELD;
    default:
      return AuditAction.MEDICATION_ADMINISTERED;
  }
}

@Injectable()
export class MedicationAdministrationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
    private readonly medNotifications: MedicationNotificationHook,
    @Optional() private readonly visitTimeline?: VisitTimelineService,
    @Optional() private readonly carePolicies?: CarePolicyService,
  ) {}

  /**
   * M-6: the dose rules the carer app follows, for a dose the office records (or corrects) as
   * given: no time later than now, none outside the medicine's start/end dates or after it was
   * stopped, and the PRN minimum gap / 24-hour maximum under PRN_LIMIT_RULE (Settings › Care
   * policies › "PRN minimum gap and daily maximum": Block, or Allow with a reason and mark for
   * review). `excludeEventId`: the record a correction replaces.
   */
  private async givenDoseRules(input: {
    serviceUserId: string;
    medication: DoseRuleMedication;
    at: Date;
    isPrn: boolean;
    overrideReason?: string | null;
    excludeEventId?: string | null;
  }): Promise<PrnDoseCheck> {
    const settings = await this.prisma.organisationGeneralSettings.findFirst({
      select: { timezone: true },
    });
    const timeZone = getOperationalTimeZone(settings?.timezone);
    assertDoseTimeAllowed({
      medication: input.medication,
      at: input.at,
      now: new Date(),
      timeZone,
    });
    if (!input.isPrn) {
      return {
        prnOverLimit: false,
        prnOverLimitDetail: null,
        prnOverrideReason: null,
      };
    }
    const rule = this.carePolicies
      ? await this.carePolicies.value<string>('PRN_LIMIT_RULE', {
          serviceUserId: input.serviceUserId,
        })
      : 'BLOCK';
    return checkPrnDoseLimits(this.prisma, {
      serviceUserId: input.serviceUserId,
      medication: input.medication,
      at: input.at,
      excludeEventId: input.excludeEventId,
      rule,
      overrideReason: input.overrideReason,
      timeZone,
      recordedBy: 'office',
    });
  }

  /**
   * Visit Log row for a record the office made or corrected on a visit (needs the record's visitId).
   * Marked as an office action so the Log shows the Office tag and who. Records made outside a visit
   * (service user medication page without a visit) do not go to any visit Log.
   */
  private async logOfficeMedicationOnVisit(input: {
    userId: string;
    serviceUserId: string;
    visitId: string | null | undefined;
    sourceId: string;
    medicationName: string | null;
    dose: string | null;
    status: string;
    extraDetail?: string | null;
    titleSuffix?: string;
    occurredAt: Date;
  }): Promise<void> {
    if (!this.visitTimeline || !input.visitId) return;
    const visit = await this.prisma.scheduledVisit.findFirst({
      where: { id: input.visitId, deletedAt: null },
      select: { id: true, scheduledJobId: true, scheduledJob: { select: { serviceUserId: true } } },
    });
    if (!visit || visit.scheduledJob?.serviceUserId !== input.serviceUserId) return;
    let statusLabel = medicationOutcomeLabel(null, input.status);
    if (statusLabel === input.status) {
      statusLabel = statusLabel.charAt(0) + statusLabel.slice(1).toLowerCase().replace(/_/g, ' ');
    }
    const name = [input.medicationName, input.dose].filter(Boolean).join(' · ') || 'Medication';
    await this.visitTimeline.upsertEvent({
      scheduledJobId: visit.scheduledJobId,
      scheduledVisitId: visit.id,
      eventType: 'medication',
      sourceType: 'medication',
      sourceId: input.sourceId,
      title: input.titleSuffix ? `${name} — ${input.titleSuffix}` : name,
      detail: [statusLabel, input.extraDetail].filter(Boolean).join(' · '),
      tone: medicationTimelineTone(input.status),
      occurredAt: input.occurredAt,
      actorKind: 'office',
      createdByUserId: input.userId,
    });
  }

  private async logData(userId: string, serviceUserId: string, meta: RequestAuditMeta, detail: string) {
    await this.audit.logDataAccess({
      userId,
      module: AuditModule.MEDICATION,
      recordType: 'MedicationAdministrationEvent',
      recordId: serviceUserId,
      accessType: DataAccessType.VIEW,
      ...meta,
      metadata: { detail },
    });
  }

  async list(
    userId: string,
    serviceUserId: string,
    query: MedicationAdministrationQueryDto,
    meta: RequestAuditMeta,
  ) {
    await assertServiceUserExists(this.prisma, serviceUserId);
    await this.logData(userId, serviceUserId, meta, 'medication_events_list');

    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;

    const where: Prisma.MedicationAdministrationEventWhereInput = {
      serviceUserId,
      deletedAt: null,
      isActive: true,
      // The MAR shows the current record for each dose; corrections replace, never erase.
      ...(query.includeSuperseded ? {} : { supersededAt: null }),
    };

    if (query.medicationIds) {
      const ids = query.medicationIds
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean);
      if (ids.length > 0) where.serviceUserMedicationId = { in: ids };
    } else if (query.medicationId) where.serviceUserMedicationId = query.medicationId;
    if (query.statusCode) {
      where.statusCode = query.statusCode.trim();
    } else if (query.status) {
      where.status = query.status;
    }
    if (query.administeredById) where.administeredById = query.administeredById;
    if (query.roundId) where.roundId = query.roundId;
    if (query.isPrn !== undefined) where.isPrn = query.isPrn;

    if (query.reportType === MedicationEventReportTypeFilter.GIVEN) {
      where.status = MedicationAdministrationStatus.GIVEN;
    } else if (query.reportType === MedicationEventReportTypeFilter.NOT_GIVEN) {
      where.status = { in: [MedicationAdministrationStatus.NOT_GIVEN, MedicationAdministrationStatus.REFUSED] };
    } else if (query.reportType === MedicationEventReportTypeFilter.MISSED) {
      where.status = MedicationAdministrationStatus.MISSED;
    }

    if (query.needsReview) {
      // Missed/refused-type outcomes, PRN doses over their limits, and (MD4 / MD5, MED_TIMING_REVIEW)
      // doses outside their window, before clock-in, or corrected by the carer.
      delete where.status;
      where.OR = [{ status: { in: REVIEWABLE_STATUSES } }, { prnOverLimit: true }, { timingNeedsReview: true }];
      where.managerReviewedAt = null;
    }

    if (query.dateFrom || query.dateTo) {
      where.createdAt = {};
      if (query.dateFrom) where.createdAt.gte = new Date(query.dateFrom);
      if (query.dateTo) where.createdAt.lte = new Date(query.dateTo);
    }

    const orderField = ['createdAt', 'actualDateTime', 'scheduledDateTime'].includes(query.sortBy ?? '')
      ? (query.sortBy as string)
      : 'createdAt';
    const dir = query.sortOrder === 'asc' ? 'asc' : 'desc';

    const [rows, total] = await Promise.all([
      this.prisma.medicationAdministrationEvent.findMany({
        where,
        include: eventInclude,
        orderBy: { [orderField]: dir },
        skip,
        take: limit,
      }),
      this.prisma.medicationAdministrationEvent.count({ where }),
    ]);

    const timeZone = await loadMarTimeZone(this.prisma);
    return {
      data: rows.map((row) => withMarDue(row, timeZone)),
      meta: buildPaginationMeta({ page, limit, total }),
    };
  }

  async findOne(userId: string, serviceUserId: string, eventId: string, meta: RequestAuditMeta) {
    await assertServiceUserExists(this.prisma, serviceUserId);
    await this.logData(userId, serviceUserId, meta, 'medication_event_detail');
    const row = await this.prisma.medicationAdministrationEvent.findFirst({
      where: { id: eventId, serviceUserId, deletedAt: null },
      include: eventInclude,
    });
    if (!row) throw new NotFoundException('Medication administration event not found');
    return withMarDue(row, await loadMarTimeZone(this.prisma));
  }

  async create(
    userId: string,
    serviceUserId: string,
    dto: CreateMedicationAdministrationEventDto,
    meta: RequestAuditMeta,
  ) {
    await assertServiceUserExists(this.prisma, serviceUserId);
    const med = await this.prisma.serviceUserMedication.findFirst({
      where: { id: dto.serviceUserMedicationId, serviceUserId, deletedAt: null },
      include: { route: true, medicationPack: { select: { adminRules: true } } },
    });
    if (!med) throw new BadRequestException('Medication does not belong to this service user');

    if (dto.recordOnBehalfOfCarer && !dto.administeredById) {
      throw new BadRequestException('administeredById is required when recording on behalf of a carer');
    }
    await assertActiveEmployee(this.prisma, dto.administeredById);

    const enteredById = dto.recordOnBehalfOfCarer && dto.administeredById ? userId : undefined;

    const resolved = await this.resolveAdministrationInput(dto);
    if (resolved.statusCode === 'Pending') {
      throw new BadRequestException('Pending is not a recordable status');
    }

    const payload = { ...dto, status: resolved.status, statusCode: resolved.statusCode };
    validateMedicationAdministrationPayload(payload, med.medicationKind);

    if (dto.dueTime && !dto.dueDate) throw new BadRequestException('dueDate is required with dueTime');
    const timeZone = await loadMarTimeZone(this.prisma);
    // M-7: the API turns the due day and time into the real instant, the same way as the carer app.
    const due = dto.dueDate
      ? marDueColumns(dto.dueDate, dto.dueTime, timeZone)
      : { scheduledDateTime: dto.scheduledDateTime ? new Date(dto.scheduledDateTime) : undefined };
    if ((dto.medicationScheduleId || dto.dueTime) && due.scheduledDateTime) {
      const dup = await this.prisma.medicationAdministrationEvent.findFirst({
        where: {
          serviceUserMedicationId: dto.serviceUserMedicationId,
          medicationScheduleId: dto.medicationScheduleId ?? null,
          OR: [
            { scheduledDateTime: due.scheduledDateTime },
            // The same dose saved by the office before M-7, with the clock time as UTC.
            ...(dto.dueDate && dto.dueTime
              ? [
                  {
                    scheduledDateTime: new Date(`${dto.dueDate}T${dto.dueTime}:00.000Z`),
                    dueDate: null,
                    createdById: { not: null },
                    timeGiven: null,
                  },
                ]
              : []),
          ],
          deletedAt: null,
          supersededAt: null,
        },
      });
      if (dup) {
        throw new BadRequestException('An administration event already exists for this schedule and time');
      }
    }

    let scheduleDose: string | null = null;
    if (dto.medicationScheduleId) {
      const sch = await this.prisma.medicationSchedule.findFirst({
        where: { id: dto.medicationScheduleId, serviceUserMedicationId: dto.serviceUserMedicationId, deletedAt: null },
      });
      if (!sch) throw new BadRequestException('Invalid medication schedule for this medication');
      scheduleDose = sch.dose;
    }

    const isPrn = dto.isPrn ?? med.medicationKind === MedicationKind.PRN;
    const witness = resolveMedicationWitnessColumns(Boolean(med.isControlledMedication), dto);
    // M-6: a dose given follows the same rules as in the carer app.
    const overLimit =
      resolved.status === MedicationAdministrationStatus.GIVEN
        ? await this.givenDoseRules({
            serviceUserId,
            medication: med,
            at: dto.actualDateTime ? new Date(dto.actualDateTime) : new Date(),
            isPrn,
            overrideReason: dto.prnOverrideReason,
          })
        : null;

    const created = await this.prisma.medicationAdministrationEvent.create({
      data: {
        serviceUserId,
        serviceUserMedicationId: dto.serviceUserMedicationId,
        medicationScheduleId: dto.medicationScheduleId,
        roundId: dto.roundId,
        administeredById: dto.administeredById,
        ...due,
        actualDateTime: dto.actualDateTime ? new Date(dto.actualDateTime) : undefined,
        status: resolved.status,
        statusCode: resolved.statusCode,
        statusCodeId: resolved.statusCodeId ?? undefined,
        notGivenReasonId: dto.notGivenReasonId,
        reason: dto.reason,
        notes: dto.notes,
        ...witness,
        doseGiven: dto.doseGiven,
        routeId: dto.routeId,
        visitId: dto.visitId,
        isPrn,
        prnReason: dto.prnReason,
        prnOutcome: dto.prnOutcome,
        ...(overLimit ?? {}),
        enteredById,
        medicationNameSnapshot: med.medicationName,
        doseSnapshot: scheduleDose ?? med.dose,
        strengthSnapshot: med.strength,
        routeNameSnapshot: med.route?.name ?? null,
        createdById: userId,
        updatedById: userId,
      },
      include: eventInclude,
    });
    // Stock ledger (JRY-81): a dose the office records as given uses stock.
    if (created.status === MedicationAdministrationStatus.GIVEN) {
      await this.prisma.$transaction((tx) =>
        recordDoseUsed(tx, {
          eventId: created.id,
          medicationId: med.id,
          dose: created.doseGiven ?? scheduleDose ?? med.dose,
          at: created.actualDateTime ?? created.createdAt,
          userId,
        }),
      );
    }

    const action = auditActionForStatus(resolved.status);
    await this.audit.logAudit({
      userId,
      module: AuditModule.MEDICATION,
      action,
      recordType: 'MedicationAdministrationEvent',
      recordId: created.id,
      newValues: auditSnapshot(created),
      metadata: {
        serviceUserId,
        controlledMedication: med.isControlledMedication,
      },
      ...meta,
    });

    await this.medNotifications.notifyAdministrationEvent({
      eventId: created.id,
      serviceUserId,
      medicationName: med.medicationName,
      status: resolved.status,
      controlled: Boolean(med.isControlledMedication),
      occurredAt: created.actualDateTime ?? marDueAt(created, timeZone) ?? created.createdAt,
      actorUserId: userId,
      isPrn: created.isPrn,
      // M-6: an allowed PRN override carries the reason to the office, as from the carer app.
      prnOverLimitDetail: overLimit?.prnOverLimitDetail
        ? [
            overLimit.prnOverLimitDetail,
            overLimit.prnOverrideReason
              ? `Reason given: ${overLimit.prnOverrideReason}`
              : null,
          ]
            .filter(Boolean)
            .join('. ')
        : null,
      timeCritical: medicineIsTimeSensitive({ timeCritical: med.timeCritical, adminRules: med.medicationPack?.adminRules }),
      metadata: { medicationId: med.id },
    });

    await this.logOfficeMedicationOnVisit({
      userId,
      serviceUserId,
      visitId: created.visitId,
      sourceId: created.id,
      medicationName: created.medicationNameSnapshot ?? med.medicationName,
      dose: created.doseSnapshot ?? med.dose,
      status: resolved.status,
      extraDetail: dto.recordOnBehalfOfCarer ? 'Recorded on behalf of the carer' : null,
      occurredAt: new Date(),
    });

    return withMarDue(created, timeZone);
  }

  async update(
    userId: string,
    serviceUserId: string,
    eventId: string,
    dto: UpdateMedicationAdministrationEventDto,
    meta: RequestAuditMeta,
  ) {
    const existing = await this.prisma.medicationAdministrationEvent.findFirst({
      where: { id: eventId, serviceUserId, deletedAt: null },
      include: { medication: true },
    });
    if (!existing) throw new NotFoundException('Medication administration event not found');
    if (existing.supersededAt) {
      throw new ConflictException({
        code: 'MAR_RECORD_SUPERSEDED',
        message: 'This MAR record was already corrected. Correct the current record instead.',
        currentEventId: existing.supersededByEventId,
      });
    }

    if (!dto.correctionNotes?.trim()) {
      throw new BadRequestException('correctionNotes is required when correcting a record');
    }

    const resolved =
      dto.statusCode?.trim() || dto.status
        ? await this.resolveAdministrationInput(
            { status: dto.status, statusCode: dto.statusCode },
            existing,
          )
        : {
            status: existing.status,
            statusCode: existing.statusCode ?? administrationStatusToCode(existing.status),
            statusCodeId: existing.statusCodeId,
          };

    const payload = {
      status: resolved.status,
      actualDateTime: existing.actualDateTime,
      reason: dto.reason ?? existing.reason,
      notGivenReasonId: existing.notGivenReasonId,
      isPrn: existing.isPrn,
      prnReason: existing.prnReason,
      prnOutcome: existing.prnOutcome,
      notes: dto.notes ?? existing.notes,
    };
    validateMedicationAdministrationPayload(payload, existing.medication.medicationKind);

    // M-6: a correction that makes the record "given" follows the same dose rules (the record it
    // replaces doesn't count against the PRN limits).
    const overLimit =
      resolved.status === MedicationAdministrationStatus.GIVEN &&
      existing.status !== MedicationAdministrationStatus.GIVEN
        ? await this.givenDoseRules({
            serviceUserId,
            medication: existing.medication,
            at: existing.actualDateTime ?? new Date(),
            isPrn: existing.isPrn,
            overrideReason: dto.prnOverrideReason,
            excludeEventId: existing.id,
          })
        : null;

    // The MAR is append-only (JRY-78): the correction is a new record that supersedes this one;
    // the original stays on file, read-only (enforced by a DB trigger), for the legal history.
    const {
      id: _id,
      createdAt: _createdAt,
      updatedAt: _updatedAt,
      supersededAt: _supersededAt,
      supersededByEventId: _supersededBy,
      managerReviewedAt: _reviewedAt,
      managerReviewedById: _reviewedBy,
      managerReviewNotes: _reviewNotes,
      medication: _medication,
      ...carried
    } = existing;
    const updated = await this.prisma.$transaction(async (tx) => {
      const replacement = await tx.medicationAdministrationEvent.create({
        data: {
          ...carried,
          status: resolved.status,
          statusCode: resolved.statusCode,
          statusCodeId: resolved.statusCodeId ?? existing.statusCodeId,
          reason: dto.reason ?? existing.reason,
          notes: dto.notes ?? existing.notes,
          doseGiven: dto.doseGiven ?? existing.doseGiven,
          ...(overLimit ?? {}),
          correctionReason: dto.correctionReason?.trim() || 'Correction',
          correctionNotes: dto.correctionNotes,
          createdById: userId,
          updatedById: userId,
        },
        include: eventInclude,
      });
      await supersedeMarEvent(tx, existing.id, replacement.id, new Date(), userId);
      // Stock ledger (JRY-81): put back what the corrected dose used, then count the new one.
      if (existing.status === MedicationAdministrationStatus.GIVEN) {
        await reverseDoseUsed(tx, {
          supersededEventId: existing.id,
          at: new Date(),
          reason: dto.correctionNotes?.trim() || dto.correctionReason?.trim() || 'corrected',
          userId,
        });
      }
      if (replacement.status === MedicationAdministrationStatus.GIVEN) {
        await recordDoseUsed(tx, {
          eventId: replacement.id,
          medicationId: replacement.serviceUserMedicationId,
          dose: replacement.doseGiven ?? replacement.doseSnapshot,
          at: replacement.actualDateTime ?? new Date(),
          userId,
        });
      }
      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.MEDICATION,
        action: AuditAction.MEDICATION_ADMINISTERED,
        recordType: 'MedicationAdministrationEvent',
        recordId: replacement.id,
        oldValues: auditSnapshot(existing),
        newValues: auditSnapshot(replacement),
        metadata: { serviceUserId, correction: true, supersedesEventId: existing.id },
        ...meta,
      });
      return replacement;
    });

    // New Log row (the original record's row stays as history).
    const correctedAt = new Date();
    await this.logOfficeMedicationOnVisit({
      userId,
      serviceUserId,
      visitId: existing.visitId,
      sourceId: `office_correction:${eventId}:${correctedAt.getTime()}`,
      medicationName: existing.medicationNameSnapshot ?? existing.medication.medicationName,
      dose: existing.doseSnapshot ?? existing.medication.dose,
      status: resolved.status,
      extraDetail: dto.correctionNotes?.trim() || null,
      titleSuffix: 'corrected',
      occurredAt: correctedAt,
    });

    return withMarDue(updated, await loadMarTimeZone(this.prisma));
  }

  async review(
    userId: string,
    serviceUserId: string,
    eventId: string,
    notes: string | undefined,
    meta: RequestAuditMeta,
  ) {
    const existing = await this.prisma.medicationAdministrationEvent.findFirst({
      where: { id: eventId, serviceUserId, deletedAt: null },
      include: { medication: true },
    });
    if (!existing) throw new NotFoundException('Medication administration event not found');

    if (!REVIEWABLE_STATUSES.includes(existing.status) && !existing.prnOverLimit && !existing.timingNeedsReview) {
      throw new BadRequestException('This administration status does not require manager review');
    }
    if (existing.managerReviewedAt) {
      throw new BadRequestException('This record has already been reviewed');
    }

    const updated = await this.prisma.medicationAdministrationEvent.update({
      where: { id: eventId },
      data: {
        managerReviewedAt: new Date(),
        managerReviewedById: userId,
        managerReviewNotes: notes?.trim() || null,
        updatedById: userId,
      },
      include: eventInclude,
    });

    await this.audit.logAudit({
      userId,
      module: AuditModule.MEDICATION,
      action: AuditAction.MEDICATION_REVIEW_UPDATED,
      recordType: 'MedicationAdministrationEvent',
      recordId: eventId,
      oldValues: auditSnapshot(existing),
      newValues: auditSnapshot(updated),
      metadata: { serviceUserId, managerReview: true },
      ...meta,
    });

    return withMarDue(updated, await loadMarTimeZone(this.prisma));
  }

  /** MAR status code is source of truth; coarse enum is derived from configured row. */
  private async resolveAdministrationInput(
    dto: { status?: MedicationAdministrationStatus; statusCode?: string },
    existing?: {
      status: MedicationAdministrationStatus;
      statusCode: string | null;
      statusCodeId: string | null;
    },
  ): Promise<StatusCodeResolution> {
    const codeInput = dto.statusCode?.trim();
    if (codeInput) {
      const row = await this.prisma.medicationStatusCode.findFirst({
        where: { code: codeInput, deletedAt: null, isActive: true },
        select: { id: true, code: true, administrationStatus: true },
      });
      return resolveAdministrationFromStatusCode(codeInput, row);
    }
    if (dto.status) {
      const fallbackCode = administrationStatusToCode(dto.status);
      const row = await this.prisma.medicationStatusCode.findFirst({
        where: { code: fallbackCode, deletedAt: null, isActive: true },
        select: { id: true, code: true, administrationStatus: true },
      });
      if (row) {
        return {
          status: row.administrationStatus,
          statusCode: row.code,
          statusCodeId: row.id,
        };
      }
      return resolveAdministrationFromEnumOnly(dto.status, fallbackCode);
    }
    if (existing?.statusCode) {
      const row = existing.statusCodeId
        ? await this.prisma.medicationStatusCode.findFirst({
            where: { id: existing.statusCodeId, deletedAt: null },
            select: { id: true, code: true, administrationStatus: true },
          })
        : await this.prisma.medicationStatusCode.findFirst({
            where: { code: existing.statusCode, deletedAt: null, isActive: true },
            select: { id: true, code: true, administrationStatus: true },
          });
      if (row) {
        return {
          status: row.administrationStatus,
          statusCode: row.code,
          statusCodeId: row.id,
        };
      }
      return resolveAdministrationFromStatusCode(existing.statusCode, null);
    }
    if (existing) {
      return resolveAdministrationFromEnumOnly(
        existing.status,
        administrationStatusToCode(existing.status),
      );
    }
    throw new BadRequestException('Either status or statusCode is required');
  }
}
