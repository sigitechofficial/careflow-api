import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import {
  InvoiceDocumentStatus,
  InvoiceRunAuditAction,
  InvoiceRunStatus,
  PaymentMatchStatus,
  PaymentRecordStatus,
  PaymentType,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  AddPaymentAllocationDto,
  CreatePaymentDto,
  PaymentsQueryDto,
} from './dto/payments.dto';
import { parseBillingDateOnly } from './billing-run.util';
import { serviceUserIdsForLocation } from './billing-location-scope.util';
import { recordInvoiceRunAuditEvent } from './invoice-run-audit.util';
import { transitionInvoiceRun } from './invoice-run-state.util';

const RECEIVABLE_STATUSES: InvoiceRunStatus[] = [
  InvoiceRunStatus.APPROVED,
  InvoiceRunStatus.LOCKED,
  InvoiceRunStatus.SENT,
  InvoiceRunStatus.PART_PAID,
];

/** Invoice run statuses that move between SENT / PART_PAID / PAID as money arrives. */
const PAYMENT_PROGRESS_STATUSES: InvoiceRunStatus[] = [
  InvoiceRunStatus.SENT,
  InvoiceRunStatus.PART_PAID,
  InvoiceRunStatus.PAID,
];

const PAYMENT_TYPE_LABELS: Record<PaymentType, string> = {
  [PaymentType.COUNCIL_REMITTANCE]: 'Council remittance',
  [PaymentType.BANK_TRANSFER]: 'Bank transfer',
  [PaymentType.DIRECT_DEBIT]: 'Direct Debit',
  [PaymentType.CARD]: 'Card payment',
  [PaymentType.OTHER]: 'Other',
};

const MATCH_STATUS_LABELS: Record<PaymentMatchStatus, string> = {
  [PaymentMatchStatus.UNMATCHED]: 'Unmatched',
  [PaymentMatchStatus.PARTIALLY_MATCHED]: 'Partial match',
  [PaymentMatchStatus.FULLY_MATCHED]: 'Fully matched',
};

const AGED_DEBT_BUCKETS = [
  { key: '0-7', label: '0–7 days', minDays: 0, maxDays: 7 },
  { key: '8-30', label: '8–30 days', minDays: 8, maxDays: 30 },
  { key: '31-60', label: '31–60 days', minDays: 31, maxDays: 60 },
  { key: '61-90', label: '61–90 days', minDays: 61, maxDays: 90 },
  { key: '90+', label: '90+ days', minDays: 91, maxDays: null },
] as const;

export type PaymentRow = {
  id: string;
  reference: string;
  type: string;
  amount: string;
  received: string;
  matched: string;
  unmatched: string;
  status: string;
  recordStatus: PaymentRecordStatus;
  matchStatus: PaymentMatchStatus;
};

export type AgedDebtBucket = {
  bucket: string;
  count: number;
  amount: string;
};

export type OutstandingInvoiceRun = {
  id: string;
  period: string;
  netTotal: string;
  paidAmount: string;
  outstanding: string;
  dueDate: string;
};

const ZERO = new Prisma.Decimal(0);

/** RP-35: money from the API (at most 2 decimal places) as an exact decimal — never a float. */
function money(v: number | string | Prisma.Decimal): Prisma.Decimal {
  return new Prisma.Decimal(typeof v === 'number' ? v.toFixed(2) : v).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
}

function sumAmounts(rows: Array<{ amount: Prisma.Decimal | number | string }>): Prisma.Decimal {
  return rows.reduce((sum, r) => sum.plus(new Prisma.Decimal(r.amount as Prisma.Decimal.Value)), ZERO);
}

/** RP-34: what is still owed on one payer's invoice (total less credits and live payments). */
function documentOutstanding(d: { total: Prisma.Decimal; creditedAmount: Prisma.Decimal; paidAmount: Prisma.Decimal; allocations?: Array<{ amount: Prisma.Decimal }> }): Prisma.Decimal {
  const paid = d.allocations ? sumAmounts(d.allocations) : new Prisma.Decimal(d.paidAmount);
  return Prisma.Decimal.max(ZERO, new Prisma.Decimal(d.total).minus(d.creditedAmount).minus(paid));
}

