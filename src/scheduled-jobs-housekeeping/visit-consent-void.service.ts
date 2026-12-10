import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, ScheduledJobStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { isSuperAdmin } from '../common/auth/system-roles';
import { OrganisationGeneralSettingsService } from '../organisation-general-settings/organisation-general-settings.service';
import {
  VISIT_RESET_OVERRIDE_PERMISSION,
  VISIT_RESET_REASON_MIN_LENGTH,
  visitCorrectionBlocks,
  type VisitResetPolicy,
} from '../organisation-general-settings/visit-reset-settings.util';
import { VisitTimelineService } from '../employee-app/visit-timeline.service';

type Db = Prisma.TransactionClient | PrismaService;

export type ConsentVoidHoldCode = 'CANCELLED' | 'NOTHING_TO_VOID';
const HOLD_LABEL: Record<ConsentVoidHoldCode, string> = {
  CANCELLED: 'The visit is cancelled or called off. Reinstate it first.',
  NOTHING_TO_VOID: 'This visit has no current consent-to-care record.',
};

function hasPermission(user: Pick<RequestUser, 'roleKeys' | 'permissions'>, key: string): boolean {
  return Boolean(isSuperAdmin(user) || user.permissions?.includes(key));
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/**
 * RP-94: a visit's consent-to-care record is evidence and is never deleted. When it was recorded wrongly
 * (on the wrong visit, by mistake) the office voids it with a reason: the record stays, with who voided it,
 * when and why, and can never change again (database trigger), and the lead carer records consent again.
 * This is not the person withdrawing consent; that is recorded by the carer as consent declined.
 *
 * Needs scheduling.visit.consent.void (manager and above) and a reason; the Settings > Dom Care switch and
 * window for visit corrections apply and can be passed only with scheduling.visit.reset.override and an
 * override reason, audited as a distinct action.
 */
@Injectable()
export class VisitConsentVoidService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
    private readonly orgSettings: OrganisationGeneralSettingsService,
    private readonly visitTimeline: VisitTimelineService,
  ) {}

  async assess(db: Db, jobId: string, now: Date, policy: VisitResetPolicy) {
    const job = await db.scheduledJob.findFirst({
      where: { id: jobId, deletedAt: null },
      select: {
        id: true,
        jobName: true,
        status: true,
        serviceUserId: true,
        scheduledStartDateTime: true,
        metadata: true,
        visits: { where: { deletedAt: null }, select: { id: true }, take: 1 },
      },
    });
    if (!job) throw new NotFoundException('Scheduled job not found');
    const consents = await db.visitCareConsent.findMany({
      where: { scheduledJobId: jobId, supersededByResetId: null, voidedAt: null },
      select: { id: true, status: true, reason: true, capturedByEmployeeId: true, deviceRecordedAt: true, createdAt: true },
    });
    const holds: ConsentVoidHoldCode[] = [];
    if (job.status === ScheduledJobStatus.CANCELLED || job.status === ScheduledJobStatus.CALLED_OFF) holds.push('CANCELLED');
    if (!consents.length) holds.push('NOTHING_TO_VOID');
    const blocks = visitCorrectionBlocks(policy, job.scheduledStartDateTime, now, 'Voiding this consent record');
    return { job, consents, holds, blocks };
  }

  async preview(user: RequestUser, jobId: string) {
    const policy = await this.orgSettings.getVisitResetPolicy();
    const now = new Date();
    const a = await this.assess(this.prisma, jobId, now, policy);
    const canOverride = hasPermission(user, VISIT_RESET_OVERRIDE_PERMISSION);
    const requiresOverride = a.blocks.length > 0;
    return {
      data: {
        scheduledJobId: jobId,
        consents: a.consents.map((c) => ({
          id: c.id,
          status: c.status,
          reason: c.reason,
          recordedAt: (c.deviceRecordedAt ?? c.createdAt).toISOString(),
        })),
        holds: a.holds.map((code) => ({ code, label: HOLD_LABEL[code] })),
        blocks: a.blocks,
        requiresOverride,
        canOverride,
        canVoid: a.holds.length === 0 && (!requiresOverride || canOverride),
        reasonMinLength: VISIT_RESET_REASON_MIN_LENGTH,
        setting: policy,
      },
    };
  }

  async void(user: RequestUser, jobId: string, dto: { reason: string; overrideReason?: string }, meta?: RequestAuditMeta) {
    const reason = dto.reason?.trim() ?? '';
    if (reason.length < VISIT_RESET_REASON_MIN_LENGTH) {
      throw new BadRequestException(`Give a reason of at least ${VISIT_RESET_REASON_MIN_LENGTH} characters for voiding this consent record`);
    }
    const overrideReason = dto.overrideReason?.trim() ?? '';
    const policy = await this.orgSettings.getVisitResetPolicy();
    const now = new Date();

    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "scheduling"."ScheduledJob" WHERE "id" = ${jobId}::uuid FOR UPDATE`;
      const a = await this.assess(tx, jobId, now, policy);
      if (a.holds.length) {
        throw new BadRequestException({ code: 'CONSENT_VOID_NOT_ALLOWED', message: a.holds.map((h) => HOLD_LABEL[h]).join(' '), holds: a.holds });
      }
      const override = a.blocks.length > 0;
      if (override) {
        const why = a.blocks.map((b) => b.label).join(' ');
        if (!hasPermission(user, VISIT_RESET_OVERRIDE_PERMISSION)) {
          throw new ForbiddenException({
            code: 'CONSENT_VOID_OVERRIDE_NOT_ALLOWED',
            message: `${why} Only a manager with ${VISIT_RESET_OVERRIDE_PERMISSION} can override.`,
            blocks: a.blocks,
            canOverride: false,
          });
        }
        if (overrideReason.length < VISIT_RESET_REASON_MIN_LENGTH) {
          throw new ForbiddenException({
            code: 'CONSENT_VOID_OVERRIDE_REASON_REQUIRED',
            message: `${why} As a manager you can still void it by giving an override reason of at least ${VISIT_RESET_REASON_MIN_LENGTH} characters.`,
            blocks: a.blocks,
            canOverride: true,
          });
        }
      }

      const ids = a.consents.map((c) => c.id);
      await tx.visitCareConsent.updateMany({
        where: { id: { in: ids }, voidedAt: null },
        data: { voidedAt: now, voidedById: user.id, voidReason: reason, voidOverrideReason: override ? overrideReason : null },
      });

      // The carer app's cached copy goes, so the lead carer is asked again.
      const metadata = asRecord(a.job.metadata);
      const employeeApp = asRecord(metadata.employeeApp);
      if ('careConsent' in employeeApp) {
        delete employeeApp.careConsent;
        await tx.scheduledJob.update({
          where: { id: jobId },
          data: { metadata: { ...metadata, employeeApp } as Prisma.InputJsonValue, updatedById: user.id },
        });
      }

      await this.audit.logAudit({
        tx,
        userId: user.id,
        module: AuditModule.SCHEDULING,
        action: override ? AuditAction.VISIT_CARE_CONSENT_VOIDED_BY_OVERRIDE : AuditAction.VISIT_CARE_CONSENT_VOIDED,
        recordType: 'ScheduledJob',
        recordId: jobId,
        description: `Consent-to-care record voided on "${a.job.jobName}"${override ? ' by override' : ''}; the record is kept`,
        oldValues: { consents: a.consents.map((c) => ({ id: c.id, status: c.status, reason: c.reason })) },
        newValues: { voidedAt: now.toISOString(), voidReason: reason },
        metadata: {
          consentIds: ids,
          reason,
          override,
          overrideReason: override ? overrideReason : null,
          overriddenBlocks: a.blocks.map((b) => b.code),
          setting: policy,
        },
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
      });
      return { a, ids, override };
    });

    await this.visitTimeline.upsertEvent({
      scheduledJobId: jobId,
      scheduledVisitId: result.a.job.visits[0]?.id ?? null,
      // The carer app takes the timeline's types as they are; an office action is logged as a task-type entry
      // (as visit and task resets are), never as a note that would show in the next visit's previous notes.
      eventType: 'task',
      sourceType: 'task',
      sourceId: `office_consent_void:${now.getTime()}`,
      title: `Consent to care — record voided${result.override ? ' by override' : ''}`,
      detail: `Reason: ${reason}${result.override ? ` · Override: ${overrideReason}` : ''}. Consent will be recorded again by the lead carer.`,
      tone: 'warning',
      occurredAt: now,
      actorKind: 'office',
      createdByUserId: user.id,
    });

    return { voidedConsentIds: result.ids, override: result.override };
  }
}
