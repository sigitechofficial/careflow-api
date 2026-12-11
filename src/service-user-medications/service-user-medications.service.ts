import { describeAllergyMatches, matchMedicationAllergies } from '../medications/medication-allergy-match.util';
import {
  dayKeyInTimeZone,
  formatHmInTimeZone,
  getOperationalTimeZone,
  operationalDayBounds,
} from '../common/utils/operational-day.util';
import { CURRENT_MAR_EVENT } from '../medications/mar-record.util';
import {
  assertDosesCovered,
  doseOnAVisit,
  loadVisitWindowsByDay,
} from '../medication-schedules/medication-visit-coverage.util';
import {
  MEDICATION_CHANGE_AUTHORISERS,
  MEDICATION_STATUS_CHANGE_REASON_LABELS,
  MEDICATION_STATUS_CHANGE_REASONS,
  type MedicationStatusChangeReason,
  validateStatusChange,
} from './medication-status-change.util';
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { reconcileEmarPromptsAfterMedicationChange } from '../visit-tasks/visit-task-emar-prompt.sync';
import {
  MedicationKind,
  MedicationRecordStatus,
  MedicationSchedulePattern,
  MedicationStatusEndReason,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { auditSnapshot } from '../common/utils/audit-snapshot.util';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { buildPaginationMeta } from '../common/utils/pagination.util';
import { DataAccessType } from '@prisma/client';
import { assertServiceUserExists } from '../medications/medication.asserts';
import { CreateServiceUserMedicationDto } from './dto/create-service-user-medication.dto';
import { UpdateServiceUserMedicationDto } from './dto/update-service-user-medication.dto';
import { ServiceUserMedicationQueryDto } from './dto/service-user-medication-query.dto';
import { UpdateMedicationStatusDto } from './dto/update-medication-status.dto';
import { matchRoundIdByDueTime } from '../medication-charts/medication-chart-rounds.util';
import { buildScheduleFrequencyText } from '../medications/medication-schedule-applies.util';
import { resolveFrequencyIdForPattern } from '../medications/medication-frequency-lookup.util';
import { MEDICATION_DOW } from '../medications/medication-schedule-applies.util';
import {
  auditAutoEndedMedications,
  clearStatusEndTracking,
  manualStatusEndPatch,
  startOfUtcDay,
  syncMedicationsPastEndDate,
} from './medication-status-end.util';
import {
  ensurePackMemberForMedication,
  syncPackCompartmentsFromLinkedSchedules,
} from '../medication-packs/medication-pack-membership.util';
import { AuditLogQueryDto } from '../audit-logs/dto/audit-log-query.dto';
import { PaginationQueryDto } from '../common/dto/pagination-query.dto';

const userBriefSelect = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
} as const;

const medInclude = {
  medicationType: true,
  route: true,
  category: true,
  frequency: true,
  statusEndedBy: { select: userBriefSelect },
  medicationPack: { select: { id: true, name: true } },
  schedules: {
    where: { deletedAt: null, isActive: true },
    orderBy: [{ dueTime: 'asc' as const }, { createdAt: 'asc' as const }],
    select: {
      id: true,
      dueTime: true,
      dueVisitName: true,
      roundId: true,
      dose: true,
      frequencyText: true,
      daysOfWeek: true,
    },
  },
} satisfies Prisma.ServiceUserMedicationInclude;

function buildAllergyWarnings(
  medicationName: string,
  allergies: { allergyName: string }[],
): string[] | undefined {
  // JRY-134: by drug class, not by text.
  const hits = matchMedicationAllergies(medicationName, allergies.map((a) => a.allergyName));
  if (!hits.length) return undefined;
  return hits.map((h) => `Conflicts with the ${describeAllergyMatches([h])}`);
}

/**
 * Optional PRN limits. They only apply to a PRN medicine, so a timed medicine clears
 * them. `undefined` leaves a column unchanged; `null` (or blank text) clears it.
 */
function prnLimitColumns(
  kind: MedicationKind,
  dto: Pick<
    UpdateServiceUserMedicationDto,
    'prnMinGapHours' | 'prnMaxDosesIn24Hours' | 'prnMaxDosePerTime'
  >,
) {
  if (kind !== MedicationKind.PRN) {
    return { prnMinGapHours: null, prnMaxDosesIn24Hours: null, prnMaxDosePerTime: null };
  }
  return {
    prnMinGapHours: dto.prnMinGapHours,
    prnMaxDosesIn24Hours: dto.prnMaxDosesIn24Hours,
    prnMaxDosePerTime:
      dto.prnMaxDosePerTime === undefined ? undefined : dto.prnMaxDosePerTime?.trim() || null,
  };
}

const ALLERGY_OVERRIDE_PERMISSION = 'service_users.medications.allergy_override';

@Injectable()
export class ServiceUserMedicationsService {
  private readonly logger = new Logger(ServiceUserMedicationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
  ) {}

  private async logDataView(userId: string, serviceUserId: string, meta: RequestAuditMeta, detail: string) {
    await this.audit.logDataAccess({
      userId,
      module: AuditModule.MEDICATION,
      recordType: 'ServiceUserMedication',
      recordId: serviceUserId,
      accessType: DataAccessType.VIEW,
      ...meta,
      metadata: { serviceUserId, detail },
    });
  }

  private async syncExpiredMedications(serviceUserId: string, meta?: RequestAuditMeta) {
    const autoEnded = await syncMedicationsPastEndDate(this.prisma, serviceUserId);
    if (autoEnded.length) {
      await auditAutoEndedMedications(this.audit, serviceUserId, autoEnded, meta);
      await this.reconcilePrompts(serviceUserId, null);
    }
  }

  /** MP1: keep the round Medication prompt tasks in step with this client's medicines. */
  private reconcilePrompts(serviceUserId: string, userId: string | null) {
    return reconcileEmarPromptsAfterMedicationChange(this.prisma, serviceUserId, userId, this.logger);
  }

