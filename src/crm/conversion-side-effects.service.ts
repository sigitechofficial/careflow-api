import { ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { AuditEventType, ConversionSideEffectKind, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { InitialAssessmentsService } from '../initial-assessments/initial-assessments.service';
import { JobHandler } from '../jobs/job-handler.registry';
import { JobRunner, runCronTick } from '../jobs/job-runner.service';
import { jobSuccess, type JobOutcome } from '../jobs/job-run.types';
import { QuotationsService } from './quotations/quotations.service';

export { enqueueConversionSideEffect } from './conversion-side-effects.util';

/** After this many failed attempts the side effect is FAILED: shown with its error, retried on demand. */
export const SIDE_EFFECT_MAX_ATTEMPTS = 5;
/** Minutes before attempt n+1 (index = attempts so far). */
const BACKOFF_MINUTES = [1, 5, 15, 60, 240];
/** A running attempt holds the row this long (a process that stops mid-way is picked up again). */
const LEASE_MINUTES = 10;

export const SIDE_EFFECT_LABEL: Record<ConversionSideEffectKind, string> = {
  INITIAL_ASSESSMENT_DRAFT: 'Draft initial assessment',
  CARE_PACKAGE_DRAFT: 'Draft care package from the accepted quote',
};

export type SideEffectView = {
  id: string;
  kind: ConversionSideEffectKind;
  label: string;
  status: 'PENDING' | 'DONE' | 'FAILED';
  attempts: number;
  lastError: string | null;
  resultId: string | null;
  nextAttemptAt: string | null;
};

/**
 * RP-13: the outbox for what a conversion sets off after its transaction — the draft initial
 * assessment (Start initial assessment) and the draft care package from the accepted quote. The row is
 * written in the conversion's transaction, so it can never be lost; it runs straight after the
 * commit, and if that fails it is retried with back-off by the conversion-side-effects job, then
 * FAILED after 5 attempts. Nothing is swallowed: the state and error are returned with the
 * conversion, shown on the person's onboarding tracker and the Onboarding queue, and can be retried.
 */
@Injectable()
export class ConversionSideEffectsService {
  private readonly log = new Logger(ConversionSideEffectsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
    private readonly quotations: QuotationsService,
    private readonly initialAssessments: InitialAssessmentsService,
    @Optional() private readonly jobRunner?: JobRunner,
  ) {}

  /** Runs the side effects of one conversion now (straight after its commit) and returns their state. */
  async runForConversion(enquiryId: string, serviceUserId: string, actor: RequestUser, meta?: RequestAuditMeta): Promise<SideEffectView[]> {
    const due = await this.prisma.conversionSideEffect.findMany({
      where: { enquiryId, serviceUserId, status: 'PENDING' },
      select: { id: true },
    });
    for (const d of due) await this.attempt(d.id, actor, meta);
    return this.list({ enquiryId, serviceUserId });
  }

  async list(where: { enquiryId?: string; serviceUserId?: string }): Promise<SideEffectView[]> {
    const rows = await this.prisma.conversionSideEffect.findMany({ where, orderBy: { createdAt: 'asc' } });
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      label: SIDE_EFFECT_LABEL[r.kind],
      status: r.status,
      attempts: r.attempts,
      lastError: r.lastError,
      resultId: r.resultId,
      nextAttemptAt: r.status === 'PENDING' ? r.nextAttemptAt.toISOString() : null,
    }));
  }

  /** Retry on demand (a FAILED or waiting side effect), with the person's branch already checked by the route. */
  async retry(actor: RequestUser, enquiryId: string, id: string, meta?: RequestAuditMeta) {
    const row = await this.prisma.conversionSideEffect.findFirst({ where: { id, enquiryId } });
    if (!row) throw new NotFoundException('Conversion step not found on this enquiry');
    if (row.status === 'DONE') throw new ConflictException('This step is already done');
    await this.prisma.conversionSideEffect.updateMany({
      where: { id, status: { in: ['PENDING', 'FAILED'] } },
      data: { status: 'PENDING', nextAttemptAt: new Date() },
    });
    await this.attempt(id, actor, meta);
    const [view] = await this.list({ enquiryId, serviceUserId: row.serviceUserId }).then((all) => all.filter((x) => x.id === id));
    return { message: view?.status === 'DONE' ? `${view.label}: done` : `${view?.label ?? 'Step'}: still not done`, data: view };
  }

  @Cron('*/2 * * * *', { timeZone: 'UTC' })
  async handleDue(): Promise<void> {
    await runCronTick(this.jobRunner, 'conversion-side-effects', () => this.runDue());
  }

  /** Job: every PENDING side effect whose next attempt is due (oldest first, 50 a run). */
  @JobHandler('conversion-side-effects')
  async runDue(): Promise<JobOutcome> {
    const due = await this.prisma.conversionSideEffect.findMany({
      where: { status: 'PENDING', nextAttemptAt: { lte: new Date() } },
      orderBy: { nextAttemptAt: 'asc' },
      take: 50,
      select: { id: true, createdById: true },
    });
    let done = 0;
    for (const d of due) {
      // Retried on behalf of the person who converted (the conversion already checked their branch).
      const actor = { id: d.createdById, roles: [], permissions: [], accountKind: 'user', assignedLocationIds: null } as unknown as RequestUser;
      if ((await this.attempt(d.id, actor)) === 'DONE') done++;
    }
    return jobSuccess({ due: due.length, done });
  }

  /** One attempt: claims the row (lease), runs it, records DONE / PENDING with back-off / FAILED. */
  private async attempt(id: string, actor: RequestUser, meta?: RequestAuditMeta): Promise<'DONE' | 'PENDING' | 'FAILED' | 'SKIPPED'> {
    const now = new Date();
    const claimed = await this.prisma.conversionSideEffect.updateMany({
      where: { id, status: 'PENDING', nextAttemptAt: { lte: now } },
      data: { nextAttemptAt: new Date(now.getTime() + LEASE_MINUTES * 60_000) },
    });
    if (!claimed.count) return 'SKIPPED';
    const row = await this.prisma.conversionSideEffect.findUniqueOrThrow({ where: { id } });
    try {
      const resultId = await this.execute(row, actor, meta);
      await this.prisma.conversionSideEffect.update({
        where: { id },
        data: { status: 'DONE', resultId, completedAt: new Date(), lastError: null, attempts: row.attempts + 1 },
      });
      return 'DONE';
    } catch (e) {
      const error = (e instanceof Error ? e.message : String(e)).slice(0, 2000);
      const attempts = row.attempts + 1;
      const failed = attempts >= SIDE_EFFECT_MAX_ATTEMPTS;
      this.log.warn(`${SIDE_EFFECT_LABEL[row.kind]} for enquiry ${row.enquiryId} failed (attempt ${attempts}): ${error}`);
      await this.prisma.$transaction(async (tx) => {
        await tx.conversionSideEffect.update({
          where: { id },
          data: {
            attempts,
            lastError: error,
            status: failed ? 'FAILED' : 'PENDING',
            nextAttemptAt: new Date(Date.now() + (BACKOFF_MINUTES[Math.min(attempts - 1, BACKOFF_MINUTES.length - 1)] ?? 60) * 60_000),
          },
        });
        if (failed) {
          await tx.enquiryEvent.create({
            data: { enquiryId: row.enquiryId, action: `${SIDE_EFFECT_LABEL[row.kind]} not made`, note: `${error} (after ${attempts} attempts; retry from the enquiry or the person's onboarding)`, userId: null },
          });
          await this.audit.logAudit({
            tx,
            userId: row.createdById,
            module: AuditModule.CRM,
            action: AuditAction.CONVERSION_SIDE_EFFECT_FAILED,
            eventType: AuditEventType.UPDATE,
            recordType: 'ConversionSideEffect',
            recordId: id,
            description: `${SIDE_EFFECT_LABEL[row.kind]} not made after ${attempts} attempts`,
            metadata: { enquiryId: row.enquiryId, serviceUserId: row.serviceUserId, error },
          });
        }
      });
      return failed ? 'FAILED' : 'PENDING';
    }
  }

  private async execute(
    row: { kind: ConversionSideEffectKind; enquiryId: string; serviceUserId: string; quotationVersionId: string | null },
    actor: RequestUser,
    meta?: RequestAuditMeta,
  ): Promise<string | null> {
    if (row.kind === 'INITIAL_ASSESSMENT_DRAFT') {
      // Already has an unfinished one (made by hand meanwhile, or awaiting review): nothing to
      // make. A4: a finished (reviewed) assessment does not count, so a re-referral of someone in
      // care gets a new one: their reassessment.
      const existing = await this.prisma.initialAssessmentSubmission.findFirst({
        where: { serviceUserId: row.serviceUserId, deletedAt: null, status: { in: ['DRAFT', 'IN_PROGRESS', 'SUBMITTED'] } },
        select: { id: true },
      });
      if (existing) return existing.id;
      const created = (await this.initialAssessments.createSubmission(actor, row.serviceUserId, {}, meta)) as { data?: { id?: string } } | undefined;
      return created?.data?.id ?? null;
    }
    if (!row.quotationVersionId) throw new Error('No accepted quote recorded for the care package');
    const r = await this.quotations.carePackageForConversion(actor, row.enquiryId, row.quotationVersionId, meta);
    if (r.error) throw new Error(r.error);
    return r.visitPlanId;
  }
}
