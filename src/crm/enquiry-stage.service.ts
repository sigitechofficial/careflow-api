import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditEventType, EnquiryLostReason, EnquiryStage, Prisma } from '@prisma/client';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { auditSnapshot } from '../common/utils/audit-snapshot.util';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { decideStageTransition, MILESTONE_STAGE, STAGE_CAUSE_LABEL, type EnquiryStageCause } from './enquiry-stage.policy';
import { openEnquiryWhere } from './person-enquiry.util';

export const ENQUIRY_REOPEN_PERMISSION = 'crm.enquiries.reopen';

export type StageTransitionInput = {
  enquiryId: string;
  to: EnquiryStage;
  cause: EnquiryStageCause;
  /** Who did it; null for automation (written as a system change). */
  actor: Pick<RequestUser, 'id' | 'permissions'> | null;
  /** Shown on the timeline (defaults to the cause). */
  note?: string | null;
  /** Required when moving to LOST. */
  lost?: { code: EnquiryLostReason; detail?: string | null };
  /** Required for REOPEN (≥ 10 characters). */
  reason?: string | null;
  quotationVersionId?: string | null;
  meta?: RequestAuditMeta;
};

export type StageTransitionResult = { changed: boolean; from: EnquiryStage; to: EnquiryStage; skipped?: string };

/**
 * RP-05: the only writer of `Enquiry.stage` (and `stageChangedAt`). Applies the transition table in
 * enquiry-stage.policy.ts, writes the change with a compare-and-set on the stage it read (so two
 * concurrent moves cannot both apply), records a "Moved to X" timeline event naming the cause, and
 * an audit row. Call inside the caller's transaction.
 */
@Injectable()
export class EnquiryStageService {
  constructor(private readonly audit: AuditLogsService) {}

  /** A milestone (contact made, assessment booked, quote sent…): moves forward when it applies, otherwise does nothing. */
  async milestone(
    tx: Prisma.TransactionClient,
    enquiryId: string,
    cause: Exclude<EnquiryStageCause, 'MANUAL' | 'CONVERSION' | 'REOPEN' | 'QUOTE_DECLINED' | 'REFERRAL_DECLINED' | 'LEGACY_RECONCILE'>,
    actor: StageTransitionInput['actor'],
    extra: Pick<StageTransitionInput, 'note' | 'quotationVersionId' | 'meta'> = {},
  ): Promise<StageTransitionResult> {
    return this.transition(tx, { enquiryId, to: MILESTONE_STAGE[cause], cause, actor, ...extra });
  }

