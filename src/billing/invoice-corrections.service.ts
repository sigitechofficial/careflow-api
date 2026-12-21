import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { ApprovalKind, InvoiceDocumentStatus, InvoiceRunAuditAction, InvoiceRunStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ApprovalsService } from '../approvals/approvals.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { recordInvoiceRunAuditEvent } from './invoice-run-audit.util';
import { transitionInvoiceRun } from './invoice-run-state.util';
import { DIRECT_PAYER_KEY } from './invoice-runs.service';

const ZERO = new Prisma.Decimal(0);
/** £1,234.50: exact, two decimals, thousands grouped. */
const gbp = (v: Prisma.Decimal | string | number) => {
  const [whole, pence] = new Prisma.Decimal(v as Prisma.Decimal.Value).toFixed(2).split('.');
  return `£${whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${pence}`;
};
const SENT_RUN_STATUSES: InvoiceRunStatus[] = [
  InvoiceRunStatus.SENT,
  InvoiceRunStatus.PART_PAID,
  InvoiceRunStatus.PAID,
  InvoiceRunStatus.DISPUTED,
];
const ISSUED_RUN_STATUSES: InvoiceRunStatus[] = [InvoiceRunStatus.APPROVED, InvoiceRunStatus.LOCKED, ...SENT_RUN_STATUSES];

type CreditSnapshot = {
  creditNoteId: string;
  invoiceDocumentId: string;
  invoiceNumber: string | null;
  kind: 'FULL' | 'PARTIAL';
  amount: string;
  reason: string;
  rebillVisits: boolean;
  invoiceTotal: string;
  invoiceCredited: string;
  invoicePaid: string;
};

/**
 * RP-27: correcting an invoice without ever editing it in place. Every correction names one payer's
 * invoice (RP-34): void before it is sent or paid, credit note (full or partial, own number sequence,
 * maker / checker through RP-37), supplementary charge for what was under-billed (billed on the next
 * run), and dispute with reason, owner and resolution. Credits reduce the invoice's balance through the
 * same balance as payments, and a full credit can send the visits to the next run (credit + re-bill),
 * which releases their RP-24 charge lock.
 */