  async list(userId: string, serviceUserId: string, query: ServiceUserMedicationQueryDto, meta: RequestAuditMeta) {
    await assertServiceUserExists(this.prisma, serviceUserId);
    if (!query.archivedOnly) {
      await this.syncExpiredMedications(serviceUserId, meta);
    }
    await this.logDataView(
      userId,
      serviceUserId,
      meta,
      query.archivedOnly ? 'medications_archived_list' : 'medications_list',
    );

    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;
    const where: Prisma.ServiceUserMedicationWhereInput = {
      serviceUserId,
      ...(query.archivedOnly
        ? { deletedAt: { not: null } }
        : { deletedAt: null, isActive: true }),
    };

    if (query.medicationKind) where.medicationKind = query.medicationKind;
    if (!query.archivedOnly) {
      if (query.status) {
        where.status = query.status;
      } else if (!query.showPastEndDate) {
        where.status = { in: [MedicationRecordStatus.ACTIVE, MedicationRecordStatus.PAUSED] };
      }
    }
    if (query.categoryId) where.categoryId = query.categoryId;
    if (query.medicationTypeId) where.medicationTypeId = query.medicationTypeId;
    if (query.routeId) where.routeId = query.routeId;
    if (query.isControlledMedication !== undefined) where.isControlledMedication = query.isControlledMedication;

    if (query.search?.trim()) {
      where.medicationName = { contains: query.search.trim(), mode: 'insensitive' };
    }

    const today = startOfUtcDay(new Date());
    if (!query.archivedOnly && !query.showPastEndDate) {
      where.AND = [
        ...(where.AND ? (Array.isArray(where.AND) ? where.AND : [where.AND]) : []),
        {
          OR: [{ endDate: null }, { endDate: { gte: today } }],
        },
      ];
    }

    if (query.startDateFrom || query.startDateTo) {
      where.startDate = {};
      if (query.startDateFrom) where.startDate.gte = new Date(query.startDateFrom);
      if (query.startDateTo) where.startDate.lte = new Date(query.startDateTo);
    }
    if (query.endDateFrom || query.endDateTo) {
      where.endDate = {};
      if (query.endDateFrom) where.endDate.gte = new Date(query.endDateFrom);
      if (query.endDateTo) where.endDate.lte = new Date(query.endDateTo);
    }

    const orderField = ['createdAt', 'updatedAt', 'medicationName', 'startDate', 'endDate'].includes(
      query.sortBy ?? '',
    )
      ? (query.sortBy as string)
      : 'updatedAt';
    const orderDir = query.sortOrder === 'asc' ? 'asc' : 'desc';

    const [rows, total] = await Promise.all([
      this.prisma.serviceUserMedication.findMany({
        where,
        include: medInclude,
        orderBy: { [orderField]: orderDir },
        skip,
        take: limit,
      }),
      this.prisma.serviceUserMedication.count({ where }),
    ]);

    return {
      data: rows,
      meta: {
        ...buildPaginationMeta({ page, limit, total }),
      },
    };
  }

  async getOne(userId: string, serviceUserId: string, medicationId: string, meta: RequestAuditMeta) {
    await assertServiceUserExists(this.prisma, serviceUserId);
    await this.syncExpiredMedications(serviceUserId, meta);
    await this.logDataView(userId, serviceUserId, meta, 'medication_detail');
    const row = await this.prisma.serviceUserMedication.findFirst({
      where: { id: medicationId, serviceUserId, deletedAt: null },
      include: medInclude,
    });
    if (!row) throw new NotFoundException('Medication not found');
    return row;
  }

  private validateDates(start?: string | Date | null, end?: string | Date | null) {
    if (start && end && new Date(end).getTime() < new Date(start).getTime()) {
      throw new BadRequestException('endDate must be on or after startDate');
    }
  }

  private validateSchedules(
    medicationKind: string,
    schedules?: { dueTime: string }[] | null,
  ) {
    if (!schedules?.length) return;
    if (medicationKind === 'PRN') {
      throw new BadRequestException('PRN medications cannot have administration schedules');
    }
    const times = schedules.map((s) => s.dueTime);
    const unique = new Set(times);
    if (unique.size !== times.length) {
      throw new BadRequestException('Duplicate administration times are not allowed');
    }
  }

  private validateSchedulePattern(dto: CreateServiceUserMedicationDto) {
    if (dto.medicationKind === 'PRN') return;
    const pattern =
      dto.schedulePattern ?? MedicationSchedulePattern.DAILY;
    const days = dto.schedules?.flatMap(s => s.daysOfWeek ?? []) ?? [];
    if (pattern === MedicationSchedulePattern.WEEKLY && days.length === 0) {
      throw new BadRequestException('Select at least one weekday for a weekly pattern');
    }
    if (pattern === MedicationSchedulePattern.MONTHLY) {
      const anchor = dto.monthlyAnchorToStartDate ?? true;
      if (anchor && !dto.startDate) {
        throw new BadRequestException(
          'Start date is required when monthly doses use the same day as the start date',
        );
      }
      if (!anchor && (dto.monthlyDayOfMonth == null || dto.monthlyDayOfMonth < 1)) {
        throw new BadRequestException('Select a day of the month for monthly pattern');
      }
    }
    for (const day of days) {
      if (!MEDICATION_DOW.includes(day as (typeof MEDICATION_DOW)[number])) {
        throw new BadRequestException(`Invalid weekday: ${day}`);
      }
    }
  }

  private async resolveFrequencyId(
    dto: CreateServiceUserMedicationDto,
    timesPerDay: number,
  ): Promise<string | undefined> {
    if (dto.frequencyId) return dto.frequencyId;
    if (!dto.schedulePattern) return undefined;
    const frequencies = await this.prisma.medicationFrequency.findMany({
      where: { deletedAt: null, isActive: true },
      select: { id: true, code: true },
    });
    return resolveFrequencyIdForPattern(frequencies, dto.schedulePattern, timesPerDay);
  }