/** £1,234.50: exact, two decimals, thousands grouped (L5 money format). */
function gbp(v: Prisma.Decimal | number | string): string {
  const fixed = new Prisma.Decimal(v as Prisma.Decimal.Value).toFixed(2);
  const neg = fixed.startsWith('-');
  const [whole, pence] = (neg ? fixed.slice(1) : fixed).split('.');
  return `${neg ? '-' : ''}£${whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${pence}`;
}

/** Locks rows in id order (a fixed order, so two transactions never wait on each other in a cycle). */
async function lockRowsInOrder(tx: Prisma.TransactionClient, rows: Array<{ table: string; id: string }>) {
  for (const r of [...rows].sort((a, b) => a.id.localeCompare(b.id))) {
    await tx.$queryRawUnsafe(`SELECT "id" FROM ${r.table} WHERE "id" = $1::uuid FOR UPDATE`, r.id);
  }
}

/** The database's over-allocation guard, as a readable 409. */
function overAllocationError(e: unknown): unknown {
  const text = e instanceof Error ? e.message : String(e);
  const m = /OVER_ALLOCATION: ([^\n"]+)/.exec(text);
  if (m) return new ConflictException(`Not allocated: ${m[1]!.trim()}. Someone may have allocated money at the same time — reload and check.`);
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
    return new ConflictException('This invoice is already linked to the payment');
  }
  return e;
}

@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit?: AuditLogsService,
  ) {}

  async list(query?: PaymentsQueryDto) {
    const where: Prisma.PaymentWhereInput = {};
    if (query?.locationId) {
      const suIds = await serviceUserIdsForLocation(this.prisma, query.locationId);
      where.OR = [
        { allocations: { none: {} } },
        ...(suIds.length
          ? [
              {
                allocations: {
                  some: {
                    invoiceRun: {
                      lines: { some: { serviceUserId: { in: suIds } } },
                    },
                  },
                },
              },
            ]
          : []),
      ];
    }
    const rows = await this.prisma.payment.findMany({
      where,
      orderBy: [{ receivedDate: 'desc' }, { createdAt: 'desc' }],
    });
    return { data: rows.map((r) => this.mapRow(r)) };
  }

  async getSummary() {
    const [unmatchedPayments, agedDebt] = await Promise.all([
      this.countUnmatchedPayments(),
      this.computeAgedDebt(),
    ]);
    const overdueInvoices = agedDebt
      .filter((b) => b.key !== '0-7')
      .reduce((sum, b) => sum + b.count, 0);
    const overdueAmount = agedDebt
      .filter((b) => b.key !== '0-7')
      .reduce((sum, b) => sum.plus(b.amountDecimal), ZERO);

    return {
      data: {
        unmatchedPayments,
        overdueInvoices,
        overdueAmount: gbp(overdueAmount),
        agedDebt: agedDebt.map(({ bucket, count, amount }) => ({
          bucket,
          count,
          amount,
        })),
      },
    };
  }

  async getAgedDebt() {
    const buckets = await this.computeAgedDebt();
    return {
      data: buckets.map(({ bucket, count, amount }) => ({ bucket, count, amount })),
    };
  }

  /** RP-34: invoices (one payer each) with money outstanding, oldest due first. */
  async listOutstandingInvoiceRuns(locationId?: string) {
    const docs = await this.loadReceivableInvoices(locationId);
    return {
      data: docs
        .map((d) => this.mapOutstandingInvoice(d))
        .filter((row) => row.outstandingValue.gt(0))
        .map(({ outstandingValue: _v, ...row }) => row),
    };
  }

  async getById(id: string) {
    const row = await this.prisma.payment.findUnique({
      where: { id },
      include: {
        allocations: {
          include: { invoiceRun: true },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    if (!row) throw new NotFoundException('Payment not found');
    return {
      data: {
        ...this.mapRow(row),
        notes: row.notes,
        funderId: row.funderId,
        // RP-35: reversed allocations stay on the record (who, when, why); only live ones count.
        allocations: row.allocations.map((a) => ({
          id: a.id,
          invoiceRunId: a.invoiceRunId,
          period: a.invoiceRun.periodLabel,
          amount: gbp(a.amount),
          notes: a.notes,
          createdAt: a.createdAt.toISOString(),
          reversed: a.reversedAt != null,
          reversedAt: a.reversedAt?.toISOString() ?? null,
          reversedById: a.reversedById,
          reversalReason: a.reversalReason,
        })),
      },
    };
  }

  async create(userId: string, dto: CreatePaymentDto) {
    const recordStatus = dto.recordStatus ?? PaymentRecordStatus.RECEIVED;
    const amount = money(dto.amount);
    if (recordStatus === PaymentRecordStatus.FAILED && amount.gt(0)) {
      throw new BadRequestException('Failed payments must have zero amount');
    }
    if (recordStatus !== PaymentRecordStatus.FAILED && amount.lte(0)) {
      throw new BadRequestException('Payment amount must be greater than zero');
    }

    const receivedDate = dto.receivedDate ? parseBillingDateOnly(dto.receivedDate) : null;
    if (recordStatus === PaymentRecordStatus.RECEIVED && !receivedDate) {
      throw new BadRequestException('Received date is required for received payments');
    }

    const allocations = (dto.allocations ?? []).map((a) => ({ ...a, amount: money(a.amount) }));
    if (recordStatus === PaymentRecordStatus.FAILED && allocations.length > 0) {
      throw new BadRequestException('Failed payments cannot be allocated');
    }
    const total = allocations.reduce((sum, a) => sum.plus(a.amount), ZERO);
    if (total.gt(amount)) throw new BadRequestException('Allocations exceed payment amount');

    const created = await this.prisma.$transaction(async (tx) => {
      const payment = await tx.payment.create({
        data: {
          reference: dto.reference.trim(),
          paymentType: dto.paymentType,
          amount,
          receivedDate,
          recordStatus,
          currency: 'GBP',
          funderId: dto.funderId ?? null,
          serviceUserId: dto.serviceUserId ?? null,
          notes: dto.notes?.trim() || null,
          createdById: userId,
          matchStatus: PaymentMatchStatus.UNMATCHED,
          matchedAmount: ZERO,
        },
      });
      for (const allocation of allocations) {
        await this.allocateInTx(tx, userId, payment.id, allocation.invoiceDocumentId, allocation.amount, allocation.notes);
      }
      return tx.payment.findUniqueOrThrow({ where: { id: payment.id } });
    });

    return { message: 'Payment recorded', data: this.mapRow(created) };
  }

  async addAllocation(userId: string, paymentId: string, dto: AddPaymentAllocationDto) {
    const updated = await this.prisma.$transaction(async (tx) => {
      await this.allocateInTx(tx, userId, paymentId, dto.invoiceDocumentId, money(dto.amount), dto.notes);
      return tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
    });
    return { message: 'Allocation added', data: this.mapRow(updated) };
  }

  /**
   * RP-35: one allocation, concurrency-safe. Inside the caller's transaction the payment and the invoice
   * run rows are locked in id order (so two allocations queue instead of both passing their checks),
   * the live allocations are re-read and both balances checked in exact decimals. The database trigger
   * `guard_payment_allocation` repeats the check under the same locks, and keeps matchedAmount equal to
   * the sum of live allocations.
   */
  private async allocateInTx(
    tx: Prisma.TransactionClient,
    userId: string,
    paymentId: string,
    invoiceDocumentId: string,
    amount: Prisma.Decimal,
    notes?: string | null,
  ) {
    if (amount.lte(0)) throw new BadRequestException('Allocation amount must be greater than zero');
    const target = await tx.invoiceDocument.findUnique({ where: { id: invoiceDocumentId }, select: { invoiceRunId: true } });
    if (!target) throw new BadRequestException('Invoice not found');
    // RP-35 / RP-34: payment, invoice and its run locked in id order; balances re-read under the locks.
    await lockRowsInOrder(tx, [
      { table: '"billing"."Payment"', id: paymentId },
      { table: '"billing"."InvoiceDocument"', id: invoiceDocumentId },
      { table: '"billing"."InvoiceRun"', id: target.invoiceRunId },
    ]);
    const payment = await tx.payment.findUnique({
      where: { id: paymentId },
      include: { allocations: { where: { reversedAt: null } } },
    });
    if (!payment) throw new NotFoundException('Payment not found');
    if (payment.recordStatus !== PaymentRecordStatus.RECEIVED) {
      throw new BadRequestException('Only received payments can be allocated');
    }
    if (payment.allocations.some((a) => a.invoiceDocumentId === invoiceDocumentId)) {
      throw new BadRequestException('This invoice is already linked to the payment');
    }
    const paymentLeft = new Prisma.Decimal(payment.amount).minus(sumAmounts(payment.allocations));
    if (amount.gt(paymentLeft)) {
      throw new BadRequestException(`Allocation exceeds what is left of the payment (${gbp(paymentLeft)})`);
    }
    const doc = await tx.invoiceDocument.findUniqueOrThrow({
      where: { id: invoiceDocumentId },
      include: { invoiceRun: { select: { status: true } }, allocations: { where: { reversedAt: null } } },
    });
    if (!RECEIVABLE_STATUSES.includes(doc.invoiceRun.status)) {
      throw new BadRequestException('The invoice run must be approved before payment can be recorded');
    }
    if (doc.status === InvoiceDocumentStatus.VOID) throw new BadRequestException('This invoice is void');
    const outstanding = documentOutstanding(doc);
    if (amount.gt(outstanding)) {
      throw new BadRequestException(`Allocation exceeds the outstanding balance of invoice ${doc.invoiceNumber} (${gbp(outstanding)})`);
    }
    const allocation = await tx.paymentAllocation
      .create({
        data: {
          paymentId,
          invoiceRunId: doc.invoiceRunId,
          invoiceDocumentId,
          amount,
          notes: notes?.trim() || null,
          createdById: userId,
        },
      })
      .catch((e: unknown) => {
        throw overAllocationError(e);
      });
    await recordInvoiceRunAuditEvent(tx, {
      invoiceRunId: doc.invoiceRunId,
      action: InvoiceRunAuditAction.PAYMENT_ALLOCATED,
      actorUserId: userId,
      detail: `${gbp(amount)} · ${payment.reference} → ${doc.invoiceNumber}`,
      metadata: {
        paymentId,
        allocationId: allocation.id,
        invoiceDocumentId,
        invoiceNumber: doc.invoiceNumber,
        amount: amount.toFixed(2),
        reference: payment.reference,
      },
    });
    await this.audit?.logAudit({
      tx,
      userId,
      module: AuditModule.BILLING,
      action: AuditAction.PAYMENT_ALLOCATED,
      recordType: 'PaymentAllocation',
      recordId: allocation.id,
      newValues: { paymentId, invoiceDocumentId, invoiceNumber: doc.invoiceNumber, amount: amount.toFixed(2), reference: payment.reference },
    });
    await this.syncInvoiceRunPaymentStatus(tx, doc.invoiceRunId);
    return allocation;
  }

  /**
   * RP-35: taking an allocation off a payment is a reversal, never a delete: the row stays with who
   * reversed it, when and why; the payment and the invoice balances follow; both are audited.
   */
  async reverseAllocation(userId: string, paymentId: string, allocationId: string, reason: string) {
    const why = reason?.trim() ?? '';
    if (why.length < 5) throw new BadRequestException('Say why the allocation is reversed (at least 5 characters)');
    const updated = await this.prisma.$transaction(async (tx) => {
      const allocation = await tx.paymentAllocation.findFirst({ where: { id: allocationId, paymentId } });
      if (!allocation) throw new NotFoundException('Allocation not found');
      await lockRowsInOrder(tx, [
        { table: '"billing"."Payment"', id: paymentId },
        { table: '"billing"."InvoiceRun"', id: allocation.invoiceRunId },
        ...(allocation.invoiceDocumentId ? [{ table: '"billing"."InvoiceDocument"', id: allocation.invoiceDocumentId }] : []),
      ]);
      const at = new Date();
      const done = await tx.paymentAllocation.updateMany({
        where: { id: allocationId, reversedAt: null },
        data: { reversedAt: at, reversedById: userId, reversalReason: why },
      });
      if (!done.count) throw new ConflictException('This allocation was already reversed');
      const payment = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
      await recordInvoiceRunAuditEvent(tx, {
        invoiceRunId: allocation.invoiceRunId,
        action: InvoiceRunAuditAction.PAYMENT_ALLOCATION_REVERSED,
        actorUserId: userId,
        detail: `${gbp(allocation.amount)} · ${payment.reference} reversed: ${why}`,
        metadata: { paymentId, allocationId, amount: new Prisma.Decimal(allocation.amount).toFixed(2), reason: why },
      });
      await this.audit?.logAudit({
        tx,
        userId,
        module: AuditModule.BILLING,
        action: AuditAction.PAYMENT_ALLOCATION_REVERSED,
        recordType: 'PaymentAllocation',
        recordId: allocationId,
        oldValues: { reversedAt: null },
        newValues: { reversedAt: at.toISOString(), reason: why, amount: new Prisma.Decimal(allocation.amount).toFixed(2) },
      });
      await this.syncInvoiceRunPaymentStatus(tx, allocation.invoiceRunId);
      return tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
    });
    return { message: 'Allocation reversed', data: this.mapRow(updated) };
  }

  private mapRow(row: {
    id: string;
    reference: string;
    paymentType: PaymentType;
    amount: Prisma.Decimal | number;
    receivedDate: Date | null;
    recordStatus: PaymentRecordStatus;
    matchStatus: PaymentMatchStatus;
    matchedAmount: Prisma.Decimal | number;
    currency: string;
  }): PaymentRow {
    const amount = new Prisma.Decimal(row.amount);
    const matched = new Prisma.Decimal(row.matchedAmount);
    const unmatched = Prisma.Decimal.max(ZERO, amount.minus(matched));

    const status =
      row.recordStatus === PaymentRecordStatus.FAILED
        ? 'Failed'
        : row.recordStatus === PaymentRecordStatus.REFUNDED
          ? 'Refunded'
          : MATCH_STATUS_LABELS[row.matchStatus];

    return {
      id: row.id,
      reference: row.reference,
      type: PAYMENT_TYPE_LABELS[row.paymentType],
      amount: row.currency === 'GBP' ? gbp(amount) : `${row.currency} ${amount.toFixed(2)}`,
      received: row.receivedDate ? this.formatDateOnly(row.receivedDate) : '—',
      matched: row.recordStatus === PaymentRecordStatus.FAILED ? '—' : gbp(matched),
      unmatched: row.recordStatus === PaymentRecordStatus.FAILED ? '—' : gbp(unmatched),
      status,
      recordStatus: row.recordStatus,
      matchStatus: row.matchStatus,
    };
  }

  private formatDateOnly(date: Date): string {
    const y = date.getUTCFullYear();
    const m = String(date.getUTCMonth() + 1).padStart(2, '0');
    const d = String(date.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  /**
   * RP-34: a run's payment status is derived from its invoices: Paid when no invoice has anything
   * outstanding (after payments and credits), Part paid when money has been received, else Sent.
   */
  private async syncInvoiceRunPaymentStatus(
    tx: Prisma.TransactionClient,
    invoiceRunId: string,
  ) {
    const invoiceRun = await tx.invoiceRun.findUnique({
      where: { id: invoiceRunId },
      include: { documents: { where: { status: { not: InvoiceDocumentStatus.VOID } } } },
    });
    if (!invoiceRun) return;
    if (!PAYMENT_PROGRESS_STATUSES.includes(invoiceRun.status)) return;

    const paid = invoiceRun.documents.reduce((sum, d) => sum.plus(d.paidAmount).plus(d.creditedAmount), ZERO);
    const outstanding = invoiceRun.documents.reduce((sum, d) => sum.plus(documentOutstanding(d)), ZERO);
    const nextStatus: InvoiceRunStatus = paid.lte(0)
      ? InvoiceRunStatus.SENT
      : outstanding.lte(0)
        ? InvoiceRunStatus.PAID
        : InvoiceRunStatus.PART_PAID;

    if (nextStatus === invoiceRun.status) return;
    // RP-25: guarded on the status read, so a concurrent change to the run gives a 409.
    await transitionInvoiceRun(tx, { id: invoiceRunId, from: invoiceRun.status, to: nextStatus });
  }

  private async countUnmatchedPayments(): Promise<number> {
    return this.prisma.payment.count({
      where: {
        recordStatus: PaymentRecordStatus.RECEIVED,
        matchStatus: {
          in: [PaymentMatchStatus.UNMATCHED, PaymentMatchStatus.PARTIALLY_MATCHED],
        },
      },
    });
  }

  private async loadReceivableInvoices(locationId?: string) {
    const where: Prisma.InvoiceDocumentWhereInput = {
      status: { not: InvoiceDocumentStatus.VOID },
      invoiceRun: { status: { in: RECEIVABLE_STATUSES } },
    };
    if (locationId) {
      const suIds = await serviceUserIdsForLocation(this.prisma, locationId);
      where.serviceUserId = { in: suIds };
    }
    const docs = await this.prisma.invoiceDocument.findMany({
      where,
      include: { invoiceRun: { select: { id: true, periodLabel: true, sentAt: true, lockedAt: true, periodEnd: true } } },
      orderBy: [{ dueDate: 'asc' }, { invoiceNumber: 'asc' }],
    });
    const suIds = [...new Set(docs.map((d) => d.serviceUserId))];
    const funderIds = [...new Set(docs.map((d) => d.funderId).filter((v): v is string => Boolean(v)))];
    const [people, funders] = await Promise.all([
      suIds.length
        ? this.prisma.serviceUser.findMany({ where: { id: { in: suIds } }, select: { id: true, firstName: true, lastName: true } })
        : [],
      funderIds.length ? this.prisma.funder.findMany({ where: { id: { in: funderIds } }, select: { id: true, name: true } }) : [],
    ]);
    const personName = new Map(people.map((p) => [p.id, [p.firstName, p.lastName].filter(Boolean).join(' ')]));
    const funderName = new Map(funders.map((f) => [f.id, f.name]));
    return docs.map((d) => ({
      ...d,
      personName: personName.get(d.serviceUserId) ?? 'Service user',
      payerName: d.funderId ? (funderName.get(d.funderId) ?? 'Funder') : 'Client / family',
    }));
  }

  private mapOutstandingInvoice(d: Awaited<ReturnType<PaymentsService['loadReceivableInvoices']>>[number]) {
    const outstanding = documentOutstanding(d);
    const due = d.dueDate ?? d.invoiceRun.sentAt ?? d.invoiceRun.lockedAt ?? d.invoiceRun.periodEnd;
    return {
      id: d.id,
      invoiceDocumentId: d.id,
      invoiceRunId: d.invoiceRunId,
      invoiceNumber: d.invoiceNumber,
      issuedAsNumber: d.issuedAsNumber,
      serviceUserId: d.serviceUserId,
      serviceUserName: d.personName,
      funderId: d.funderId,
      payerName: d.payerName,
      period: d.invoiceRun.periodLabel,
      netTotal: gbp(d.total),
      paidAmount: gbp(d.paidAmount),
      creditedAmount: gbp(d.creditedAmount),
      outstanding: gbp(outstanding),
      outstandingValue: outstanding,
      status: d.status,
      dueDate: this.formatDateOnly(due),
    };
  }

  private async computeAgedDebt(): Promise<
    Array<AgedDebtBucket & { key: string; amountDecimal: Prisma.Decimal }>
  > {
    const docs = await this.loadReceivableInvoices();
    const today = new Date();
    const todayUtc = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
    const buckets = AGED_DEBT_BUCKETS.map((b) => ({ ...b, count: 0, amount: ZERO }));
    for (const d of docs) {
      const row = this.mapOutstandingInvoice(d);
      if (row.outstandingValue.lte(0)) continue;
      const due = new Date(`${row.dueDate}T00:00:00.000Z`);
      const daysOverdue = Math.max(0, Math.floor((todayUtc - due.getTime()) / 86400000));
      const bucket =
        buckets.find((b) => (b.maxDays == null ? daysOverdue >= b.minDays : daysOverdue >= b.minDays && daysOverdue <= b.maxDays)) ??
        buckets[buckets.length - 1];
      bucket.count += 1;
      bucket.amount = bucket.amount.plus(row.outstandingValue);
    }
    return buckets.map((b) => ({ key: b.key, bucket: b.label, count: b.count, amount: gbp(b.amount), amountDecimal: b.amount }));
  }

  /** RP-34: aged debt per payer (funder or client), from the per-invoice balances. */
  async getAgedDebtByPayer() {
    const docs = await this.loadReceivableInvoices();
    const byPayer = new Map<string, { payerKey: string; payerName: string; invoices: number; outstanding: Prisma.Decimal }>();
    for (const d of docs) {
      const outstanding = documentOutstanding(d);
      if (outstanding.lte(0)) continue;
      const key = d.funderId ?? `direct:${d.serviceUserId}`;
      const row = byPayer.get(key) ?? { payerKey: key, payerName: d.funderId ? d.payerName : `${d.personName} (client / family)`, invoices: 0, outstanding: ZERO };
      row.invoices += 1;
      row.outstanding = row.outstanding.plus(outstanding);
      byPayer.set(key, row);
    }
    return {
      data: [...byPayer.values()]
        .sort((a, b) => b.outstanding.comparedTo(a.outstanding))
        .map((r) => ({ ...r, outstanding: gbp(r.outstanding) })),
    };
  }

  /**
   * RP-34: statement of account for one person: each payer's invoices (total, payments, credits,
   * outstanding), the payments allocated to them, and the balance per payer and overall.
   */
  async statementForServiceUser(serviceUserId: string) {
    const docs = await this.prisma.invoiceDocument.findMany({
      where: { serviceUserId, invoiceRun: { status: { in: [...RECEIVABLE_STATUSES, InvoiceRunStatus.PAID] } } },
      include: {
        invoiceRun: { select: { periodLabel: true, periodStart: true, periodEnd: true, status: true } },
        allocations: { include: { payment: { select: { reference: true, receivedDate: true, paymentType: true } } }, orderBy: { createdAt: 'asc' } },
        // RP-27: issued credit notes appear on the statement with their own numbers.
        creditNotes: { where: { status: 'ISSUED' }, orderBy: { issuedAt: 'asc' } },
      },
      orderBy: [{ invoiceDate: 'asc' }, { invoiceNumber: 'asc' }],
    });
    const funderIds = [...new Set(docs.map((d) => d.funderId).filter((v): v is string => Boolean(v)))];
    const funders = funderIds.length ? await this.prisma.funder.findMany({ where: { id: { in: funderIds } }, select: { id: true, name: true } }) : [];
    const funderName = new Map(funders.map((f) => [f.id, f.name]));
    let balance = ZERO;
    const invoices = docs.map((d) => {
      const outstanding = d.status === InvoiceDocumentStatus.VOID ? ZERO : documentOutstanding(d);
      balance = balance.plus(outstanding);
      return {
        invoiceDocumentId: d.id,
        invoiceNumber: d.invoiceNumber,
        issuedAsNumber: d.issuedAsNumber,
        period: d.invoiceRun.periodLabel,
        invoiceDate: d.invoiceDate.toISOString().slice(0, 10),
        dueDate: d.dueDate?.toISOString().slice(0, 10) ?? null,
        payerKey: d.payerKey,
        payerName: d.funderId ? (funderName.get(d.funderId) ?? 'Funder') : 'Client / family',
        status: d.status,
        total: gbp(d.total),
        paid: gbp(d.paidAmount),
        credited: gbp(d.creditedAmount),
        outstanding: gbp(outstanding),
        payments: d.allocations.map((a) => ({
          allocationId: a.id,
          reference: a.payment.reference,
          receivedDate: a.payment.receivedDate?.toISOString().slice(0, 10) ?? null,
          amount: gbp(a.amount),
          reversed: a.reversedAt != null,
          reversalReason: a.reversalReason,
        })),
        creditNotes: d.creditNotes.map((c) => ({
          creditNumber: c.creditNumber,
          issuedAt: c.issuedAt?.toISOString().slice(0, 10) ?? null,
          amount: gbp(c.amount),
          reason: c.reason,
        })),
      };
    });
    return { data: { serviceUserId, invoices, balance: gbp(balance) } };
  }
}