@Injectable()
export class InvoiceCorrectionsService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditLogsService,
  ) {}

  onModuleInit() {
    this.approvals.register({
      kind: ApprovalKind.CREDIT_NOTE,
      currentSnapshot: async (tx, request) => {
        const asked = request.snapshot as CreditSnapshot;
        const note = await tx.creditNote.findUnique({ where: { id: asked.creditNoteId } });
        if (!note || note.status !== 'PENDING_APPROVAL') return null;
        const doc = await tx.invoiceDocument.findUnique({ where: { id: note.invoiceDocumentId } });
        if (!doc || doc.status === InvoiceDocumentStatus.VOID) return null;
        return this.creditSnapshot(note, doc);
      },
      apply: async (tx, request, ctx) => {
        const asked = request.snapshot as CreditSnapshot;
        await this.issueCredit(tx, asked.creditNoteId, ctx.approverId, ctx.at);
      },
      onClosed: async (tx, request, status) => {
        const asked = request.snapshot as CreditSnapshot;
        await tx.creditNote.updateMany({
          where: { id: asked.creditNoteId, status: 'PENDING_APPROVAL' },
          data: { status: status === 'REJECTED' ? 'REJECTED' : 'WITHDRAWN' },
        });
      },
      link: (request) => {
        const s = request.snapshot as { invoiceRunId?: string };
        return s.invoiceRunId ? `/billing/invoice-runs/${s.invoiceRunId}` : null;
      },
    });
  }

  private creditSnapshot(
    note: { id: string; invoiceDocumentId: string; kind: string; amount: Prisma.Decimal; reason: string; rebillVisits: boolean; invoiceRunId?: string },
    doc: { invoiceNumber: string | null; total: Prisma.Decimal; creditedAmount: Prisma.Decimal; paidAmount: Prisma.Decimal; invoiceRunId: string },
  ): CreditSnapshot & { invoiceRunId: string } {
    return {
      creditNoteId: note.id,
      invoiceDocumentId: note.invoiceDocumentId,
      invoiceRunId: doc.invoiceRunId,
      invoiceNumber: doc.invoiceNumber,
      kind: note.kind as 'FULL' | 'PARTIAL',
      amount: new Prisma.Decimal(note.amount).toFixed(2),
      reason: note.reason,
      rebillVisits: note.rebillVisits,
      invoiceTotal: new Prisma.Decimal(doc.total).toFixed(2),
      invoiceCredited: new Prisma.Decimal(doc.creditedAmount).toFixed(2),
      invoicePaid: new Prisma.Decimal(doc.paidAmount).toFixed(2),
    };
  }

  private async loadDocument(db: Prisma.TransactionClient | PrismaService, id: string) {
    const doc = await db.invoiceDocument.findUnique({
      where: { id },
      include: { invoiceRun: { select: { id: true, status: true, periodLabel: true } } },
    });
    if (!doc) throw new NotFoundException('Invoice not found');
    return doc;
  }

  private async lockDocument(tx: Prisma.TransactionClient, id: string) {
    await tx.$queryRaw`SELECT "id" FROM "billing"."InvoiceDocument" WHERE "id" = ${id}::uuid FOR UPDATE`;
  }

  /* ─── reading ──────────────────────────────────────────────────────── */

  /** One payer's invoice with its credit notes, supplementary charges and dispute. */
  async getInvoice(id: string) {
    const doc = await this.loadDocument(this.prisma, id);
    const [credits, supplementary] = await Promise.all([
      this.prisma.creditNote.findMany({ where: { invoiceDocumentId: id }, orderBy: { createdAt: 'asc' } }),
      this.prisma.serviceUserAgreedCharge.findMany({ where: { adjustmentOfInvoiceDocumentId: id }, orderBy: { createdAt: 'asc' } }),
    ]);
    return { data: this.present(doc, credits, supplementary) };
  }

  /** Every payer invoice of a run with its corrections (for the run page). */
  async forRun(invoiceRunId: string) {
    const docs = await this.prisma.invoiceDocument.findMany({
      where: { invoiceRunId },
      include: { invoiceRun: { select: { id: true, status: true, periodLabel: true } } },
      orderBy: { invoiceNumber: 'asc' },
    });
    const ids = docs.map((d) => d.id);
    const [credits, supplementary, people, funders] = await Promise.all([
      this.prisma.creditNote.findMany({ where: { invoiceDocumentId: { in: ids } }, orderBy: { createdAt: 'asc' } }),
      this.prisma.serviceUserAgreedCharge.findMany({ where: { adjustmentOfInvoiceDocumentId: { in: ids } } }),
      this.prisma.serviceUser.findMany({ where: { id: { in: [...new Set(docs.map((d) => d.serviceUserId))] } }, select: { id: true, firstName: true, lastName: true } }),
      this.prisma.funder.findMany({ where: { id: { in: docs.map((d) => d.funderId).filter((v): v is string => Boolean(v)) } }, select: { id: true, name: true } }),
    ]);
    const person = new Map(people.map((p) => [p.id, [p.firstName, p.lastName].filter(Boolean).join(' ')]));
    const funder = new Map(funders.map((f) => [f.id, f.name]));
    return {
      data: docs.map((d) => ({
        ...this.present(
          d,
          credits.filter((c) => c.invoiceDocumentId === d.id),
          supplementary.filter((x) => x.adjustmentOfInvoiceDocumentId === d.id),
        ),
        serviceUserName: person.get(d.serviceUserId) ?? 'Service user',
        payerName: d.funderId ? (funder.get(d.funderId) ?? 'Funder') : 'Client / family',
      })),
    };
  }

  private present(
    d: Awaited<ReturnType<InvoiceCorrectionsService['loadDocument']>>,
    credits: Array<Awaited<ReturnType<PrismaService['creditNote']['findMany']>>[number]>,
    supplementary: Array<{ id: string; amount: Prisma.Decimal | null; description: string; effectiveFrom: Date; status: string }>,
  ) {
    const outstanding = Prisma.Decimal.max(ZERO, new Prisma.Decimal(d.total).minus(d.creditedAmount).minus(d.paidAmount));
    const sent = Boolean(d.lastSentAt) || SENT_RUN_STATUSES.includes(d.invoiceRun.status);
    return {
      invoiceDocumentId: d.id,
      invoiceRunId: d.invoiceRunId,
      invoiceNumber: d.invoiceNumber,
      issuedAsNumber: d.issuedAsNumber,
      serviceUserId: d.serviceUserId,
      funderId: d.funderId,
      payerKey: d.payerKey,
      status: d.status,
      total: d.total.toFixed(2),
      paid: d.paidAmount.toFixed(2),
      credited: d.creditedAmount.toFixed(2),
      outstanding: outstanding.toFixed(2),
      sent,
      canVoid: this.voidRefusal(d) === null,
      voidRefusal: this.voidRefusal(d),
      voided: d.voidedAt ? { at: d.voidedAt.toISOString(), byId: d.voidedById, reason: d.voidReason } : null,
      dispute: d.disputedAt
        ? {
            at: d.disputedAt.toISOString(),
            byId: d.disputedById,
            reason: d.disputeReason,
            ownerId: d.disputeOwnerId,
            resolvedAt: d.disputeResolvedAt?.toISOString() ?? null,
            resolution: d.disputeResolution,
          }
        : null,
      creditNotes: credits.map((c) => ({
        id: c.id,
        creditNumber: c.creditNumber,
        kind: c.kind,
        amount: c.amount.toFixed(2),
        reason: c.reason,
        rebillVisits: c.rebillVisits,
        status: c.status,
        createdAt: c.createdAt.toISOString(),
        issuedAt: c.issuedAt?.toISOString() ?? null,
        approvalRequestId: c.approvalRequestId,
      })),
      supplementaryCharges: supplementary.map((x) => ({
        id: x.id,
        amount: x.amount?.toFixed(2) ?? null,
        description: x.description,
        chargeDate: x.effectiveFrom.toISOString().slice(0, 10),
        status: x.status,
      })),
    };
  }

  /** Why an invoice cannot be voided (null = it can): only before it is sent or paid. */
  private voidRefusal(d: {
    status: InvoiceDocumentStatus;
    lastSentAt: Date | null;
    paidAmount: Prisma.Decimal;
    creditedAmount: Prisma.Decimal;
    invoiceRun: { status: InvoiceRunStatus };
  }): string | null {
    if (d.status === InvoiceDocumentStatus.VOID) return 'This invoice is already void.';
    if (d.lastSentAt || SENT_RUN_STATUSES.includes(d.invoiceRun.status)) {
      return 'This invoice has been sent, so it cannot be voided. Issue a credit note instead.';
    }
    if (new Prisma.Decimal(d.paidAmount).gt(0)) return 'Money has been allocated to this invoice. Reverse the payment, or issue a credit note.';
    if (new Prisma.Decimal(d.creditedAmount).gt(0)) return 'This invoice has a credit note. Issue a further credit note instead.';
    if (d.invoiceRun.status !== InvoiceRunStatus.LOCKED) return 'Lock the invoice run first; an invoice is voided from a locked run before it is sent.';
    return null;
  }

  /* ─── void ─────────────────────────────────────────────────────────── */

  async voidInvoice(actor: RequestUser, id: string, reason: string, meta?: RequestAuditMeta) {
    const why = reason?.trim() ?? '';
    if (why.length < 5) throw new BadRequestException('Say why the invoice is voided (at least 5 characters)');
    await this.prisma.$transaction(async (tx) => {
      await this.lockDocument(tx, id);
      const doc = await this.loadDocument(tx, id);
      const refusal = this.voidRefusal(doc);
      if (refusal) throw new ConflictException(refusal);
      const at = new Date();
      await tx.invoiceDocument.update({
        where: { id },
        data: { status: InvoiceDocumentStatus.VOID, voidedAt: at, voidedById: actor.id, voidReason: why },
      });
      const released = await this.releaseVisits(tx, doc);
      await recordInvoiceRunAuditEvent(tx, {
        invoiceRunId: doc.invoiceRunId,
        action: InvoiceRunAuditAction.INVOICE_VOIDED,
        actorUserId: actor.id,
        detail: `${doc.invoiceNumber} voided: ${why}`,
        metadata: { invoiceDocumentId: id, invoiceNumber: doc.invoiceNumber, reason: why, releasedVisits: released },
      });
      await this.audit.logAudit({
        tx,
        userId: actor.id,
        module: AuditModule.BILLING,
        action: AuditAction.INVOICE_VOIDED,
        recordType: 'InvoiceDocument',
        recordId: id,
        oldValues: { status: doc.status },
        newValues: { status: 'VOID', reason: why, total: doc.total.toFixed(2), releasedVisits: released },
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });
    });
    return this.getInvoice(id);
  }

  /**
   * Sends the visits (and charged cancellations) of a voided or fully credited invoice to the next run:
   * only those whose every line on the run belongs to invoices that are void or fully credited with
   * re-billing (a visit shared with another payer whose invoice stands is kept). Their claim is removed
   * and the RP-24 charge lock released through the guarded release path.
   */
  private async releaseVisits(
    tx: Prisma.TransactionClient,
    doc: { id: string; invoiceRunId: string; serviceUserId: string; funderId: string | null; payerKey: string },
  ): Promise<number> {
    const lines = await tx.invoiceRunLine.findMany({
      where: { invoiceRunId: doc.invoiceRunId, serviceUserId: doc.serviceUserId, exceptionMessage: null },
      select: { visitReconciliationId: true, scheduledJobCancellationId: true, funderId: true },
    });
    const mine = lines.filter((l) => (l.funderId ?? DIRECT_PAYER_KEY) === doc.payerKey);
    const releasedDocs = await tx.invoiceDocument.findMany({
      where: {
        invoiceRunId: doc.invoiceRunId,
        serviceUserId: doc.serviceUserId,
        OR: [{ status: InvoiceDocumentStatus.VOID }, { creditNotes: { some: { status: 'ISSUED', kind: 'FULL', rebillVisits: true } } }],
      },
      select: { payerKey: true },
    });
    const releasedKeys = new Set([...releasedDocs.map((d) => d.payerKey), doc.payerKey]);
    const releasable = (key: 'visitReconciliationId' | 'scheduledJobCancellationId') =>
      [...new Set(mine.map((l) => l[key]).filter((v): v is string => Boolean(v)))].filter((id) =>
        lines.filter((l) => l[key] === id).every((l) => releasedKeys.has(l.funderId ?? DIRECT_PAYER_KEY)),
      );
    const recons = releasable('visitReconciliationId');
    const cancellations = releasable('scheduledJobCancellationId');
    if (!recons.length && !cancellations.length) return 0;
    await tx.invoiceRunClaim.deleteMany({
      where: {
        invoiceRunId: doc.invoiceRunId,
        OR: [{ visitReconciliationId: { in: recons } }, { scheduledJobCancellationId: { in: cancellations } }],
      },
    });
    if (recons.length) {
      await tx.$executeRawUnsafe(`SELECT set_config('careflow.charge_lock_release', $1, true)`, doc.invoiceRunId);
      await tx.visitReconciliation.updateMany({
        where: { id: { in: recons }, chargeLockedByInvoiceRunId: doc.invoiceRunId },
        data: { chargeLockedByInvoiceRunId: null, chargeLockedAt: null },
      });
      await tx.visitReconciliation.updateMany({
        where: { id: { in: recons }, includedInInvoiceRunId: doc.invoiceRunId },
        data: { includedInInvoiceRunId: null },
      });
    }
    if (cancellations.length) {
      await tx.scheduledJobCancellation.updateMany({
        where: { id: { in: cancellations }, includedInInvoiceRunId: doc.invoiceRunId },
        data: { includedInInvoiceRunId: null },
      });
    }
    return recons.length + cancellations.length;
  }

  /* ─── credit notes ─────────────────────────────────────────────────── */

  async requestCreditNote(
    actor: RequestUser,
    id: string,
    dto: { kind: 'FULL' | 'PARTIAL'; amount?: number; reason: string; rebillVisits?: boolean },
    meta?: RequestAuditMeta,
  ) {
    const reason = dto.reason?.trim() ?? '';
    if (reason.length < 5) throw new BadRequestException('Say why the invoice is credited (at least 5 characters)');
    const result = await this.prisma.$transaction(async (tx) => {
      await this.lockDocument(tx, id);
      const doc = await this.loadDocument(tx, id);
      if (doc.status === InvoiceDocumentStatus.VOID) throw new ConflictException('A void invoice cannot be credited');
      if (!ISSUED_RUN_STATUSES.includes(doc.invoiceRun.status)) {
        throw new ConflictException('Only an approved invoice can be credited; recalculate a run that is not approved yet.');
      }
      const pending = await tx.creditNote.findFirst({ where: { invoiceDocumentId: id, status: 'PENDING_APPROVAL' } });
      if (pending) throw new ConflictException('A credit note for this invoice is already waiting for approval.');
      const creditable = new Prisma.Decimal(doc.total).minus(doc.creditedAmount).minus(doc.paidAmount);
      const amount =
        dto.kind === 'FULL'
          ? creditable
          : new Prisma.Decimal((dto.amount ?? 0).toFixed(2));
      if (dto.kind === 'FULL' && new Prisma.Decimal(doc.paidAmount).gt(0)) {
        throw new ConflictException('Money has been allocated to this invoice: reverse the payment first, or credit the unpaid part (partial credit).');
      }
      if (amount.lte(0)) throw new BadRequestException('Nothing is left to credit on this invoice');
      if (amount.gt(creditable)) {
        throw new BadRequestException(`A credit can be at most what is still owed on ${doc.invoiceNumber} (${gbp(creditable)}).`);
      }
      const note = await tx.creditNote.create({
        data: {
          invoiceDocumentId: id,
          invoiceRunId: doc.invoiceRunId,
          serviceUserId: doc.serviceUserId,
          kind: dto.kind,
          amount,
          reason,
          rebillVisits: dto.kind === 'FULL' && dto.rebillVisits === true,
          createdById: actor.id,
        },
      });
      const out = await this.approvals.request(tx, {
        kind: ApprovalKind.CREDIT_NOTE,
        subjectType: 'CreditNote',
        subjectId: note.id,
        title: `Credit note for ${doc.invoiceNumber} · ${gbp(amount)}${note.rebillVisits ? ' · re-bill the visits' : ''}`,
        amount,
        snapshot: this.creditSnapshot(note, doc),
        locationId: null,
        actor,
        preparedByIds: [actor.id],
        reason,
        actorApproves: false,
        meta,
      });
      await tx.creditNote.update({ where: { id: note.id }, data: { approvalRequestId: out.request.id } }).catch(() => undefined);
      return out;
    });
    if (result.outcome === 'APPLIED') await this.approvals.runAfterCommit(result.request);
    return {
      ...(await this.getInvoice(id)),
      message:
        result.outcome === 'APPLIED'
          ? 'Credit note issued'
          : 'Credit note waiting for approval: someone other than you must approve it before it is issued',
      approval: { outcome: result.outcome, requestId: result.request.id },
    };
  }

  /** The approved credit (inside the decision's transaction): numbered, issued, balance reduced, audited. */
  private async issueCredit(tx: Prisma.TransactionClient, creditNoteId: string, approverId: string | null, at: Date) {
    const note = await tx.creditNote.findUniqueOrThrow({ where: { id: creditNoteId } });
    if (note.status !== 'PENDING_APPROVAL') throw new ConflictException('This credit note was already decided');
    await this.lockDocument(tx, note.invoiceDocumentId);
    const [{ lastValue }] = await tx.$queryRaw<Array<{ lastValue: number }>>`
      UPDATE "billing"."CreditNoteNumberSequence" SET "lastValue" = "lastValue" + 1, "updatedAt" = NOW()
      WHERE "id" = 1 RETURNING "lastValue"`;
    const creditNumber = `CN-${lastValue}`;
    await tx.creditNote
      .update({
        where: { id: creditNoteId },
        data: { status: 'ISSUED', creditNumber, sequenceValue: lastValue, issuedAt: at, approvedById: approverId },
      })
      .catch((e: unknown) => {
        const m = /OVER_CREDIT: ([^\n"]+)/.exec(e instanceof Error ? e.message : String(e));
        if (m) throw new ConflictException(`Not issued: ${m[1]!.trim()}.`);
        throw e;
      });
    const doc = await this.loadDocument(tx, note.invoiceDocumentId);
    let released = 0;
    if (note.rebillVisits && note.kind === 'FULL') released = await this.releaseVisits(tx, doc);
    await recordInvoiceRunAuditEvent(tx, {
      invoiceRunId: note.invoiceRunId,
      action: InvoiceRunAuditAction.CREDIT_NOTE_ISSUED,
      actorUserId: approverId,
      detail: `${creditNumber} ${gbp(note.amount)} against ${doc.invoiceNumber}: ${note.reason}`,
      metadata: {
        creditNoteId,
        creditNumber,
        invoiceDocumentId: doc.id,
        invoiceNumber: doc.invoiceNumber,
        amount: note.amount.toFixed(2),
        reason: note.reason,
        rebillVisits: note.rebillVisits,
        releasedVisits: released,
        requestedById: note.createdById,
      },
    });
    await this.audit.logAudit({
      tx,
      userId: approverId ?? note.createdById,
      module: AuditModule.BILLING,
      action: AuditAction.CREDIT_NOTE_ISSUED,
      recordType: 'CreditNote',
      recordId: creditNoteId,
      newValues: { creditNumber, invoiceNumber: doc.invoiceNumber, amount: note.amount.toFixed(2), reason: note.reason, requestedById: note.createdById, approvedById: approverId },
    });
    await this.syncRunStatus(tx, note.invoiceRunId);
  }

  /** Run Paid / Part paid / Sent follows its invoices (credits count like payments). */
  private async syncRunStatus(tx: Prisma.TransactionClient, invoiceRunId: string) {
    const run = await tx.invoiceRun.findUnique({
      where: { id: invoiceRunId },
      include: { documents: { where: { status: { not: InvoiceDocumentStatus.VOID } } } },
    });
    const progress: InvoiceRunStatus[] = [InvoiceRunStatus.SENT, InvoiceRunStatus.PART_PAID, InvoiceRunStatus.PAID];
    if (!run || !progress.includes(run.status)) return;
    const settled = run.documents.reduce((s, d) => s.plus(d.paidAmount).plus(d.creditedAmount), ZERO);
    const outstanding = run.documents.reduce(
      (s, d) => s.plus(Prisma.Decimal.max(ZERO, new Prisma.Decimal(d.total).minus(d.paidAmount).minus(d.creditedAmount))),
      ZERO,
    );
    const next = settled.lte(0) ? InvoiceRunStatus.SENT : outstanding.lte(0) ? InvoiceRunStatus.PAID : InvoiceRunStatus.PART_PAID;
    if (next !== run.status) {
      await transitionInvoiceRun(tx, { id: invoiceRunId, from: run.status, to: next });
    }
  }

  /* ─── supplementary charge ─────────────────────────────────────────── */

  async addSupplementaryCharge(
    actor: RequestUser,
    id: string,
    dto: { amount: number; description: string; chargeDate?: string },
    meta?: RequestAuditMeta,
  ) {
    const description = dto.description?.trim() ?? '';
    if (description.length < 5) throw new BadRequestException('Describe the supplementary charge (at least 5 characters)');
    const amount = new Prisma.Decimal((dto.amount ?? 0).toFixed(2));
    if (amount.lte(0)) throw new BadRequestException('A supplementary charge is more than £0 (use a credit note to reduce an invoice)');
    const doc = await this.loadDocument(this.prisma, id);
    if (doc.status === InvoiceDocumentStatus.VOID) throw new ConflictException('A void invoice cannot be adjusted');
    if (!ISSUED_RUN_STATUSES.includes(doc.invoiceRun.status)) throw new ConflictException('Only an approved invoice can be adjusted');
    const line = await this.prisma.invoiceRunLine.findFirst({
      where: { invoiceRunId: doc.invoiceRunId, serviceUserId: doc.serviceUserId, funderId: doc.funderId, exceptionMessage: null },
      select: { serviceUserFundingId: true },
    });
    const chargeDate = dto.chargeDate && /^\d{4}-\d{2}-\d{2}$/.test(dto.chargeDate) ? dto.chargeDate : new Date().toISOString().slice(0, 10);
    await this.prisma.$transaction(async (tx) => {
      const charge = await tx.serviceUserAgreedCharge.create({
        data: {
          serviceUserId: doc.serviceUserId,
          serviceUserFundingId: line?.serviceUserFundingId ?? null,
          kind: 'OTHER',
          description: `Adjustment to ${doc.invoiceNumber}: ${description}`,
          frequency: 'ONE_OFF',
          amount,
          effectiveFrom: new Date(`${chargeDate}T00:00:00.000Z`),
          status: 'ACTIVE',
          createdById: actor.id,
          adjustmentOfInvoiceDocumentId: id,
          notes: `Supplementary charge correcting ${doc.invoiceNumber} (${doc.invoiceRun.periodLabel}); billed on the next run.`,
        },
      });
      await recordInvoiceRunAuditEvent(tx, {
        invoiceRunId: doc.invoiceRunId,
        action: InvoiceRunAuditAction.INVOICE_ADJUSTED,
        actorUserId: actor.id,
        detail: `Supplementary charge ${gbp(amount)} for ${doc.invoiceNumber}: ${description}`,
        metadata: { invoiceDocumentId: id, agreedChargeId: charge.id, amount: amount.toFixed(2), chargeDate },
      });
      await this.audit.logAudit({
        tx,
        userId: actor.id,
        module: AuditModule.BILLING,
        action: AuditAction.INVOICE_ADJUSTED,
        recordType: 'InvoiceDocument',
        recordId: id,
        newValues: { agreedChargeId: charge.id, amount: amount.toFixed(2), description, chargeDate },
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });
    });
    return this.getInvoice(id);
  }

  /* ─── dispute ──────────────────────────────────────────────────────── */

  async dispute(actor: RequestUser, id: string, dto: { reason: string; ownerId?: string | null }, meta?: RequestAuditMeta) {
    const reason = dto.reason?.trim() ?? '';
    if (reason.length < 5) throw new BadRequestException('Say what the payer disputes (at least 5 characters)');
    await this.prisma.$transaction(async (tx) => {
      await this.lockDocument(tx, id);
      const doc = await this.loadDocument(tx, id);
      if (!ISSUED_RUN_STATUSES.includes(doc.invoiceRun.status)) {
        throw new ConflictException('This invoice is still a draft. Approve its run before recording a dispute.');
      }
      if (doc.status === InvoiceDocumentStatus.VOID) throw new ConflictException('A void invoice cannot be disputed');
      if (doc.disputedAt && !doc.disputeResolvedAt) throw new ConflictException('This invoice is already in dispute');
      const at = new Date();
      await tx.invoiceDocument.update({
        where: { id },
        data: {
          disputedAt: at,
          disputedById: actor.id,
          disputeReason: reason,
          disputeOwnerId: dto.ownerId || actor.id,
          disputeResolvedAt: null,
          disputeResolvedById: null,
          disputeResolution: null,
        },
      });
      await this.auditDispute(tx, actor, doc, 'opened', reason, meta);
    });
    return this.getInvoice(id);
  }

  async resolveDispute(actor: RequestUser, id: string, dto: { resolution: string }, meta?: RequestAuditMeta) {
    const resolution = dto.resolution?.trim() ?? '';
    if (resolution.length < 5) throw new BadRequestException('Say how the dispute was resolved (at least 5 characters)');
    await this.prisma.$transaction(async (tx) => {
      await this.lockDocument(tx, id);
      const doc = await this.loadDocument(tx, id);
      if (!doc.disputedAt || doc.disputeResolvedAt) throw new ConflictException('This invoice is not in dispute');
      await tx.invoiceDocument.update({
        where: { id },
        data: { disputeResolvedAt: new Date(), disputeResolvedById: actor.id, disputeResolution: resolution },
      });
      await this.auditDispute(tx, actor, doc, 'resolved', resolution, meta);
    });
    return this.getInvoice(id);
  }

  private async auditDispute(
    tx: Prisma.TransactionClient,
    actor: RequestUser,
    doc: { id: string; invoiceRunId: string; invoiceNumber: string | null },
    what: 'opened' | 'resolved',
    text: string,
    meta?: RequestAuditMeta,
  ) {
    await recordInvoiceRunAuditEvent(tx, {
      invoiceRunId: doc.invoiceRunId,
      action: InvoiceRunAuditAction.INVOICE_DISPUTE,
      actorUserId: actor.id,
      detail: `${doc.invoiceNumber} dispute ${what}: ${text}`,
      metadata: { invoiceDocumentId: doc.id, what, text },
    });
    await this.audit.logAudit({
      tx,
      userId: actor.id,
      module: AuditModule.BILLING,
      action: what === 'opened' ? AuditAction.INVOICE_DISPUTED : AuditAction.INVOICE_DISPUTE_RESOLVED,
      recordType: 'InvoiceDocument',
      recordId: doc.id,
      newValues: { invoiceNumber: doc.invoiceNumber, [what === 'opened' ? 'reason' : 'resolution']: text },
      ipAddress: meta?.ipAddress ?? undefined,
      userAgent: meta?.userAgent ?? undefined,
    });
  }

  /* ─── export ───────────────────────────────────────────────────────── */

  /** Issued credit notes as CSV (for the accounts system). */
  async exportCreditNotesCsv(from?: string, to?: string) {
    const where: Prisma.CreditNoteWhereInput = { status: 'ISSUED' };
    if (from || to) {
      where.issuedAt = {
        ...(from ? { gte: new Date(`${from}T00:00:00.000Z`) } : {}),
        ...(to ? { lte: new Date(`${to}T23:59:59.999Z`) } : {}),
      };
    }
    const notes = await this.prisma.creditNote.findMany({
      where,
      include: { invoiceDocument: { select: { invoiceNumber: true, funderId: true, payerKey: true } } },
      orderBy: { sequenceValue: 'asc' },
    });
    const esc = (v: unknown) => {
      const t = v == null ? '' : String(v);
      return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
    };
    const rows = [
      ['Credit number', 'Issued', 'Invoice number', 'Service user id', 'Payer', 'Kind', 'Amount', 'Reason'],
      ...notes.map((n) => [
        n.creditNumber,
        n.issuedAt?.toISOString().slice(0, 10),
        n.invoiceDocument.invoiceNumber,
        n.serviceUserId,
        n.invoiceDocument.payerKey,
        n.kind,
        n.amount.toFixed(2),
        n.reason,
      ]),
    ];
    return rows.map((r) => r.map(esc).join(',')).join('\n') + '\n';
  }
}