  private buildMedicationFrequencyText(
    dto: CreateServiceUserMedicationDto,
    timesPerDay: number,
  ): string | undefined {
    if (dto.frequencyText?.trim()) return dto.frequencyText.trim();
    if (!dto.schedulePattern) {
      if (dto.frequencyIntervalDays != null && dto.frequencyIntervalDays > 1) {
        return `Every ${dto.frequencyIntervalDays} day(s)`;
      }
      return undefined;
    }
    const days = dto.schedules?.flatMap(s => s.daysOfWeek ?? []) ?? [];
    return buildScheduleFrequencyText({
      schedulePattern: dto.schedulePattern,
      frequencyIntervalDays: dto.frequencyIntervalDays ?? 1,
      daysOfWeek: days,
      monthlyDayOfMonth: dto.monthlyDayOfMonth ?? null,
      monthlyAnchorToStartDate: dto.monthlyAnchorToStartDate ?? true,
      medicationStartDate: dto.startDate ? new Date(dto.startDate) : null,
      timesPerDay,
    });
  }

  private async ensurePackForUser(serviceUserId: string, packId?: string | null) {
    if (!packId) return;
    const pack = await this.prisma.medicationPack.findFirst({
      where: { id: packId, serviceUserId, deletedAt: null },
    });
    if (!pack) throw new BadRequestException('Medication pack does not belong to this service user');
  }

  /**
   * A PRN medicine needs its indication, minimum gap, maximum per dose and maximum per 24 hours
   * (from the prescription) so the carer app can stop an overdose (JRY-81). Settings › Dom Care ›
   * Medication recording › "PRN limits required" (default on).
   */
  private async assertPrnLimitsComplete(
    kind: MedicationKind,
    v: {
      minGapHours: number | null | undefined;
      maxDosesIn24Hours: number | null | undefined;
      maxDosePerTime: string | null | undefined;
      indication: string | null | undefined;
    },
  ) {
    if (kind !== MedicationKind.PRN) return;
    const settings = await this.prisma.organisationGeneralSettings.findFirst({
      select: { marPrnLimitsRequired: true },
    });
    if (settings && settings.marPrnLimitsRequired === false) return;
    const missing: string[] = [];
    if (!v.indication?.trim()) missing.push('reason for medication (when to give it)');
    if (v.minGapHours == null || v.minGapHours <= 0) missing.push('minimum gap between doses');
    if (v.maxDosesIn24Hours == null || v.maxDosesIn24Hours <= 0) missing.push('maximum doses in 24 hours');
    if (!v.maxDosePerTime?.trim()) missing.push('maximum dose at one time');
    if (missing.length) {
      throw new BadRequestException(
        `A PRN medicine needs its limits from the prescription: ${missing.join(', ')}.`,
      );
    }
  }

  /**
   * JRY-134: a medicine in the class of a recorded allergy. Settings › Dom Care › Medication
   * recording › "Medicine conflicts with a recorded allergy": BLOCK (default) refuses unless a user
   * with service_users.medications.allergy_override gives a reason; WARN saves and returns the warning.
   */
  /**
   * JRY-145: a new medicine starts today when no start date is given, and on its start date the
   * doses before the time it was prescribed are not due (unless a first-dose time is given).
   */
  private async resolveFirstDose(dto: { startDate?: string; firstDoseTime?: string; medicationKind?: string }) {
    const tz = getOperationalTimeZone(
      (await this.prisma.organisationGeneralSettings.findFirst({ select: { timezone: true } }))?.timezone,
    );
    const now = new Date();
    const today = dayKeyInTimeZone(now, tz);
    const startKey = dto.startDate ? dto.startDate.slice(0, 10) : today;
    const firstDoseTime =
      dto.medicationKind === MedicationKind.PRN
        ? null
        : (dto.firstDoseTime ?? (startKey === today ? formatHmInTimeZone(now, tz) : null));
    return { startDate: new Date(`${startKey}T00:00:00.000Z`), firstDoseTime };
  }

  /** The edit form sends times only; weekly medicines keep the weekdays already saved. */
  private async dosesForCoverage(
    medicationId: string,
    schedules: Array<{ dueTime: string; daysOfWeek?: string[] }>,
  ): Promise<Array<{ dueTime: string; daysOfWeek: string[] }>> {
    const saved = await this.prisma.medicationSchedule.findMany({
      where: { serviceUserMedicationId: medicationId, deletedAt: null },
      select: { daysOfWeek: true },
    });
    const savedDays = [...new Set(saved.flatMap((s) => s.daysOfWeek))];
    return schedules.map((s) => ({ dueTime: s.dueTime, daysOfWeek: s.daysOfWeek?.length ? s.daysOfWeek : savedDays }));
  }

  private async checkAllergyConflict(
    serviceUserId: string,
    medicationName: string,
    overrideReason: string | undefined,
    permissions: string[] | undefined,
  ): Promise<{ warning: string | null; overrideReason: string | null }> {
    const [general, medicationAllergies, settings] = await Promise.all([
      this.prisma.serviceUserAllergy.findMany({
        where: { serviceUserId, deletedAt: null, isActive: true },
        select: { allergyName: true },
      }),
      this.prisma.medicationAllergy.findMany({
        where: { serviceUserId, deletedAt: null, isActive: true },
        select: { allergyName: true },
      }),
      this.prisma.organisationGeneralSettings.findFirst({ select: { marAllergyConflictMode: true } }),
    ]);
    const names = [...general, ...medicationAllergies].map((a) => a.allergyName);
    const matches = matchMedicationAllergies(medicationName, names);
    if (!matches.length) return { warning: null, overrideReason: null };
    const warning = `${medicationName} conflicts with the ${describeAllergyMatches(matches)}.`;
    if ((settings?.marAllergyConflictMode ?? 'BLOCK') !== 'BLOCK') return { warning, overrideReason: null };
    const reason = overrideReason?.trim() ?? '';
    const canOverride = (permissions ?? []).includes(ALLERGY_OVERRIDE_PERMISSION);
    if (reason.length >= 10 && canOverride) return { warning, overrideReason: reason };
    throw new ConflictException({
      code: 'MEDICATION_ALLERGY_CONFLICT',
      message: canOverride
        ? `${warning} To prescribe it anyway, give an override reason of at least 10 characters.`
        : `${warning} A manager can prescribe it with an override reason.`,
      matches,
      canOverride,
    });
  }

