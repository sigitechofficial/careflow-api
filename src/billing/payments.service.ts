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

function gbp(v: Prisma.Decimal | number | string): string {
  return `£${new Prisma.Decimal(v as Prisma.Decimal.Value).toFixed(2)}`;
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

  async listOutstandingInvoiceRuns(locationId?: string) {
    const rows = await this.loadReceivableInvoiceRuns(locationId);
    return {
      data: rows
        .map((row) => this.mapOutstandingInvoiceRun(row))
        .filter((row) => row.outstanding !== gbp(ZERO)),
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
        await this.allocateInTx(tx, userId, payment.id, allocation.invoiceRunId, allocation.amount, allocation.notes);
      }
      return tx.payment.findUniqueOrThrow({ where: { id: payment.id } });
    });

    return { message: 'Payment recorded', data: this.mapRow(created) };
  }

  async addAllocation(userId: string, paymentId: string, dto: AddPaymentAllocationDto) {
    const updated = await this.prisma.$transaction(async (tx) => {
      await this.allocateInTx(tx, userId, paymentId, dto.invoiceRunId, money(dto.amount), dto.notes);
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
    invoiceRunId: string,
    amount: Prisma.Decimal,
    notes?: string | null,
  ) {
    if (amount.lte(0)) throw new BadRequestException('Allocation amount must be greater than zero');
    await lockRowsInOrder(tx, [
      { table: '"billing"."Payment"', id: paymentId },
      { table: '"billing"."InvoiceRun"', id: invoiceRunId },
    ]);
    const payment = await tx.payment.findUnique({
      where: { id: paymentId },
      include: { allocations: { where: { reversedAt: null } } },
    });
    if (!payment) throw new NotFoundException('Payment not found');
    if (payment.recordStatus !== PaymentRecordStatus.RECEIVED) {
      throw new BadRequestException('Only received payments can be allocated');
    }
    if (payment.allocations.some((a) => a.invoiceRunId === invoiceRunId)) {
      throw new BadRequestException('This invoice run is already linked to the payment');
    }
    const paymentLeft = new Prisma.Decimal(payment.amount).minus(sumAmounts(payment.allocations));
    if (amount.gt(paymentLeft)) {
      throw new BadRequestException(`Allocation exceeds what is left of the payment (${gbp(paymentLeft)})`);
    }
    const run = await tx.invoiceRun.findUnique({
      where: { id: invoiceRunId },
      include: { paymentAllocations: { where: { reversedAt: null } } },
    });
    if (!run) throw new BadRequestException('Invoice run not found');
    if (!RECEIVABLE_STATUSES.includes(run.status)) {
      throw new BadRequestException('Invoice run must be approved before payment can be recorded');
    }
    const outstanding = new Prisma.Decimal(run.netTotal).minus(sumAmounts(run.paymentAllocations));
    if (amount.gt(outstanding)) {
      throw new BadRequestException(`Allocation exceeds outstanding invoice balance (${gbp(outstanding)})`);
    }
    const allocation = await tx.paymentAllocation
      .create({
        data: { paymentId, invoiceRunId, amount, notes: notes?.trim() || null, createdById: userId },
      })
      .catch((e: unknown) => {
        throw overAllocationError(e);
      });
    await recordInvoiceRunAuditEvent(tx, {
      invoiceRunId,
      action: InvoiceRunAuditAction.PAYMENT_ALLOCATED,
      actorUserId: userId,
      detail: `${gbp(amount)} · ${payment.reference}`,
      metadata: { paymentId, allocationId: allocation.id, amount: amount.toFixed(2), reference: payment.reference },
    });
    await this.audit?.logAudit({
      tx,
      userId,
      module: AuditModule.BILLING,
      action: AuditAction.PAYMENT_ALLOCATED,
      recordType: 'PaymentAllocation',
      recordId: allocation.id,
      newValues: { paymentId, invoiceRunId, amount: amount.toFixed(2), reference: payment.reference },
    });
    await this.syncInvoiceRunPaymentStatus(tx, invoiceRunId);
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

  private async syncInvoiceRunPaymentStatus(
    tx: Prisma.TransactionClient,
    invoiceRunId: string,
  ) {
    const invoiceRun = await tx.invoiceRun.findUnique({
      where: { id: invoiceRunId },
      include: { paymentAllocations: { where: { reversedAt: null } } },
    });
    if (!invoiceRun) return;
    if (!PAYMENT_PROGRESS_STATUSES.includes(invoiceRun.status)) return;

    // RP-35: exact decimals: PAID only when nothing at all is outstanding.
    const paid = sumAmounts(invoiceRun.paymentAllocations);
    const outstanding = new Prisma.Decimal(invoiceRun.netTotal).minus(paid);
    const nextStatus: InvoiceRunStatus = paid.lte(0)
      ? InvoiceRunStatus.SENT
      : outstanding.lte(0)
        ? InvoiceRunStatus.PAID
        : InvoiceRunStatus.PART_PAID;

    if (nextStatus === invoiceRun.status) return;
    // RP-25: guarded on the status read, so a concurrent change to the run gives a 409 rather than
    // being overwritten.
    await transitionInvoiceRun(tx, {
      id: invoiceRunId,
      from: invoiceRun.status,
      to: nextStatus,
    });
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

  private async loadReceivableInvoiceRuns(locationId?: string) {
    const where: Prisma.InvoiceRunWhereInput = {
      status: { in: RECEIVABLE_STATUSES },
    };
    if (locationId) {
      const suIds = await serviceUserIdsForLocation(this.prisma, locationId);
      where.OR = [
        { lines: { none: {} } },
        ...(suIds.length
          ? [{ lines: { some: { serviceUserId: { in: suIds } } } }]
          : []),
      ];
    }
    const invoiceRuns = await this.prisma.invoiceRun.findMany({
      where,
      include: {
        paymentAllocations: { where: { reversedAt: null } },
        documents: {
          select: { dueDate: true, serviceUserId: true },
        },
      },
      orderBy: [{ periodEnd: 'desc' }, { createdAt: 'desc' }],
    });
    return invoiceRuns;
  }

  private resolveRunDueDate(row: {
    sentAt: Date | null;
    lockedAt: Date | null;
    periodEnd: Date;
    documents?: Array<{ dueDate: Date | null }>;
  }): Date {
    const docDues = (row.documents ?? [])
      .map((d) => d.dueDate)
      .filter((d): d is Date => Boolean(d));
    if (docDues.length) {
      return docDues.reduce((earliest, d) =>
        d.getTime() < earliest.getTime() ? d : earliest,
      );
    }
    return row.sentAt ?? row.lockedAt ?? row.periodEnd;
  }

  private mapOutstandingInvoiceRun(row: {
    id: string;
    periodLabel: string;
    netTotal: Prisma.Decimal | number;
    sentAt: Date | null;
    lockedAt: Date | null;
    periodEnd: Date;
    paymentAllocations: Array<{ amount: Prisma.Decimal | number }>;
    documents?: Array<{ dueDate: Date | null }>;
  }): OutstandingInvoiceRun {
    const paid = sumAmounts(row.paymentAllocations);
    const netTotal = new Prisma.Decimal(row.netTotal);
    const outstanding = Prisma.Decimal.max(ZERO, netTotal.minus(paid));
    const dueDate = this.resolveRunDueDate(row);
    return {
      id: row.id,
      period: row.periodLabel,
      netTotal: gbp(netTotal),
      paidAmount: gbp(paid),
      outstanding: gbp(outstanding),
      dueDate: this.formatDateOnly(dueDate),
    };
  }

  private async computeAgedDebt(): Promise<
    Array<AgedDebtBucket & { key: string; amountDecimal: Prisma.Decimal }>
  > {
    const invoiceRuns = await this.loadReceivableInvoiceRuns();
    const today = new Date();
    const todayUtc = Date.UTC(
      today.getUTCFullYear(),
      today.getUTCMonth(),
      today.getUTCDate(),
    );

    const buckets = AGED_DEBT_BUCKETS.map((b) => ({
      ...b,
      count: 0,
      amount: ZERO,
    }));

    for (const run of invoiceRuns) {
      const outstanding = Prisma.Decimal.max(
        ZERO,
        new Prisma.Decimal(run.netTotal).minus(sumAmounts(run.paymentAllocations)),
      );
      if (outstanding.lte(0)) continue;

      const due = this.resolveRunDueDate(run);
      const dueUtc = Date.UTC(
        due.getUTCFullYear(),
        due.getUTCMonth(),
        due.getUTCDate(),
      );
      const daysOverdue = Math.max(0, Math.floor((todayUtc - dueUtc) / 86400000));

      const bucket =
        buckets.find((b) =>
          b.maxDays == null ? daysOverdue >= b.minDays : daysOverdue >= b.minDays && daysOverdue <= b.maxDays,
        ) ?? buckets[buckets.length - 1];

      bucket.count += 1;
      bucket.amount = bucket.amount.plus(outstanding);
    }

    return buckets.map((b) => ({
      key: b.key,
      bucket: b.label,
      count: b.count,
      amount: gbp(b.amount),
      amountDecimal: b.amount,
    }));
  }
}
