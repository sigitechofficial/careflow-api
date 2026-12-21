import { BadRequestException, Injectable } from '@nestjs/common';
import { MedicationAdministrationStatus, Prisma } from '@prisma/client';
import { DataAccessType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { buildPaginationMeta } from '../common/utils/pagination.util';
import { MedicationReportQueryDto } from './dto/medication-report-query.dto';
import { MedicationEventReportTypeFilter } from '../medication-administration/dto/medication-administration-query.dto';
import { getOperationalTimeZone } from '../common/utils/operational-day.util';
import { classifyGivenDose } from '../medications/given-dose-timing.util';
import { MAR_SETTINGS_SELECT, parseMarSettings } from '../organisation-general-settings/mar-settings.util';
import { loadMarTimeZone, withMarDue } from '../medications/mar-due-time.util';

@Injectable()
export class MedicationReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
  ) {}

  private assertRange(q: MedicationReportQueryDto) {
    const from = new Date(q.dateFrom);
    const to = new Date(q.dateTo);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from > to) {
      throw new BadRequestException('Invalid date range');
    }
    return { from, to };
  }

  private async logReport(userId: string, meta: RequestAuditMeta, name: string, filters: unknown) {
    await this.audit.logDataAccess({
      userId,
      module: AuditModule.MEDICATION,
      recordType: 'MedicationReport',
      accessType: DataAccessType.VIEW,
      ...meta,
      metadata: { report: name, filters },
    });
    await this.audit.logAudit({
      userId,
      module: AuditModule.MEDICATION,
      action: AuditAction.MEDICATION_REPORT_GENERATED,
      recordType: 'MedicationReport',
      metadata: { report: name, filters },
      ...meta,
    });
  }

  private assertServiceUserScope(q: MedicationReportQueryDto) {
    if (!q.allServiceUsers && !q.serviceUserId) {
      throw new BadRequestException('serviceUserId is required unless allServiceUsers is true');
    }
  }

  private applyReportType(where: Prisma.MedicationAdministrationEventWhereInput, q: MedicationReportQueryDto) {
    if (q.reportType === MedicationEventReportTypeFilter.GIVEN) {
      where.status = MedicationAdministrationStatus.GIVEN;
    } else if (q.reportType === MedicationEventReportTypeFilter.NOT_GIVEN) {
      where.status = { in: [MedicationAdministrationStatus.NOT_GIVEN, MedicationAdministrationStatus.REFUSED] };
    } else if (q.reportType === MedicationEventReportTypeFilter.MISSED) {
      where.status = MedicationAdministrationStatus.MISSED;
    }
  }

  private baseEventWhere(q: MedicationReportQueryDto): Prisma.MedicationAdministrationEventWhereInput {
    const { from, to } = this.assertRange(q);
    this.assertServiceUserScope(q);
    const where: Prisma.MedicationAdministrationEventWhereInput = {
      deletedAt: null,
      supersededAt: null,
      isActive: true,
      actualDateTime: { gte: from, lte: to },
    };
    if (!q.allServiceUsers && q.serviceUserId) {
      where.serviceUserId = q.serviceUserId;
    }
    if (q.employeeId) where.administeredById = q.employeeId;
    if (q.medicationId) where.serviceUserMedicationId = q.medicationId;
    if (q.medicationCategoryId) {
      where.medication = { categoryId: q.medicationCategoryId };
    }
    this.applyReportType(where, q);
    return where;
  }

  async administered(userId: string, q: MedicationReportQueryDto, meta: RequestAuditMeta) {
    await this.logReport(userId, meta, 'administered', q);
    const q2 = { ...q, reportType: undefined };
    const where = this.baseEventWhere(q2 as MedicationReportQueryDto);
    where.status = MedicationAdministrationStatus.GIVEN;
    const page = q.page ?? 1;
    const limit = q.limit ?? 50;
    const skip = (page - 1) * limit;
    const [rows, total] = await Promise.all([
      this.prisma.medicationAdministrationEvent.findMany({
        where,
        include: {
          medication: { include: { category: true } },
          schedule: { select: { dueTime: true } },
          administeredBy: { include: { personalDetail: true } },
          serviceUser: { select: { id: true, firstName: true, lastName: true, serviceUserNumber: true } },
        },
        orderBy: { actualDateTime: q.sortOrder === 'asc' ? 'asc' : 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.medicationAdministrationEvent.count({ where }),
    ]);
    const timeZone = await loadMarTimeZone(this.prisma);
    return { data: rows.map((r) => withMarDue(r, timeZone)), meta: buildPaginationMeta({ page, limit, total }) };
  }

  async stockLevels(userId: string, q: MedicationReportQueryDto, meta: RequestAuditMeta) {
    await this.logReport(userId, meta, 'stock_levels', q);
    this.assertServiceUserScope(q);
    const { from, to } = this.assertRange(q);
    const where: Prisma.MedicationStockRecordWhereInput = {
      deletedAt: null,
      isActive: true,
      movementDate: { gte: from, lte: to },
    };
    if (!q.allServiceUsers && q.serviceUserId) {
      where.medication = { serviceUserId: q.serviceUserId };
    }
    if (q.medicationId) where.serviceUserMedicationId = q.medicationId;
    const rows = await this.prisma.medicationStockRecord.findMany({
      where,
      include: { medication: true, recordedBy: { include: { personalDetail: true } } },
      orderBy: { movementDate: 'desc' },
      take: q.limit ?? 200,
    });
    return { data: rows, meta: { total: rows.length } };
  }

  async lateAdministrations(userId: string, q: MedicationReportQueryDto, meta: RequestAuditMeta) {
    await this.logReport(userId, meta, 'late_administrations', q);
    const { from, to } = this.assertRange(q);
    this.assertServiceUserScope(q);

    const where: Prisma.MedicationAdministrationEventWhereInput = {
      deletedAt: null,
      supersededAt: null,
      isActive: true,
      status: MedicationAdministrationStatus.GIVEN,
      isPrn: false,
      actualDateTime: { gte: from, lte: to },
    };
    if (!q.allServiceUsers && q.serviceUserId) where.serviceUserId = q.serviceUserId;
    if (q.employeeId) where.administeredById = q.employeeId;
    if (q.medicationId) where.serviceUserMedicationId = q.medicationId;

    const candidates = await this.prisma.medicationAdministrationEvent.findMany({
      where,
      include: {
        medication: { include: { medicationPack: { select: { adminRules: true } } } },
        schedule: { select: { dueTime: true } },
        administeredBy: { include: { personalDetail: true } },
        serviceUser: { select: { id: true, firstName: true, lastName: true } },
      },
      orderBy: { actualDateTime: 'desc' },
      take: 2_000,
    });

    // M-1: the same rule as the dashboard, so its "Given late" count matches this list.
    const settings = await this.prisma.organisationGeneralSettings.findFirst({
      select: { ...MAR_SETTINGS_SELECT, timezone: true },
    });
    const marSettings = parseMarSettings(settings);
    const timeZone = getOperationalTimeZone(settings?.timezone);
    const lateRows = candidates.flatMap((e) => {
      const { timing, minutesFromDue } = classifyGivenDose(e, marSettings, timeZone);
      return timing === 'LATE' ? [{ ...withMarDue(e, timeZone), delayMinutes: minutesFromDue ?? 0, isLate: true }] : [];
    });

    const page = q.page ?? 1;
    const limit = q.limit ?? 50;
    const skip = (page - 1) * limit;
    const slice = lateRows.slice(skip, skip + limit);

    return {
      data: slice,
      meta: {
        ...buildPaginationMeta({ page, limit, total: lateRows.length }),
        lateThresholdMinutes: marSettings.windowMinutes,
      },
    };
  }

  async auditReport(userId: string, q: MedicationReportQueryDto, meta: RequestAuditMeta) {
    await this.logReport(userId, meta, 'audit', q);
    this.assertServiceUserScope(q);
    const { from, to } = this.assertRange(q);
    const actions: string[] = [
      AuditAction.MEDICATION_CREATED,
      AuditAction.MEDICATION_UPDATED,
      AuditAction.MEDICATION_DELETED,
      AuditAction.MEDICATION_STATUS_CHANGED,
      AuditAction.MEDICATION_ADMINISTERED,
      AuditAction.MEDICATION_NOT_GIVEN,
      AuditAction.MEDICATION_REFUSED,
      AuditAction.MEDICATION_MISSED,
      AuditAction.MEDICATION_HELD,
      AuditAction.MEDICATION_CHART_VIEWED,
      AuditAction.MEDICATION_REPORT_GENERATED,
    ];
    const logs = await this.prisma.auditLog.findMany({
      where: {
        module: AuditModule.MEDICATION,
        createdAt: { gte: from, lte: to },
        action: { in: actions },
      },
      orderBy: { createdAt: 'desc' },
      take: q.limit ?? 200,
    });

    const eventWhere: Prisma.MedicationAdministrationEventWhereInput = {
      deletedAt: null,
      supersededAt: null,
      createdAt: { gte: from, lte: to },
    };
    if (!q.allServiceUsers && q.serviceUserId) eventWhere.serviceUserId = q.serviceUserId;

    const events = await this.prisma.medicationAdministrationEvent.findMany({
      where: eventWhere,
      include: {
        medication: true,
        schedule: { select: { dueTime: true } },
        administeredBy: { include: { personalDetail: true } },
        serviceUser: { select: { id: true, firstName: true, lastName: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: q.limit ?? 200,
    });
    const timeZone = await loadMarTimeZone(this.prisma);

    return {
      data: {
        auditLogs: logs,
        administrationEvents: events.map((e) => withMarDue(e, timeZone)),
      },
      meta: { auditLogCount: logs.length, eventCount: events.length },
    };
  }
}