  async create(
    userId: string,
    serviceUserId: string,
    dto: CreateServiceUserMedicationDto,
    meta: RequestAuditMeta,
    permissions?: string[],
  ) {
    await assertServiceUserExists(this.prisma, serviceUserId);
    this.validateDates(dto.startDate, dto.endDate);
    if (dto.expiryDate && dto.startDate) {
      this.validateDates(dto.startDate, dto.expiryDate);
    }
    await this.ensurePackForUser(serviceUserId, dto.medicationPackId);
    this.validateSchedules(dto.medicationKind, dto.schedules);
    this.validateSchedulePattern(dto);
    const allergy = await this.checkAllergyConflict(
      serviceUserId,
      dto.medicationName,
      dto.allergyOverrideReason,
      permissions,
    );
    await this.assertPrnLimitsComplete(dto.medicationKind, {
      minGapHours: dto.prnMinGapHours,
      maxDosesIn24Hours: dto.prnMaxDosesIn24Hours,
      maxDosePerTime: dto.prnMaxDosePerTime,
      indication: dto.reasonForMedication,
    });
    // JRY-144: every dose time must fall in a visit, or the user says how it will be given.
    const coverage = await assertDosesCovered(this.prisma, {
      serviceUserId,
      medicationKind: dto.medicationKind,
      doses: (dto.schedules ?? []).map((s) => ({ dueTime: s.dueTime, daysOfWeek: s.daysOfWeek })),
      resolution: dto.doseCoverageResolution,
      note: dto.doseCoverageNote,
    });

    const allergies = await this.prisma.serviceUserAllergy.findMany({
      where: { serviceUserId, deletedAt: null, isActive: true },
    });
    const warnings = buildAllergyWarnings(dto.medicationName, allergies);
    const timesPerDay = dto.schedules?.length ?? 0;
    const frequencyId = await this.resolveFrequencyId(dto, timesPerDay);
    const scheduleFrequencyText = this.buildMedicationFrequencyText(dto, timesPerDay);
    const intervalDays = Math.max(1, dto.frequencyIntervalDays ?? 1);
    const schedulePattern =
      dto.medicationKind === 'PRN'
        ? null
        : (dto.schedulePattern ?? MedicationSchedulePattern.DAILY);

    const firstDose = await this.resolveFirstDose(dto);
    const created = await this.prisma.$transaction(async (tx) => {
      const med = await tx.serviceUserMedication.create({
        data: {
          serviceUserId,
          medicationPackId: dto.medicationPackId,
          medicationName: dto.medicationName,
          dose: dto.dose,
          strength: dto.strength,
          startDate: firstDose.startDate,
          firstDoseTime: firstDose.firstDoseTime,
          endDate: dto.endDate ? new Date(dto.endDate) : undefined,
          expiryDate: dto.expiryDate ? new Date(dto.expiryDate) : undefined,
          howAssisted: dto.howAssisted,
          medicationTypeId: dto.medicationTypeId,
          routeId: dto.routeId,
          categoryId: dto.categoryId,
          frequencyId,
          frequencyText: scheduleFrequencyText,
          schedulePattern,
          frequencyIntervalDays: intervalDays,
          monthlyDayOfMonth:
            schedulePattern === MedicationSchedulePattern.MONTHLY &&
            !(dto.monthlyAnchorToStartDate ?? true)
              ? dto.monthlyDayOfMonth
              : null,
          monthlyAnchorToStartDate: dto.monthlyAnchorToStartDate ?? true,
          reasonForMedication: dto.reasonForMedication,
          instructions: dto.instructions,
          notes: dto.notes,
          isControlledMedication: dto.isControlledMedication ?? false,
          isDecongestantMedication: dto.isDecongestantMedication ?? false,
          ...prnLimitColumns(dto.medicationKind, dto),
          timeCritical: dto.timeCritical ?? false,
          timeToleranceMinutes: dto.timeToleranceMinutes ?? 30,
          doseCoverageResolution: coverage.resolution,
          doseCoverageNote: coverage.note,
          medicationKind: dto.medicationKind,
          status: dto.status ?? MedicationRecordStatus.ACTIVE,
          createdById: userId,
          updatedById: userId,
        },
      });

      if (dto.schedules?.length) {
        const administrationRounds = await tx.medicationAdministrationRound.findMany({
          where: { deletedAt: null, isActive: true },
          orderBy: [{ sortOrder: 'asc' }],
        });
        for (const slot of dto.schedules) {
          const roundId =
            slot.roundId ??
            matchRoundIdByDueTime(administrationRounds, slot.dueTime) ??
            undefined;
          const schedule = await tx.medicationSchedule.create({
            data: {
              serviceUserMedicationId: med.id,
              roundId,
              dueTime: slot.dueTime,
              dose: slot.dose?.trim() || dto.dose?.trim() || undefined,
              dueVisitName: slot.dueVisitName,
              startDate: dto.startDate ? new Date(dto.startDate) : undefined,
              endDate: dto.endDate ? new Date(dto.endDate) : undefined,
              frequencyId,
              frequencyText: scheduleFrequencyText,
              daysOfWeek: slot.daysOfWeek ?? [],
              instructions: dto.instructions,
              createdById: userId,
              updatedById: userId,
            },
          });
          await this.audit.logAudit({
            tx,
            userId,
            module: AuditModule.MEDICATION,
            action: AuditAction.MEDICATION_SCHEDULE_CREATED,
            recordType: 'MedicationSchedule',
            recordId: schedule.id,
            newValues: auditSnapshot(schedule),
            metadata: { serviceUserId, medicationId: med.id, dueTime: slot.dueTime },
            ...meta,
          });
        }
      }

      if (dto.medicationPackId) {
        await ensurePackMemberForMedication(tx, {
          packId: dto.medicationPackId,
          medicationId: med.id,
          userId,
          medicationKind: dto.medicationKind ?? MedicationKind.REGULAR,
          isControlledMedication: dto.isControlledMedication ?? false,
        });
        await syncPackCompartmentsFromLinkedSchedules(tx, dto.medicationPackId);
      }

      return tx.serviceUserMedication.findUniqueOrThrow({
        where: { id: med.id },
        include: medInclude,
      });
    });

    await this.audit.logAudit({
      userId,
      module: AuditModule.MEDICATION,
      action: AuditAction.MEDICATION_CREATED,
      recordType: 'ServiceUserMedication',
      recordId: created.id,
      newValues: auditSnapshot(created),
      metadata: {
        serviceUserId,
        controlledMedication: created.isControlledMedication,
        allergyWarnings: warnings,
        allergyOverrideReason: allergy.overrideReason,
        scheduleCount: dto.schedules?.length ?? 0,
        doseCoverage: coverage.uncoveredCount
          ? { notOnAVisit: coverage.uncoveredSummary, resolution: coverage.resolution, note: coverage.note }
          : undefined,
      },
      ...meta,
    });

    await this.reconcilePrompts(serviceUserId, userId);
    return {
      data: created,
      meta: { allergyWarnings: warnings, scheduleCount: dto.schedules?.length ?? 0, visitCoverage: coverage },
    };
  }

