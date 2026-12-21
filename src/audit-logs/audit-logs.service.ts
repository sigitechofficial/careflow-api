import { Injectable, InternalServerErrorException, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import {
  Prisma,
  AuditStatus,
  DataAccessType,
  ExportType,
  SecuritySeverity,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { buildPaginationMeta } from '../common/utils/pagination.util';
import { isSecretFieldName } from '../common/security/secret-fields';
import { getRequestAuditMeta, type RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { AuditLogQueryDto } from './dto/audit-log-query.dto';
import { LoginHistoryQueryDto } from './dto/login-history-query.dto';
import { SecurityEventQueryDto } from './dto/security-event-query.dto';
import { DataAccessLogQueryDto } from './dto/data-access-log-query.dto';
import { ExportLogQueryDto } from './dto/export-log-query.dto';
import {
  buildAuditLogContext,
  collectAuditEnrichmentIds,
  formatServiceUserDisplayName,
  type AuditLogContext,
} from './audit-log-context.util';
import { resolveAuditEventType } from './audit-event-type.util';
import { isInspectorId } from '../temporary-inspectors/inspector-ids';
import { AuditEventType } from '@prisma/client';
import { AuditModule } from './enums/audit-module.enum';
import { AuditAction } from './enums/audit-action.enum';
import { SecurityEventType } from './enums/security-event.enum';
import { assertFinancialResetEnvironment } from '../billing/financial-controls.util';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { surveysHiddenFromAudit } from '../surveys/survey-access';
import { allowedPrivacyLevels, maxViewablePrivacyRank } from '../incidents/incident-access.util';

/** Who is reading the log, and what they may not see. */
export type AuditReadOptions = {
  excludeModules?: string[];
  /** Survey entries are limited to surveys whose results this reader may see (admins see all). */
  reader?: RequestUser;
};

/** The survey an audit entry is about: metadata.surveyId, newValues.surveyId, or a Survey record. */
export function auditRowSurveyId(row: { recordType: string | null; recordId: string | null; metadata: unknown; newValues: unknown }): string | null {
  const pick = (v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v) && typeof (v as Record<string, unknown>).surveyId === 'string'
      ? ((v as Record<string, unknown>).surveyId as string)
      : null;
  return pick(row.metadata) ?? pick(row.newValues) ?? (row.recordType === 'Survey' ? row.recordId : null);
}

/**
 * The filter that leaves out survey entries about `hidden` surveys ('all': every survey entry about
 * a survey). Survey entries about no particular survey (settings, contact preferences) stay.
 */
export function hiddenSurveyAuditWhere(hidden: Set<string> | 'all'): Prisma.AuditLogWhereInput | null {
  if (hidden === 'all') return { NOT: { module: AuditModule.SURVEY } };
  if (!hidden.size) return null;
  const ids = [...hidden];
  return {
    NOT: {
      module: AuditModule.SURVEY,
      OR: [
        { recordType: 'Survey', recordId: { in: ids } },
        ...ids.map((id) => ({ metadata: { path: ['surveyId'], equals: id } })),
        ...ids.map((id) => ({ newValues: { path: ['surveyId'], equals: id } })),
      ],
    },
  };
}

/**
 * I-7: ids whose audit entries say what a confidential incident says: the incident, everything
 * recorded on it and its CQC notifications. Only incidents above this reader's clearance.
 */
export async function incidentRecordsHiddenFromAudit(
  prisma: PrismaService,
  reader: RequestUser,
): Promise<Set<string>> {
  if (maxViewablePrivacyRank(reader) >= 2) return new Set();
  const hidden = await prisma.incident.findMany({
    where: { privacyLevel: { notIn: allowedPrivacyLevels(reader) } },
    select: { id: true },
  });
  if (!hidden.length) return new Set();
  const pick = {
    where: { incidentId: { in: hidden.map((i) => i.id) } },
    select: { id: true },
  };
  const children = await Promise.all([
    prisma.incidentInjury.findMany(pick),
    prisma.incidentWitness.findMany(pick),
    prisma.incidentAttachment.findMany(pick),
    prisma.incidentAction.findMany(pick),
    prisma.incidentRelatedCareRecord.findMany(pick),
    prisma.incidentRelatedIncident.findMany(pick),
    prisma.cqcNotification.findMany(pick),
  ]);
  return new Set([...hidden, ...children.flat()].map((r) => r.id));
}

const INCIDENT_AUDIT_MODULES: string[] = [AuditModule.INCIDENT, AuditModule.CQC_NOTIFICATIONS];

type Db = PrismaService | Prisma.TransactionClient;

const SENSITIVE_FIELD_NAMES = new Set(
  [
    'password',
    'passwordhash',
    'refreshtoken',
    'accesstoken',
    'resettoken',
    'token',
    'pin',
    'secret',
    'otp',
    'mfasecret',
    'authorization',
    'cookie',
    'refreshtokenhash',
    'keysafenumber',
    'keysafe',
  ].map((s) => s.toLowerCase()),
);

export type LogAuditParams = {
  tx?: Prisma.TransactionClient;
  userId?: string | null;
  module: string;
  action: string;
  /** Enterprise event category (stored for filtering). Inferred from action when omitted. */
  eventType?: AuditEventType | null;
  recordType?: string | null;
  recordId?: string | null;
  description?: string | null;
  oldValues?: unknown;
  newValues?: unknown;
  metadata?: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
  status?: AuditStatus;
};

export type LogLoginParams = {
  tx?: Prisma.TransactionClient;
  userId?: string | null;
  email?: string | null;
  event: string;
  status: AuditStatus;
  failureReason?: string | null;
  deviceName?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
};

export type LogSecurityEventParams = {
  tx?: Prisma.TransactionClient;
  userId?: string | null;
  eventType: string;
  severity?: SecuritySeverity;
  description?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  metadata?: unknown;
};

export type LogDataAccessParams = {
  tx?: Prisma.TransactionClient;
  userId?: string | null;
  module: string;
  recordType?: string | null;
  recordId?: string | null;
  accessType: DataAccessType;
  reason?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  metadata?: unknown;
};

export type LogExportParams = {
  tx?: Prisma.TransactionClient;
  userId?: string | null;
  module: string;
  exportType: ExportType;
  filters?: unknown;
  fileName?: string | null;
  recordCount?: number | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  metadata?: unknown;
};

/**
 * switched_off: sign-in for this kind of account is switched off in General settings (SET-2).
 * emergency_lockdown: General settings › Emergency lockdown is on (SET-2).
 * outside_shift_times: General settings › Restrict login to shift times refused a Care app sign-in (SET-2).
 * carer_web_login_off: General settings › Prevent carer web login refused a carer-only website sign-in (SET-2).
 */
export type FailedLoginReason =
  | 'unknown_user'
  | 'bad_password'
  | 'account_locked'
  | 'wrong_code'
  | 'inactive'
  | 'switched_off'
  | 'emergency_lockdown'
  | 'outside_shift_times'
  | 'carer_web_login_off';

const FAILED_LOGIN_HISTORY_REASON: Record<FailedLoginReason, string> = {
  unknown_user: 'Unknown user',
  bad_password: 'Invalid password',
  account_locked: 'Account locked',
  wrong_code: 'Wrong two-step code',
  inactive: 'Inactive account',
  switched_off: 'Sign-in switched off in General settings',
  emergency_lockdown: 'Emergency lockdown is on',
  outside_shift_times: 'Outside shift times',
  carer_web_login_off: 'Carer accounts cannot use the website',
};

export type LogFailedLoginParams = {
  channel:
    | 'staff'
    | 'employee_app'
    | 'service_user_portal'
    | 'temporary_inspector';
  reason: FailedLoginReason;
  /** Login identifier as submitted (email or username). Never pass the password. */
  identifier: string;
  identifierType?: 'email' | 'username';
  /** Staff `User.id` when the account is known (portal accounts are not Users). */
  userId?: string | null;
  recordType: string;
  recordId?: string | null;
  description: string;
  ipAddress?: string | null;
  userAgent?: string | null;
  /** Extra non-secret context kept on the security event / audit row. */
  metadata?: Record<string, unknown>;
  /** Non-sensitive detail also kept on the audit entry, for office staff (e.g. why a Care app sign-in was refused). */
  auditMetadata?: Record<string, unknown>;
};

@Injectable()
export class AuditLogsService {
  private readonly logger = new Logger(AuditLogsService.name);

  constructor(private readonly prisma: PrismaService) {}

  getRequestMeta(req: Request): RequestAuditMeta {
    return getRequestAuditMeta(req);
  }

  shouldMaskField(fieldName: string): boolean {
    return SENSITIVE_FIELD_NAMES.has(fieldName.toLowerCase()) || isSecretFieldName(fieldName);
  }

  maskSensitiveData(data: unknown): Prisma.InputJsonValue {
    if (data === null || data === undefined) {
      return Prisma.JsonNull as unknown as Prisma.InputJsonValue;
    }
    if (typeof data === 'string' || typeof data === 'number' || typeof data === 'boolean') {
      return data;
    }
    if (Array.isArray(data)) {
      return data.map((item) => this.maskSensitiveData(item)) as Prisma.InputJsonValue;
    }
    if (typeof data === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
        if (this.shouldMaskField(k)) {
          out[k] = '[REDACTED]';
        } else if (v !== null && typeof v === 'object') {
          out[k] = this.maskSensitiveData(v) as unknown;
        } else {
          out[k] = v;
        }
      }
      return out as Prisma.InputJsonValue;
    }
    return data as Prisma.InputJsonValue;
  }

  getChangedFields(
    oldData: Record<string, unknown> | null | undefined,
    newData: Record<string, unknown> | null | undefined,
  ): string[] {
    const keys = new Set([...Object.keys(oldData ?? {}), ...Object.keys(newData ?? {})]);
    const changed: string[] = [];
    for (const k of keys) {
      if (this.shouldMaskField(k)) continue;
      const a = JSON.stringify(oldData?.[k]);
      const b = JSON.stringify(newData?.[k]);
      if (a !== b) changed.push(k);
    }
    return changed;
  }

  private readonly auditFailures = new Logger('AuditLog');

  private db(tx?: Prisma.TransactionClient): Db {
    return tx ?? this.prisma;
  }

  /**
   * Views already written in the last minute, by user + action + record + route (NTF-035). A page
   * that loads the same record several times in a second ("Schedule Timeline Viewed" ×8) is one
   * access, not eight: the first is written, repeats within the window are not. Every other event
   * is always written.
   */
  private readonly recentViews = new Map<string, number>();
  static readonly VIEW_WINDOW_MS = 60_000;

  private isRepeatView(params: LogAuditParams, eventType: AuditEventType): boolean {
    if (eventType !== AuditEventType.VIEW || !params.userId || params.tx) return false;
    const meta = params.metadata && typeof params.metadata === 'object' ? (params.metadata as Record<string, unknown>) : {};
    const key = [params.userId, params.action, params.recordType ?? '', params.recordId ?? '', String(meta.route ?? '')].join('|');
    const now = Date.now();
    const last = this.recentViews.get(key);
    if (last && now - last < AuditLogsService.VIEW_WINDOW_MS) return true;
    this.recentViews.set(key, now);
    if (this.recentViews.size > 5000) {
      for (const [k, t] of this.recentViews) if (now - t >= AuditLogsService.VIEW_WINDOW_MS) this.recentViews.delete(k);
    }
    return false;
  }

  /**
   * A temporary inspector is not an office user: rows written "as" them link no user and name the inspector in
   * their metadata (otherwise the user link fails and the read they were doing fails with it).
   */
  private asInspector<T extends { userId?: string | null; metadata?: unknown }>(params: T): T {
    const inspectorId = params.userId;
    if (!inspectorId || !isInspectorId(inspectorId)) return params;
    const metadata =
      params.metadata && typeof params.metadata === 'object' && !Array.isArray(params.metadata)
        ? { ...(params.metadata as Record<string, unknown>), temporaryInspectorId: inspectorId }
        : { temporaryInspectorId: inspectorId, ...(params.metadata !== undefined ? { detail: params.metadata } : {}) };
    return { ...params, userId: null, metadata };
  }

  async logAudit(input: LogAuditParams) {
    const params = this.asInspector(input);
    const client = this.db(params.tx);
    const eventType = resolveAuditEventType(
      params.action,
      params.metadata,
      params.eventType,
    );
    if (this.isRepeatView(params, eventType)) return null;
    return client.auditLog
      .create({
      data: {
        userId: params.userId ?? undefined,
        module: params.module,
        action: params.action,
        eventType,
        recordType: params.recordType ?? undefined,
        recordId: params.recordId ?? undefined,
        description: params.description ?? undefined,
        oldValues:
          params.oldValues !== undefined && params.oldValues !== null
            ? (this.maskSensitiveData(params.oldValues) as Prisma.InputJsonValue)
            : undefined,
        newValues:
          params.newValues !== undefined && params.newValues !== null
            ? (this.maskSensitiveData(params.newValues) as Prisma.InputJsonValue)
            : undefined,
        metadata:
          params.metadata !== undefined && params.metadata !== null
            ? (this.maskSensitiveData(params.metadata) as Prisma.InputJsonValue)
            : undefined,
        ipAddress: params.ipAddress ?? undefined,
        userAgent: params.userAgent ?? undefined,
        status: params.status ?? AuditStatus.SUCCESS,
      },
      })
      .catch((error: unknown) => {
        throw this.auditWriteFailure(error, params);
      });
  }

  /**
   * An audit entry that cannot be written is never skipped: the failure is logged and the caller
   * gets an error it can answer with. Inside a transaction that error rolls the change back with
   * it. The usual cause is a user who no longer exists (a session left over from a deleted
   * account): that is answered as "not signed in", not as a server fault.
   */
  private auditWriteFailure(error: unknown, params: LogAuditParams) {
    const staleUser =
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2003' &&
      String((error.meta as { constraint?: unknown } | undefined)?.constraint ?? error.message).includes('userId');
    this.auditFailures.error(
      `Audit entry not written (${params.module}/${params.action}, record ${params.recordType ?? '-'} ${params.recordId ?? '-'}, ` +
        `user ${params.userId ?? '-'}): ${staleUser ? 'the user no longer exists' : error instanceof Error ? error.message.split('\n').pop() : 'unknown error'}` +
        (params.tx ? '. The change was rolled back.' : ''),
    );
    if (staleUser) return new UnauthorizedException('Your account is no longer active. Sign in again.');
    return new InternalServerErrorException(
      params.tx
        ? 'The change was not saved because its audit entry could not be written. Try again.'
        : 'The action could not be recorded in the audit log.',
    );
  }

  async logLogin(params: LogLoginParams) {
    const client = this.db(params.tx);
    return client.loginHistory.create({
      data: {
        userId: params.userId ?? undefined,
        email: params.email ?? undefined,
        event: params.event,
        ipAddress: params.ipAddress ?? undefined,
        userAgent: params.userAgent ?? undefined,
        deviceName: params.deviceName ?? undefined,
        status: params.status,
        failureReason: params.failureReason ?? undefined,
      },
    });
  }

  async logSecurityEvent(params: LogSecurityEventParams) {
    const client = this.db(params.tx);
    return client.securityEvent.create({
      data: {
        userId: params.userId ?? undefined,
        eventType: params.eventType,
        severity: params.severity ?? SecuritySeverity.MEDIUM,
        description: params.description ?? undefined,
        ipAddress: params.ipAddress ?? undefined,
        userAgent: params.userAgent ?? undefined,
        metadata:
          params.metadata !== undefined && params.metadata !== null
            ? (this.maskSensitiveData(params.metadata) as Prisma.InputJsonValue)
            : undefined,
      },
    });
  }

  /**
   * Records a failed sign-in (login history + security event + LOGIN_FAILED audit row).
   * Best-effort: a failing audit write is logged and swallowed so the caller's
   * 'Invalid credentials' response is unchanged.
   */
  async logFailedLogin(params: LogFailedLoginParams): Promise<void> {
    const identifier = String(params.identifier ?? '').slice(0, 320);
    const identifierKey =
      params.identifierType === 'username'
        ? 'attemptedUsername'
        : 'attemptedEmail';
    const metadata = {
      ...params.metadata,
      [identifierKey]: identifier,
      reason: params.reason,
      channel: params.channel,
    };
    const writes: Array<() => Promise<unknown>> = [
      () =>
        this.logLogin({
          userId: params.userId,
          email: identifier,
          event: 'login_failed',
          status: AuditStatus.FAILED,
          failureReason: FAILED_LOGIN_HISTORY_REASON[params.reason],
          ipAddress: params.ipAddress,
          userAgent: params.userAgent,
        }),
      () =>
        this.logSecurityEvent({
          userId: params.userId,
          eventType: SecurityEventType.FAILED_LOGIN,
          severity: SecuritySeverity.MEDIUM,
          description: params.description,
          ipAddress: params.ipAddress,
          userAgent: params.userAgent,
          metadata,
        }),
      () =>
        this.logAudit({
          userId: params.userId,
          module: AuditModule.AUTH,
          action: AuditAction.LOGIN_FAILED,
          recordType: params.recordType,
          recordId: params.recordId,
          description: params.description,
          metadata: {
            ...params.auditMetadata,
            [identifierKey]: identifier,
            reason: params.reason,
            channel: params.channel,
          },
          ipAddress: params.ipAddress,
          userAgent: params.userAgent,
          status: AuditStatus.FAILED,
        }),
    ];
    for (const write of writes) {
      try {
        await write();
      } catch (err) {
        this.logger.warn(
          `Failed-login audit write failed (${params.channel}/${params.reason}): ${(err as Error)?.message ?? err}`,
        );
      }
    }
  }

  async logDataAccess(input: LogDataAccessParams) {
    const params = this.asInspector(input);
    const client = this.db(params.tx);
    return client.dataAccessLog.create({
      data: {
        userId: params.userId ?? undefined,
        module: params.module,
        recordType: params.recordType ?? undefined,
        recordId: params.recordId ?? undefined,
        accessType: params.accessType,
        reason: params.reason ?? undefined,
        ipAddress: params.ipAddress ?? undefined,
        userAgent: params.userAgent ?? undefined,
        metadata:
          params.metadata !== undefined && params.metadata !== null
            ? (this.maskSensitiveData(params.metadata) as Prisma.InputJsonValue)
            : undefined,
      },
    });
  }

  async logExport(params: LogExportParams) {
    const client = this.db(params.tx);
    return client.exportLog.create({
      data: {
        userId: params.userId ?? undefined,
        module: params.module,
        exportType: params.exportType,
        filters:
          params.filters !== undefined && params.filters !== null
            ? (this.maskSensitiveData(params.filters) as Prisma.InputJsonValue)
            : undefined,
        fileName: params.fileName ?? undefined,
        recordCount: params.recordCount ?? undefined,
        ipAddress: params.ipAddress ?? undefined,
        userAgent: params.userAgent ?? undefined,
        metadata:
          params.metadata !== undefined && params.metadata !== null
            ? (this.maskSensitiveData(params.metadata) as Prisma.InputJsonValue)
            : undefined,
      },
    });
  }

  private async medicationIdsForServiceUser(serviceUserId: string): Promise<string[]> {
    const rows = await this.prisma.serviceUserMedication.findMany({
      where: { serviceUserId },
      select: { id: true },
    });
    return rows.map(r => r.id);
  }

  private serviceUserAuditScope(serviceUserId: string, medicationIds: string[]): Prisma.AuditLogWhereInput {
    const or: Prisma.AuditLogWhereInput[] = [
      { metadata: { path: ['serviceUserId'], equals: serviceUserId } },
      { recordId: serviceUserId },
    ];
    if (medicationIds.length > 0) {
      or.push({
        recordType: 'ServiceUserMedication',
        recordId: { in: medicationIds },
      });
    }
    return { OR: or };
  }

  /**
   * `excludeModules`: modules the caller may not read. Pay and payroll entries are organisation
   * wide (they name runs, amounts and approvers across branches), so a branch-limited user does
   * not see them (SI-10).
   */
  async findAuditLogs(query: AuditLogQueryDto, options?: AuditReadOptions) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;
    const where: Prisma.AuditLogWhereInput = {};
    if (options?.excludeModules?.length) where.NOT = { module: { in: options.excludeModules } };
    const hiddenSurveys = options?.reader ? await surveysHiddenFromAudit(this.prisma, options.reader) : null;
    const surveyScope = hiddenSurveys ? hiddenSurveyAuditWhere(hiddenSurveys) : null;
    if (surveyScope) where.AND = [surveyScope];
    const hiddenIncidents = options?.reader
      ? await incidentRecordsHiddenFromAudit(this.prisma, options.reader)
      : null;
    if (hiddenIncidents?.size) {
      // OR null: NOT alone would also drop entries without a record id (SQL three-valued logic).
      where.AND = [
        ...(where.AND ? (Array.isArray(where.AND) ? where.AND : [where.AND]) : []),
        {
          OR: [
            { module: { notIn: INCIDENT_AUDIT_MODULES } },
            { recordId: null },
            { recordId: { notIn: [...hiddenIncidents] } },
          ],
        },
      ];
    }
    if (query.userId) where.userId = query.userId;
    if (query.module) where.module = query.module;
    if (query.action) where.action = query.action;
    if (query.eventType) where.eventType = query.eventType;
    if (query.recordType) where.recordType = query.recordType;
    if (query.recordId) where.recordId = query.recordId;
    if (query.status) where.status = query.status;
    if (query.ipAddress?.trim()) {
      where.ipAddress = { contains: query.ipAddress.trim(), mode: 'insensitive' };
    }
    const range = this.buildDateRange(query.dateFrom, query.dateTo);
    if (range) where.createdAt = range;
    if (query.serviceUserId) {
      const medicationIds = await this.medicationIdsForServiceUser(query.serviceUserId);
      where.AND = [
        ...(where.AND ? (Array.isArray(where.AND) ? where.AND : [where.AND]) : []),
        this.serviceUserAuditScope(query.serviceUserId, medicationIds),
      ];
    }
    if (query.search?.trim()) {
      const s = query.search.trim();
      const searchOr: Prisma.AuditLogWhereInput[] = [
        { action: { contains: s, mode: 'insensitive' } },
        { module: { contains: s, mode: 'insensitive' } },
        { description: { contains: s, mode: 'insensitive' } },
        { recordType: { contains: s, mode: 'insensitive' } },
        { ipAddress: { contains: s, mode: 'insensitive' } },
      ];
      where.AND = [
        ...(where.AND ? (Array.isArray(where.AND) ? where.AND : [where.AND]) : []),
        { OR: searchOr },
      ];
    }
    const orderBy: Prisma.AuditLogOrderByWithRelationInput = {
      [query.sortBy ?? 'createdAt']: query.sortOrder ?? 'desc',
    };
    const userSelect = { id: true, email: true, firstName: true, lastName: true } as const;
    const [total, data] = await this.prisma.$transaction([
      this.prisma.auditLog.count({ where }),
      this.prisma.auditLog.findMany({
        where,
        skip,
        take: limit,
        orderBy,
        include: { user: { select: userSelect } },
      }),
    ]);
    const enriched = await this.enrichAuditLogRows(data);
    return { data: enriched, meta: buildPaginationMeta({ page, limit, total }) };
  }

  private async enrichAuditLogRows<
    T extends {
      action: string;
      eventType: AuditEventType | null;
      description: string | null;
      metadata: Prisma.JsonValue;
      newValues: Prisma.JsonValue;
      oldValues: Prisma.JsonValue;
      recordType: string | null;
      recordId: string | null;
    },
  >(rows: T[]): Promise<Array<T & { context: AuditLogContext }>> {
    if (rows.length === 0) return [];

    const {
      serviceUserIds: suIdsFromRows,
      medicationIds,
      observationIds,
    } = collectAuditEnrichmentIds(rows);

    const [medications, observations] = await Promise.all([
      medicationIds.length > 0
        ? this.prisma.serviceUserMedication.findMany({
            where: { id: { in: medicationIds } },
            select: { id: true, medicationName: true, serviceUserId: true },
          })
        : Promise.resolve([]),
      observationIds.length > 0
        ? this.prisma.serviceUserObservation.findMany({
            where: { id: { in: observationIds } },
            select: {
              id: true,
              serviceUserId: true,
              numericValue: true,
              unit: true,
              observationType: { select: { name: true } },
            },
          })
        : Promise.resolve([]),
    ]);

    const allServiceUserIds = [
      ...new Set([
        ...suIdsFromRows,
        ...medications.map(m => m.serviceUserId),
        ...observations.map(o => o.serviceUserId),
      ]),
    ];

    const serviceUsers =
      allServiceUserIds.length > 0
        ? await this.prisma.serviceUser.findMany({
            where: { id: { in: allServiceUserIds } },
            select: {
              id: true,
              firstName: true,
              lastName: true,
              preferredName: true,
              serviceUserNumber: true,
            },
          })
        : [];

    const serviceUserNames = new Map(
      serviceUsers.map(u => [u.id, formatServiceUserDisplayName(u)]),
    );
    const medicationById = new Map(
      medications.map(m => [
        m.id,
        { medicationName: m.medicationName, serviceUserId: m.serviceUserId },
      ]),
    );
    const observationById = new Map(
      observations.map(o => {
        const typeName = o.observationType.name;
        const valueLabel =
          o.numericValue != null
            ? o.unit?.trim()
              ? `${Number(o.numericValue)} ${o.unit.trim()}`
              : String(Number(o.numericValue))
            : null;
        return [
          o.id,
          { serviceUserId: o.serviceUserId, observationTypeName: typeName, valueLabel },
        ];
      }),
    );

    return rows.map(row => ({
      ...row,
      context: buildAuditLogContext(row, {
        serviceUserNames,
        medicationById,
        observationById,
      }),
    }));
  }

  async findAuditLogById(id: string, options?: AuditReadOptions) {
    const row = await this.prisma.auditLog.findUnique({ where: { id } });
    if (!row || options?.excludeModules?.includes(row.module)) {
      throw new NotFoundException('Audit log not found');
    }
    if (row.module === AuditModule.SURVEY && options?.reader) {
      const hidden = await surveysHiddenFromAudit(this.prisma, options.reader);
      if (hidden === 'all') throw new NotFoundException('Audit log not found');
      const surveyId = auditRowSurveyId(row);
      if (hidden && surveyId && hidden.has(surveyId)) throw new NotFoundException('Audit log not found');
    }
    if (row.recordId && INCIDENT_AUDIT_MODULES.includes(row.module) && options?.reader) {
      const hidden = await incidentRecordsHiddenFromAudit(this.prisma, options.reader);
      if (hidden.has(row.recordId)) throw new NotFoundException('Audit log not found');
    }
    return { data: row };
  }

  /**
   * Test reset only. The audit log is evidence: it is never cleared in production, and outside
   * production only when the server opts in (ALLOW_FINANCIAL_TEST_RESET=true). The clearing is
   * itself the first entry of the new log.
   */
  async clearAuditLogs(userId: string, meta?: RequestAuditMeta) {
    assertFinancialResetEnvironment();
    const result = await this.prisma.auditLog.deleteMany({});
    await this.logAudit({
      userId,
      module: AuditModule.BILLING,
      action: AuditAction.FINANCIAL_TEST_DATA_RESET,
      recordType: 'AuditLog',
      recordId: 'all',
      newValues: { operation: 'audit log cleared', deletedCount: result.count },
      ipAddress: meta?.ipAddress ?? undefined,
      userAgent: meta?.userAgent ?? undefined,
    });
    return {
      message: 'Audit log cleared',
      data: { deletedCount: result.count },
    };
  }

  async findLoginHistory(query: LoginHistoryQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;
    const where: Prisma.LoginHistoryWhereInput = {};
    if (query.userId) where.userId = query.userId;
    if (query.event) where.event = query.event;
    if (query.status) where.status = query.status;
    const range = this.buildDateRange(query.dateFrom, query.dateTo);
    if (range) where.createdAt = range;
    if (query.search?.trim()) {
      const s = query.search.trim();
      where.OR = [
        { email: { contains: s, mode: 'insensitive' } },
        { event: { contains: s, mode: 'insensitive' } },
        { failureReason: { contains: s, mode: 'insensitive' } },
      ];
    }
    const orderBy: Prisma.LoginHistoryOrderByWithRelationInput = {
      [query.sortBy ?? 'createdAt']: query.sortOrder ?? 'desc',
    };
    const [total, data] = await this.prisma.$transaction([
      this.prisma.loginHistory.count({ where }),
      this.prisma.loginHistory.findMany({ where, skip, take: limit, orderBy }),
    ]);
    return { data, meta: buildPaginationMeta({ page, limit, total }) };
  }

  async findSecurityEvents(query: SecurityEventQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;
    const where: Prisma.SecurityEventWhereInput = {};
    if (query.userId) where.userId = query.userId;
    if (query.eventType) where.eventType = query.eventType;
    if (query.severity) where.severity = query.severity;
    const range = this.buildDateRange(query.dateFrom, query.dateTo);
    if (range) where.createdAt = range;
    if (query.search?.trim()) {
      const s = query.search.trim();
      where.OR = [
        { eventType: { contains: s, mode: 'insensitive' } },
        { description: { contains: s, mode: 'insensitive' } },
      ];
    }
    const orderBy: Prisma.SecurityEventOrderByWithRelationInput = {
      [query.sortBy ?? 'createdAt']: query.sortOrder ?? 'desc',
    };
    const [total, data] = await this.prisma.$transaction([
      this.prisma.securityEvent.count({ where }),
      this.prisma.securityEvent.findMany({ where, skip, take: limit, orderBy }),
    ]);
    return { data, meta: buildPaginationMeta({ page, limit, total }) };
  }

  async findDataAccessLogs(query: DataAccessLogQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;
    const where: Prisma.DataAccessLogWhereInput = {};
    if (query.userId) where.userId = query.userId;
    if (query.module) where.module = query.module;
    if (query.accessType) where.accessType = query.accessType;
    if (query.recordType) where.recordType = query.recordType;
    if (query.recordId) where.recordId = query.recordId;
    const range = this.buildDateRange(query.dateFrom, query.dateTo);
    if (range) where.createdAt = range;
    if (query.search?.trim()) {
      const s = query.search.trim();
      where.OR = [
        { module: { contains: s, mode: 'insensitive' } },
        { recordType: { contains: s, mode: 'insensitive' } },
        { reason: { contains: s, mode: 'insensitive' } },
      ];
    }
    const orderBy: Prisma.DataAccessLogOrderByWithRelationInput = {
      [query.sortBy ?? 'createdAt']: query.sortOrder ?? 'desc',
    };
    const [total, data] = await this.prisma.$transaction([
      this.prisma.dataAccessLog.count({ where }),
      this.prisma.dataAccessLog.findMany({ where, skip, take: limit, orderBy }),
    ]);
    return { data, meta: buildPaginationMeta({ page, limit, total }) };
  }

  async findExportLogs(query: ExportLogQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;
    const where: Prisma.ExportLogWhereInput = {};
    if (query.userId) where.userId = query.userId;
    if (query.module) where.module = query.module;
    if (query.exportType) where.exportType = query.exportType;
    const range = this.buildDateRange(query.dateFrom, query.dateTo);
    if (range) where.createdAt = range;
    if (query.search?.trim()) {
      const s = query.search.trim();
      where.OR = [
        { module: { contains: s, mode: 'insensitive' } },
        { fileName: { contains: s, mode: 'insensitive' } },
      ];
    }
    const orderBy: Prisma.ExportLogOrderByWithRelationInput = {
      [query.sortBy ?? 'createdAt']: query.sortOrder ?? 'desc',
    };
    const [total, data] = await this.prisma.$transaction([
      this.prisma.exportLog.count({ where }),
      this.prisma.exportLog.findMany({ where, skip, take: limit, orderBy }),
    ]);
    return { data, meta: buildPaginationMeta({ page, limit, total }) };
  }

  private buildDateRange(
    dateFrom?: string,
    dateTo?: string,
  ): Prisma.DateTimeFilter | undefined {
    if (!dateFrom && !dateTo) return undefined;

    const filter: Prisma.DateTimeFilter = {};

    if (dateFrom) {
      const start = new Date(dateFrom);
      if (Number.isNaN(start.getTime())) return undefined;
      start.setUTCHours(0, 0, 0, 0);
      filter.gte = start;
    }

    if (dateTo) {
      const end = new Date(dateTo);
      if (Number.isNaN(end.getTime())) return undefined;
      end.setUTCHours(23, 59, 59, 999);
      filter.lte = end;
    }

    return Object.keys(filter).length > 0 ? filter : undefined;
  }
}