  async transition(tx: Prisma.TransactionClient, input: StageTransitionInput): Promise<StageTransitionResult> {
    const current = await tx.enquiry.findFirst({
      where: { id: input.enquiryId, deletedAt: null },
      select: {
        id: true,
        stage: true,
        referenceNumber: true,
        lostReasonCode: true,
        lostReason: true,
        convertedServiceUserId: true,
        mergedInto: { select: { referenceNumber: true } },
      },
    });
    if (!current) throw new NotFoundException('Enquiry not found');
    // A4b: a merged enquiry stays closed; its work carries on in the enquiry it was merged into.
    if (input.cause === 'REOPEN' && current.lostReasonCode === EnquiryLostReason.MERGED) {
      throw new ConflictException({
        code: 'ENQUIRY_MERGED',
        message: `This enquiry was merged into ${current.mergedInto?.referenceNumber ?? 'another enquiry'}. Continue on that one.`,
        stage: current.stage,
      });
    }
    // Only a merge closes an enquiry as merged, so reports can tell merges from genuine losses.
    if (input.lost?.code === EnquiryLostReason.MERGED && input.cause !== 'MERGED') {
      throw new BadRequestException('"Merged" is set by merging two enquiries. Use Merge on the enquiry page.');
    }
    const from = current.stage;
    const decision = decideStageTransition({
      from,
      to: input.to,
      cause: input.cause,
      canReopen: input.actor?.permissions?.includes(ENQUIRY_REOPEN_PERMISSION) ?? false,
    });
    if (decision.kind === 'skip') return { changed: false, from, to: from, skipped: decision.why };
    if (decision.kind === 'refuse') {
      const body = { code: decision.code, message: decision.message, stage: from };
      if (decision.status === 403) throw new ForbiddenException(body);
      if (decision.status === 409) throw new ConflictException(body);
      throw new BadRequestException(body);
    }

    const losing = input.to === EnquiryStage.LOST;
    const detail = input.lost?.detail?.trim() || null;
    if (losing) {
      if (!input.lost?.code) throw new BadRequestException('Choose a reason to mark an enquiry as lost');
      if (input.lost.code === EnquiryLostReason.OTHER && !detail) throw new BadRequestException('Describe the reason when choosing "Other"');
    }
    const reason = input.reason?.trim() || null;
    if (input.cause === 'REOPEN' && (!reason || reason.length < 10)) {
      throw new BadRequestException('Give a reason of at least 10 characters for reopening this enquiry');
    }
    // A4: one open enquiry per person (index Enquiry_convertedServiceUserId_open_key). Reopening a
    // lost enquiry for someone who already has another open one is refused by name.
    if (input.cause === 'REOPEN' && current.convertedServiceUserId) {
      const other = await tx.enquiry.findFirst({
        where: { ...openEnquiryWhere(current.convertedServiceUserId), id: { not: current.id } },
        select: { referenceNumber: true },
      });
      if (other) {
        throw new ConflictException({
          code: 'SERVICE_USER_HAS_ENQUIRY',
          message: `This person already has an open enquiry, ${other.referenceNumber}. Continue on that one, or close it, before reopening this enquiry.`,
          stage: from,
        });
      }
    }

    const now = new Date();
    const claimed = await tx.enquiry.updateMany({
      where: { id: current.id, stage: from, deletedAt: null },
      data: {
        stage: input.to,
        stageChangedAt: now,
        ...(losing ? { lostReasonCode: input.lost!.code, lostReason: detail } : {}),
        ...(input.cause === 'REOPEN' ? { lostReasonCode: null, lostReason: null } : {}),
      },
    });
    if (claimed.count !== 1) {
      throw new ConflictException({ code: 'ENQUIRY_STAGE_CHANGED_MEANWHILE', message: 'Someone else changed this enquiry\'s stage just now. Refresh and try again.' });
    }

    const note = input.note ?? (input.cause === 'REOPEN' ? `Reopened: ${reason}` : STAGE_CAUSE_LABEL[input.cause]);
    await tx.enquiryEvent.create({
      data: {
        enquiryId: current.id,
        action: `Moved to ${input.to}`,
        note,
        userId: input.actor?.id ?? null,
        quotationVersionId: input.quotationVersionId ?? null,
      },
    });
    await this.audit.logAudit({
      tx,
      userId: input.actor?.id ?? null,
      module: AuditModule.CRM,
      action: input.cause === 'REOPEN' ? AuditAction.ENQUIRY_REOPENED : AuditAction.ENQUIRY_STAGE_CHANGED,
      eventType: AuditEventType.UPDATE,
      recordType: 'Enquiry',
      recordId: current.id,
      description: `Enquiry ${current.referenceNumber} ${input.cause === 'REOPEN' ? 'reopened at' : 'moved to'} ${input.to} (${STAGE_CAUSE_LABEL[input.cause]})`,
      oldValues: auditSnapshot({ stage: from, ...(input.cause === 'REOPEN' ? { lostReasonCode: current.lostReasonCode, lostReason: current.lostReason } : {}) }),
      newValues: auditSnapshot({ stage: input.to, ...(losing ? { lostReasonCode: input.lost!.code, lostReason: detail } : {}) }),
      metadata: { cause: input.cause, ...(reason ? { reason } : {}), ...(input.actor ? {} : { system: true }) },
      ipAddress: input.meta?.ipAddress ?? undefined,
      userAgent: input.meta?.userAgent ?? undefined,
    });
    return { changed: true, from, to: input.to };
  }
}