  async update(
    userId: string,
    serviceUserId: string,
    medicationId: string,
    dto: UpdateServiceUserMedicationDto,
    meta: RequestAuditMeta,
    permissions?: string[],
  ) {
    const existing = await this.prisma.serviceUserMedication.findFirst({
      where: { id: medicationId, serviceUserId, deletedAt: null },
    });
    if (!existing) throw new NotFoundException('Medication not found');
    this.validateDates(dto.startDate ?? existing.startDate, dto.endDate ?? existing.endDate);
    if (dto.medicationPackId) await this.ensurePackForUser(serviceUserId, dto.medicationPackId);
    const nextKind = dto.medicationKind ?? existing.medicationKind;
    const allergy =
      dto.medicationName !== undefined && dto.medicationName.trim() !== existing.medicationName.trim()
        ? await this.checkAllergyConflict(serviceUserId, dto.medicationName, dto.allergyOverrideReason, permissions)
        : { warning: null, overrideReason: null };
    const touchesPrn =
      dto.medicationKind !== undefined ||
      dto.prnMinGapHours !== undefined ||
      dto.prnMaxDosesIn24Hours !== undefined ||
      dto.prnMaxDosePerTime !== undefined;
    if (touchesPrn) {
      await this.assertPrnLimitsComplete(nextKind, {
        minGapHours: dto.prnMinGapHours !== undefined ? dto.prnMinGapHours : existing.prnMinGapHours,
        maxDosesIn24Hours:
          dto.prnMaxDosesIn24Hours !== undefined ? dto.prnMaxDosesIn24Hours : existing.prnMaxDosesIn24Hours,
        maxDosePerTime: dto.prnMaxDosePerTime !== undefined ? dto.prnMaxDosePerTime : existing.prnMaxDosePerTime,
        indication: dto.reasonForMedication !== undefined ? dto.reasonForMedication : existing.reasonForMedication,
      });
    }
    if (nextKind === MedicationKind.PRN && (dto.medicationPackId ?? existing.medicationPackId)) {
      throw new BadRequestException('PRN medications cannot be in a blister pack');
    }
    if (dto.schedules !== undefined) {
      this.validateSchedules(nextKind, dto.schedules);
    }
    // JRY-144: new dose times must fall in a visit, or the user says how they will be given.
    const coverage =
      dto.schedules !== undefined && nextKind !== MedicationKind.PRN
        ? await assertDosesCovered(this.prisma, {
            serviceUserId,
            medicationKind: nextKind,
            doses: await this.dosesForCoverage(medicationId, dto.schedules),
            resolution: dto.doseCoverageResolution,
            note: dto.doseCoverageNote,
          })
        : null;
    const convertingToPrn =
      existing.medicationKind !== MedicationKind.PRN && nextKind === MedicationKind.PRN;

    // Replace administration times when a timed medicine is saved with schedules
    // (covers editing times and reverting PRN → timed). PRN meds keep no times.
    const replacingSchedules =
      dto.schedules !== undefined && nextKind !== MedicationKind.PRN;
    let scheduleFrequencyId: string | undefined;
    let scheduleFrequencyText: string | undefined;
    let scheduleTimesPattern: MedicationSchedulePattern | null | undefined;
    if (replacingSchedules) {
      const timesPerDay = dto.schedules?.length ?? 0;
      const freqDto = {
        ...dto,
        schedulePattern:
          dto.schedulePattern ??
          (existing.schedulePattern as MedicationSchedulePattern | null) ??
          MedicationSchedulePattern.DAILY,
        frequencyIntervalDays:
          dto.frequencyIntervalDays ?? existing.frequencyIntervalDays ?? 1,
        monthlyDayOfMonth: dto.monthlyDayOfMonth ?? existing.monthlyDayOfMonth ?? undefined,
        monthlyAnchorToStartDate:
          dto.monthlyAnchorToStartDate ?? existing.monthlyAnchorToStartDate ?? undefined,
        startDate:
          dto.startDate ??
          (existing.startDate ? existing.startDate.toISOString().slice(0, 10) : undefined),
      } as CreateServiceUserMedicationDto;
      scheduleTimesPattern = freqDto.schedulePattern ?? null;
      scheduleFrequencyId = await this.resolveFrequencyId(freqDto, timesPerDay);
      scheduleFrequencyText = this.buildMedicationFrequencyText(freqDto, timesPerDay);
    }

    // The edit form sends times only, so keep the weekdays already saved for this medicine.
    const existingDaysOfWeek = replacingSchedules
      ? [
          ...new Set(
            (
              await this.prisma.medicationSchedule.findMany({
                where: { serviceUserMedicationId: medicationId, deletedAt: null },
                select: { daysOfWeek: true },
              })
            ).flatMap((s) => s.daysOfWeek),
          ),
        ]
      : [];

    const nextEndDate =
      dto.endDate === undefined
        ? existing.endDate
        : dto.endDate
          ? new Date(dto.endDate)
          : null;
    const nextStartDate =
      dto.startDate === undefined
        ? existing.startDate
        : dto.startDate
          ? new Date(dto.startDate)
          : null;
    const nextStatus = dto.status ?? existing.status;
    const today = startOfUtcDay(new Date());
    const endDateTriggersAutoEnd =
      nextEndDate &&
      nextEndDate < today &&
      (nextStatus === MedicationRecordStatus.ACTIVE || nextStatus === MedicationRecordStatus.PAUSED);

    const statusPatch: Prisma.ServiceUserMedicationUncheckedUpdateInput = endDateTriggersAutoEnd
      ? {
          status: MedicationRecordStatus.ENDED,
          statusEndReason: MedicationStatusEndReason.END_DATE,
          statusEndedAt: nextEndDate,
          statusEndedById: null,
        }
      : nextStatus === MedicationRecordStatus.ACTIVE || nextStatus === MedicationRecordStatus.PAUSED
        ? clearStatusEndTracking()
        : {};

    const updateData: Prisma.ServiceUserMedicationUncheckedUpdateInput = {
      medicationPackId: dto.medicationPackId === undefined ? undefined : dto.medicationPackId,
      medicationName: dto.medicationName,
      dose: dto.dose,
      strength: dto.strength,
      startDate: dto.startDate === undefined ? undefined : dto.startDate ? new Date(dto.startDate) : null,
      endDate: dto.endDate === undefined ? undefined : dto.endDate ? new Date(dto.endDate) : null,
      expiryDate: dto.expiryDate === undefined ? undefined : dto.expiryDate ? new Date(dto.expiryDate) : null,
      medicationTypeId: dto.medicationTypeId,
      routeId: dto.routeId,
      categoryId: dto.categoryId,
      frequencyId: replacingSchedules ? scheduleFrequencyId : dto.frequencyId,
      frequencyText: replacingSchedules ? scheduleFrequencyText : dto.frequencyText,
      schedulePattern: replacingSchedules ? scheduleTimesPattern : dto.schedulePattern,
      frequencyIntervalDays: dto.frequencyIntervalDays,
      monthlyDayOfMonth: dto.monthlyDayOfMonth,
      monthlyAnchorToStartDate: dto.monthlyAnchorToStartDate,
      howAssisted: dto.howAssisted,
      reasonForMedication: dto.reasonForMedication,
      instructions: dto.instructions,
      notes: dto.notes,
      isControlledMedication: dto.isControlledMedication,
      isDecongestantMedication: dto.isDecongestantMedication,
      ...prnLimitColumns(nextKind, dto),
      timeCritical: dto.timeCritical,
      timeToleranceMinutes: dto.timeToleranceMinutes,
      ...(dto.firstDoseTime !== undefined ? { firstDoseTime: dto.firstDoseTime || null } : {}),
      ...(coverage ? { doseCoverageResolution: coverage.resolution, doseCoverageNote: coverage.note } : {}),
      medicationKind: dto.medicationKind,
      ...(convertingToPrn
        ? {
            schedulePattern: null,
            frequencyId: null,
            frequencyText: 'PRN',
            monthlyDayOfMonth: null,
          }
        : {}),
      status: endDateTriggersAutoEnd ? MedicationRecordStatus.ENDED : dto.status,
      updatedById: userId,
      ...statusPatch,
    };

    const updated = await this.prisma.$transaction(async (tx) => {
      if (convertingToPrn) {
        await tx.medicationSchedule.updateMany({
          where: { serviceUserMedicationId: medicationId, deletedAt: null },
          data: { deletedAt: new Date(), isActive: false, updatedById: userId },
        });
      } else if (replacingSchedules) {
        // Retire the current times, then recreate from the submitted slots.
        await tx.medicationSchedule.updateMany({
          where: { serviceUserMedicationId: medicationId, deletedAt: null },
          data: { deletedAt: new Date(), isActive: false, updatedById: userId },
        });
        const administrationRounds = await tx.medicationAdministrationRound.findMany({
          where: { deletedAt: null, isActive: true },
          orderBy: [{ sortOrder: 'asc' }],
        });
        for (const slot of dto.schedules ?? []) {
          const roundId =
            slot.roundId ?? matchRoundIdByDueTime(administrationRounds, slot.dueTime) ?? undefined;
          const schedule = await tx.medicationSchedule.create({
            data: {
              serviceUserMedicationId: medicationId,
              roundId,
              dueTime: slot.dueTime,
              dose: slot.dose?.trim() || dto.dose?.trim() || existing.dose?.trim() || undefined,
              dueVisitName: slot.dueVisitName,
              startDate: nextStartDate ?? undefined,
              endDate: nextEndDate ?? undefined,
              frequencyId: scheduleFrequencyId,
              frequencyText: scheduleFrequencyText,
              daysOfWeek: slot.daysOfWeek ?? existingDaysOfWeek,
              instructions: dto.instructions ?? existing.instructions ?? undefined,
              createdById: userId,
              updatedById: userId,
            },
          });
          await this.audit.logAudit({
            tx,
            userId,
            module: AuditModule.MEDICATION,
            action: AuditAction.MEDICATION_SCHEDULE_CREATED,
            recordType: 'MedicationSchedule',
            recordId: schedule.id,
            newValues: auditSnapshot(schedule),
            metadata: { serviceUserId, medicationId, dueTime: slot.dueTime },
            ...meta,
          });
        }
      }
      return tx.serviceUserMedication.update({
        where: { id: medicationId },
        data: updateData,
        include: medInclude,
      });
    });

    const nextPackId = updated.medicationPackId;
    if (nextPackId) {
      await ensurePackMemberForMedication(this.prisma, {
        packId: nextPackId,
        medicationId: updated.id,
        userId,
        medicationKind: updated.medicationKind,
        isControlledMedication: updated.isControlledMedication,
      });
      await syncPackCompartmentsFromLinkedSchedules(this.prisma, nextPackId);
    }

    const oldS = auditSnapshot(existing);
    const newS = auditSnapshot(updated);
    await this.audit.logAudit({
      userId,
      module: AuditModule.MEDICATION,
      action: AuditAction.MEDICATION_UPDATED,
      recordType: 'ServiceUserMedication',
      recordId: medicationId,
      oldValues: oldS,
      newValues: newS,
      metadata: {
        changedFields: this.audit.getChangedFields(oldS, newS),
        controlledMedication: updated.isControlledMedication,
        serviceUserId,
        allergyOverrideReason: allergy.overrideReason,
        doseCoverage: coverage?.uncoveredCount
          ? { notOnAVisit: coverage.uncoveredSummary, resolution: coverage.resolution, note: coverage.note }
          : undefined,
      },
      ...meta,
    });

    const nameForWarn = dto.medicationName ?? existing.medicationName;
    const allergies = await this.prisma.serviceUserAllergy.findMany({
      where: { serviceUserId, deletedAt: null, isActive: true },
    });
    const warnings = buildAllergyWarnings(nameForWarn, allergies);

    await this.reconcilePrompts(serviceUserId, userId);
    return { data: updated, meta: { allergyWarnings: warnings, ...(coverage ? { visitCoverage: coverage } : {}) } };
  }

  async remove(userId: string, serviceUserId: string, medicationId: string, meta: RequestAuditMeta) {
    const existing = await this.prisma.serviceUserMedication.findFirst({
      where: { id: medicationId, serviceUserId, deletedAt: null },
    });
    if (!existing) throw new NotFoundException('Medication not found');
    const now = new Date();
    const updated = await this.prisma.serviceUserMedication.update({
      where: { id: medicationId },
      data: { deletedAt: now, deletedById: userId, isActive: false, updatedById: userId },
    });
    await this.audit.logAudit({
      userId,
      module: AuditModule.MEDICATION,
      action: AuditAction.MEDICATION_DELETED,
      recordType: 'ServiceUserMedication',
      recordId: medicationId,
      oldValues: auditSnapshot(existing),
      newValues: auditSnapshot(updated),
      ...meta,
    });
    await this.reconcilePrompts(serviceUserId, userId);
    return { data: { id: medicationId, deleted: true } };
  }

  async restore(
    userId: string,
    serviceUserId: string,
    medicationId: string,
    meta: RequestAuditMeta,
  ) {
    const existing = await this.prisma.serviceUserMedication.findFirst({
      where: { id: medicationId, serviceUserId, deletedAt: { not: null } },
    });
    if (!existing) {
      throw new NotFoundException('Archived medication not found');
    }
    const updated = await this.prisma.serviceUserMedication.update({
      where: { id: medicationId },
      data: {
        deletedAt: null,
        deletedById: null,
        isActive: true,
        updatedById: userId,
      },
      include: medInclude,
    });
    await this.audit.logAudit({
      userId,
      module: AuditModule.MEDICATION,
      action: AuditAction.MEDICATION_RESTORED,
      recordType: 'ServiceUserMedication',
      recordId: medicationId,
      description: `Restored ${existing.medicationName} from archive`,
      oldValues: auditSnapshot(existing),
      newValues: auditSnapshot(updated),
      metadata: {
        serviceUserId,
        restored: true,
        medicationName: existing.medicationName,
      },
      ...meta,
    });
    await this.reconcilePrompts(serviceUserId, userId);
    return { data: updated };
  }

  async patchStatus(
    userId: string,
    serviceUserId: string,
    medicationId: string,
    dto: UpdateMedicationStatusDto,
    meta: RequestAuditMeta,
  ) {
    const existing = await this.prisma.serviceUserMedication.findFirst({
      where: { id: medicationId, serviceUserId, deletedAt: null },
    });
    if (!existing) throw new NotFoundException('Medication not found');
    if (existing.status === dto.status) {
      throw new BadRequestException(`This medicine is already ${dto.status.toLowerCase()}`);
    }
    // JRY-145: a clinical action with a reason, who authorised it and when it took effect.
    const settings = await this.prisma.organisationGeneralSettings.findFirst({
      select: { marStatusChangeDetailsRequired: true },
    });
    const change = validateStatusChange(dto.status, dto, settings?.marStatusChangeDetailsRequired ?? true);
    const now = change.effectiveAt;
    const endDatePatch =
      dto.status === MedicationRecordStatus.ENDED && (!existing.endDate || existing.endDate > now)
        ? { endDate: now }
        : {};
    const terminal =
      dto.status === MedicationRecordStatus.ENDED ||
      dto.status === MedicationRecordStatus.CANCELLED;
    const reactivated =
      dto.status === MedicationRecordStatus.ACTIVE ||
      dto.status === MedicationRecordStatus.PAUSED;
    const endTrackingPatch = terminal
      ? manualStatusEndPatch(userId, now)
      : reactivated
        ? clearStatusEndTracking()
        : {};
    const { updated, statusChange } = await this.prisma.$transaction(async (tx) => {
      const med = await tx.serviceUserMedication.update({
        where: { id: medicationId },
        data: {
          status: dto.status,
          updatedById: userId,
          ...endDatePatch,
          ...endTrackingPatch,
        },
        include: medInclude,
      });
      const row = await tx.medicationStatusChange.create({
        data: {
          serviceUserMedicationId: medicationId,
          serviceUserId,
          fromStatus: existing.status,
          toStatus: dto.status,
          ...change,
          recordedByUserId: userId,
        },
      });
      return { updated: med, statusChange: row };
    });
    await this.audit.logAudit({
      userId,
      module: AuditModule.MEDICATION,
      action: AuditAction.MEDICATION_STATUS_CHANGED,
      recordType: 'ServiceUserMedication',
      recordId: medicationId,
      oldValues: {
        status: existing.status,
        statusEndReason: existing.statusEndReason,
      },
      newValues: {
        status: dto.status,
        statusEndReason: updated.statusEndReason,
        reasonCode: change.reasonCode,
        reasonNotes: change.reasonNotes,
        authorisedByRole: change.authorisedByRole,
        authorisedByName: change.authorisedByName,
        sourceReference: change.sourceReference,
        effectiveAt: change.effectiveAt.toISOString(),
      },
      metadata: { serviceUserId, statusChangeId: statusChange.id },
      ...meta,
    });
    await this.reconcilePrompts(serviceUserId, userId);
    return updated;
  }

  /** JRY-145: every pause, stop, cancel and restart of a medicine, newest first. */
  async listStatusChanges(serviceUserId: string, medicationId: string) {
    const med = await this.prisma.serviceUserMedication.findFirst({
      where: { id: medicationId, serviceUserId, deletedAt: null },
      select: { id: true },
    });
    if (!med) throw new NotFoundException('Medication not found');
    const rows = await this.prisma.medicationStatusChange.findMany({
      where: { serviceUserMedicationId: medicationId },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((r) => ({
      ...r,
      reasonLabel: r.reasonCode ? MEDICATION_STATUS_CHANGE_REASON_LABELS[r.reasonCode as MedicationStatusChangeReason] ?? r.reasonCode : null,
    }));
  }

  /**
   * JRY-145: what stopping or pausing a medicine now affects, shown before the user confirms:
   * doses on the next 7 days' visits, the blister pack it is in, and doses already recorded today.
   */
  async statusChangeImpact(serviceUserId: string, medicationId: string) {
    const med = await this.prisma.serviceUserMedication.findFirst({
      where: { id: medicationId, serviceUserId, deletedAt: null },
      select: {
        id: true,
        medicationName: true,
        medicationKind: true,
        status: true,
        medicationPack: { select: { id: true, name: true } },
        schedules: { where: { deletedAt: null, isActive: true }, select: { dueTime: true } },
      },
    });
    if (!med) throw new NotFoundException('Medication not found');
    const tz = getOperationalTimeZone(
      (await this.prisma.organisationGeneralSettings.findFirst({ select: { timezone: true } }))?.timezone,
    );
    const today = dayKeyInTimeZone(new Date(), tz);
    const days = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(`${today}T12:00:00.000Z`);
      d.setUTCDate(d.getUTCDate() + i);
      return d.toISOString().slice(0, 10);
    });
    const windows = await loadVisitWindowsByDay(this.prisma, serviceUserId, days[0], days[days.length - 1]);
    const dueTimes = med.schedules.map((s) => (s.dueTime ? String(s.dueTime).slice(0, 5) : null)).filter((t): t is string => !!t);
    const upcomingVisitDoses = days.flatMap((day) =>
      dueTimes.filter((t) => doseOnAVisit(t, windows.byDay.get(day) ?? [])).map((dueTime) => ({ date: day, dueTime })),
    );
    const { start } = operationalDayBounds(today, tz);
    const recordedToday = await this.prisma.medicationAdministrationEvent.count({
      where: { ...CURRENT_MAR_EVENT, serviceUserMedicationId: med.id, actualDateTime: { gte: start } },
    });
    return {
      medicationId: med.id,
      medicationName: med.medicationName,
      status: med.status,
      upcomingVisitDoses,
      upcomingVisitDoseCount: upcomingVisitDoses.length,
      pack: med.medicationPack ? { id: med.medicationPack.id, name: med.medicationPack.name } : null,
      recordedToday,
      reasons: MEDICATION_STATUS_CHANGE_REASONS.map((code) => ({ code, label: MEDICATION_STATUS_CHANGE_REASON_LABELS[code] })),
      authorisers: MEDICATION_CHANGE_AUTHORISERS,
    };
  }

  async medicationActivityLog(
    userId: string,
    serviceUserId: string,
    query: PaginationQueryDto,
    meta: RequestAuditMeta,
  ) {
    await assertServiceUserExists(this.prisma, serviceUserId);
    await this.syncExpiredMedications(serviceUserId, meta);
    await this.logDataView(userId, serviceUserId, meta, 'medication_activity_log');
    const auditQuery: AuditLogQueryDto = {
      page: query.page,
      limit: query.limit,
      serviceUserId,
      module: AuditModule.MEDICATION,
      sortBy: 'createdAt',
      sortOrder: 'desc',
    };
    return this.audit.findAuditLogs(auditQuery);
  }
}
