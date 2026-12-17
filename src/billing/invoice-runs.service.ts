import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import {
  ApprovalKind,
  BillingFrequency,
  BillingRunExportStatus,
  InvoiceRunAuditAction,
  InvoiceRunClaimKind,
  InvoiceRunLineType,
  InvoiceRunStatus,
  PaymentMatchStatus,
  Prisma,
  VisitReconciliationStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { MailService } from '../mail/mail.service';
import { ApproveInvoiceRunDto, CreateBillingRunDto } from './dto/billing-runs.dto';
import {
  EmailInvoiceRunDto,
  EmailInvoiceToServiceUserDto,
} from './dto/email-invoice-service-user.dto';
import {
  buildFundingSplits,
  formatMoney,
  formatPeriodLabel,
  parseBillingDateOnly,
} from './billing-run.util';
import { allocateFundingSplits } from './funding-split-allocation.util';
import { sumShares } from './visit-charge-shares.util';
import { allowFinancialResetInTransaction, assertFinancialResetEnvironment } from './financial-controls.util';
import {
  formatInvoiceAuditActorName,
  recordInvoiceRunAuditEvent,
  type InvoiceRunAuditTrailItem,
} from './invoice-run-audit.util';
import {
  invoiceFundingIssue,
  invoiceFundingOn,
  type InvoiceFundingOnDay,
} from './funding-at-date.util';
import { ChargeCardsService } from './billing-cards.service';
import { InvoiceTimebankService } from './invoice-timebank.service';
import { loadBankHolidayDateSet } from './visit-reconciliations.service';
import {
  lateCancellationAmount,
  lateCancellationDescription,
  lateCancellationMinutes,
  lateCancellationPercent,
} from './invoice-late-cancellation.util';
import { isTimebankChargeableCancellation } from '../scheduled-jobs-housekeeping/visit-cancellation-policy.util';
import {
  agreedChargeAmount,
  agreedChargeClaimKey,
  agreedChargeCoversDay,
  agreedChargeLineDescription,
  agreedChargeOccurrences,
  isPercentageDiscount,
  percentageDiscountAmount,
} from './invoice-agreed-charges.util';
import { dayKeyInTimeZone } from '../common/utils/operational-day.util';
import { BillingRunsQueryDto } from './dto/billing-runs.dto';
import {
  buildInvoiceExportVisitRow,
  buildInvoiceRunCsv,
  buildInvoiceRunXlsx,
  invoiceRunExportFilename,
  type InvoiceRunExportModel,
} from './invoice-run-export.util';
import { formatOrganisationIsoDate } from '../common/utils/organisation-display-format.util';
import { serviceUserIdsInBranches } from './billing-location-scope.util';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import { ApprovalsService, hasPermission } from '../approvals/approvals.service';
import { APPROVAL_KIND_INFO } from '../approvals/approval-policy';
import type { ApprovalSnapshot } from '../approvals/approval-snapshot.util';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { BILLING_ORGANISATION_SCOPE_PERMISSION } from '../common/scope/organisation-scope-permissions';
import { operationalDayBounds, operationalTodayIso } from '../common/utils/operational-day.util';
import { OrganisationGeneralSettingsService } from '../organisation-general-settings/organisation-general-settings.service';
import {
  pickFundingLineForPeriod,
  resolveDirectBillTo,
  resolveInvoiceBillTo,
  type InvoiceBillTo,
} from './invoice-bill-to.util';
import {
  computeInvoiceDueDate,
  utcDateOnly,
} from './payment-terms.util';
import {
  claimForRun,
  claimsForRunLines,
  InvoiceRunClaimConflictException,
  loadChargedWeekCounts,
  nameConflictingRuns,
} from './invoice-run-claims.util';
import {
  CALCULABLE_INVOICE_RUN_STATUSES,
  INVOICE_RUN_CALCULATION_LEASE_MS,
  INVOICE_RUN_CALCULATION_RENEW_AFTER_MS,
  transitionInvoiceRun,
} from './invoice-run-state.util';

/** The calculation that currently holds a run (RP-25). */
type CalculationLease = {
  token: string;
  previousStatus: InvoiceRunStatus;
  /** Extends the lease while the calculation works; throws 409 if the lease was lost. */
  renew: () => Promise<void>;
};

/** Lease fields cleared when a calculation ends, whichever way. */
const CLEARED_CALCULATION_LEASE = {
  calculationToken: null,
  calculationStartedAt: null,
  calculationLeaseExpiresAt: null,
  calculationPreviousStatus: null,
} as const;

/** RP-29: the people a cadence run left out (InvoiceRun.cadenceExclusions). */
export type InvoiceRunCadenceExclusions = {
  runCadence: 'WEEKLY' | 'MONTHLY';
  count: number;
  serviceUsers: Array<{
    serviceUserId: string;
    name: string;
    serviceUserNumber: string | null;
    invoiceBillingFrequency: BillingFrequency;
    approvedVisits: number;
  }>;
};

/** RP-28: a stored charge share of a visit. */
type VisitChargeShareRow = Prisma.VisitChargeShareGetPayload<Record<string, never>>;

/** A client funding line with its funder, as invoicing reads it (RP-18). */
type InvoiceFundingLine = Prisma.ServiceUserFundingGetPayload<{
  include: { funder: { select: { id: true; name: true } } };
}>;
const fundingLineName = (line: InvoiceFundingLine) =>
  line.funder?.name ?? line.packageName ?? 'a funding line';

/**
 * Who pays a line, as shown: the funder; direct / family for a funding line with no funder; or, for
 * a line no funding covered on the visit's day (RP-18), "No funding on <day>" / "Funding unclear on
 * <day>", so it never reads as if the family pays.
 */
export function linePayerName(
  funderName: string | null | undefined,
  l: { funderId: string | null; serviceUserFundingId: string | null; exceptionMessage: string | null },
): string {
  if (l.funderId) return funderName ?? 'Unknown funder';
  if (!l.serviceUserFundingId && l.exceptionMessage) {
    const day = /\bon (\d{4}-\d{2}-\d{2})\b/.exec(l.exceptionMessage)?.[1];
    const unclear = /unclear/i.test(l.exceptionMessage);
    if (day) return unclear ? `Funding unclear on ${day}` : `No funding on ${day}`;
    return 'No funding in force';
  }
  return 'Direct / family';
}

/** RP-18: per `serviceUserId|funderId`, the funding lines a run's lines were billed to. */
function fundingLinesUsedOnRun(
  lines: Array<{ serviceUserId: string; funderId: string | null; serviceUserFundingId: string | null }>,
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const l of lines) {
    if (!l.serviceUserFundingId) continue;
    const key = billToKey(l.serviceUserId, l.funderId);
    out.set(key, (out.get(key) ?? new Set()).add(l.serviceUserFundingId));
  }
  return out;
}

/** Key of one payer share of a person's invoice: the funder, or `direct` for direct / family. */
const billToKey = (serviceUserId: string, funderId: string | null) =>
  `${serviceUserId}|${funderId ?? 'direct'}`;

/** Exact sum of line amounts (each line is stored to the penny). */
function sumLineAmounts(
  lines: Array<{ amount: Prisma.Decimal | Prisma.DecimalJsLike | number | string }>,
): Prisma.Decimal {
  return lines.reduce<Prisma.Decimal>(
    (sum, l) => sum.plus(new Prisma.Decimal(l.amount as Prisma.Decimal.Value).toDecimalPlaces(2)),
    new Prisma.Decimal(0),
  );
}

/** Interactive transaction that writes a calculated run (lines can number in the thousands). */
const CALCULATION_WRITE_TRANSACTION = { timeout: 120_000, maxWait: 15_000 };

/**
 * RP-22: a calculation that finds, when writing, that another run claimed some of its visits in
 * the meantime is worked out again (those visits are then left out). Bounded so two runs that keep
 * racing end in a 409 instead of looping.
 */
const CALCULATION_CLAIM_ATTEMPTS = 3;

const MUTABLE_STATUSES: InvoiceRunStatus[] = [...CALCULABLE_INVOICE_RUN_STATUSES];

/** RP-26: statuses in which a run's invoices may be emailed (issued once locked). */
const EMAILABLE_RUN_STATUSES: InvoiceRunStatus[] = [
  InvoiceRunStatus.LOCKED,
  InvoiceRunStatus.SENT,
  InvoiceRunStatus.PART_PAID,
  InvoiceRunStatus.PAID,
];

const INVOICE_ELIGIBLE_RECON: VisitReconciliationStatus[] = [
  VisitReconciliationStatus.APPROVED_FOR_INVOICE,
  VisitReconciliationStatus.APPROVED_FOR_BOTH,
];

/** Not decided for invoicing yet. */
const INVOICE_WAITING_RECON: VisitReconciliationStatus[] = [
  VisitReconciliationStatus.PENDING_REVIEW,
  VisitReconciliationStatus.REQUIRES_MANAGER_APPROVAL,
  VisitReconciliationStatus.APPROVED_FOR_PAY,
];

/** QBO-style display number from the global sequence (INV-1001, INV-1002, …). */
/** RP-34: the payer key of lines with no funder (direct / family payers). */
export const DIRECT_PAYER_KEY = 'direct';

/** RP-34: runs whose invoices have been issued (locked or later): their documents are fixed. */
const ISSUED_RUN_STATUSES: InvoiceRunStatus[] = [
  InvoiceRunStatus.LOCKED,
  InvoiceRunStatus.SENT,
  InvoiceRunStatus.PART_PAID,
  InvoiceRunStatus.PAID,
  InvoiceRunStatus.DISPUTED,
];

/**
 * RP-34: a person can have one invoice per payer on a run. Views keyed by person show every number
 * (council's and client's), in a fixed order.
 */
function joinInvoiceNumbers<T extends { invoiceNumber: string | null; payerKey?: string | null }>(docs: T[]): string | null {
  const numbered = docs.filter((d): d is T & { invoiceNumber: string } => Boolean(d.invoiceNumber));
  if (!numbered.length) return null; // a draft: numbered when the run is approved (BL-4)
  return numbered
    .sort((a, b) => Number((a.payerKey ?? '') === DIRECT_PAYER_KEY) - Number((b.payerKey ?? '') === DIRECT_PAYER_KEY) || a.invoiceNumber.localeCompare(b.invoiceNumber))
    .map((d) => d.invoiceNumber)
    .join(', ');
}

function groupDocs<T>(docs: T[], key: (d: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const d of docs) m.set(key(d), [...(m.get(key(d)) ?? []), d]);
  return m;
}

function formatInvoiceNumber(sequenceValue: number): string {
  return `INV-${sequenceValue}`;
}

/**
 * Infer invoice-run cadence from period span (matches BillingRunPeriodDialog).
 * Returns null for custom spans so calculate does not filter by SU cadence.
 */
function resolveInvoiceRunCadence(
  periodStart: Date,
  periodEnd: Date,
): 'WEEKLY' | 'MONTHLY' | null {
  const start = Date.UTC(
    periodStart.getUTCFullYear(),
    periodStart.getUTCMonth(),
    periodStart.getUTCDate(),
  );
  const end = Date.UTC(
    periodEnd.getUTCFullYear(),
    periodEnd.getUTCMonth(),
    periodEnd.getUTCDate(),
  );
  const days = Math.round((end - start) / 86_400_000) + 1;
  if (days >= 6 && days <= 8) return 'WEEKLY';
  if (days >= 28 && days <= 31) return 'MONTHLY';
  return null;
}

export type InvoiceRunRow = {
  id: string;
  period: string;
  periodStart: string;
  periodEnd: string;
  status: InvoiceRunStatus;
  serviceUsers: number;
  funders: number;
  netTotal: string;
  exceptions: number;
  exportStatus: BillingRunExportStatus;
  /** Per–service-user invoices on the run that are fully paid. */
  invoicesPaid: number;
  /** Per–service-user invoices with no payment yet. */
  invoicesUnpaid: number;
  /** Per–service-user invoices with some but not all payment. */
  invoicesPartPaid: number;
  /** Sum of payment allocations on the run. */
  paidAmount: string;
  paidAmountValue: number;
  createdAt?: string | null;
  createdById?: string | null;
  createdByName?: string | null;
  approvedById?: string | null;
  approvedByName?: string | null;
  lockedById?: string | null;
  lockedByName?: string | null;
  sentById?: string | null;
  sentByName?: string | null;
  /** QBO-style invoice document numbers on the run (one per service user). */
  invoiceNumbers?: string[];
  /** RP-25: why the last calculation did not finish (null after a successful calculation). */
  lastCalculationError?: string | null;
  lastCalculationErrorAt?: string | null;
  /** RP-25: while CALCULATING, when the calculation's lease runs out. */
  calculationLeaseExpiresAt?: string | null;
  /**
   * RP-40: set when the list was filtered to one branch. The figures (people, payers, total,
   * exceptions, invoices and paid) are then that branch's share of the run, not the whole run.
   */
  branchLocationId?: string | null;
};

/** RP-40: the branch a run list is narrowed to, and the people (home or assigned) of that branch. */
type RunListBranch = { locationId: string; serviceUserIds: Set<string> };

@Injectable()
export class InvoiceRunsService implements OnModuleInit {
  private readonly logger = new Logger(InvoiceRunsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly orgSettings: OrganisationGeneralSettingsService,
    private readonly chargeCards: ChargeCardsService,
    private readonly invoiceTimebank: InvoiceTimebankService,
    private readonly orgScope: OrgScopeService,
    private readonly approvals: ApprovalsService,
  ) {}

  /** RP-37: registers this service's approval handler with the maker / checker mechanism. */
  onModuleInit() {
    this.registerApprovalHandler();
  }

  /**
   * RP-40: a branch-limited user without `billing.scope.organisation` must name one of their own
   * branches for a cross-person billing view (the route's `branchList` rule says the same). The
   * branch is no longer an optional client filter that decides what is visible: for such users it is
   * required and checked; for organisation-wide users it is a view filter.
   */
  private assertBillingBranchFilter(locationId: string | undefined, actor: RequestUser | undefined): void {
    if (!actor) return;
    const scope = this.orgScope.fromRequestUser(actor);
    if (this.orgScope.hasOrganisationAccess(scope, [BILLING_ORGANISATION_SCOPE_PERMISSION])) return;
    if (!locationId?.trim()) {
      throw new ForbiddenException('Choose one of your branches: your access is limited to your own branches.');
    }
    this.orgScope.assertLocationAccess(scope, locationId.trim());
  }

  /** RP-40: the branch a run list is narrowed to (checked), with that branch's people. */
  private async resolveRunListBranch(
    locationId: string | undefined,
    actor: RequestUser | undefined,
  ): Promise<RunListBranch | null> {
    this.assertBillingBranchFilter(locationId, actor);
    const requested = locationId?.trim() || undefined;
    if (!requested) return null;
    const ids = await serviceUserIdsInBranches(this.prisma, [requested]);
    return { locationId: requested, serviceUserIds: new Set(ids) };
  }

  /**
   * Invoice runs cover every branch. Filtered to a branch (always, for a branch-limited user without
   * organisation billing scope), each row shows that branch's share of the run.
   */
  async list(query?: BillingRunsQueryDto, actor?: RequestUser) {
    const branch = await this.resolveRunListBranch(query?.locationId, actor);
    const where: Prisma.InvoiceRunWhereInput = {};
    if (branch) {
      const suIds = [...branch.serviceUserIds];
      where.OR = [
        { lines: { none: {} } },
        ...(suIds.length
          ? [{ lines: { some: { serviceUserId: { in: suIds } } } }]
          : []),
      ];
    }
    const rows = await this.prisma.invoiceRun.findMany({
      where,
      orderBy: [{ periodEnd: 'desc' }, { createdAt: 'desc' }],
      include: {
        lines: {
          select: {
            serviceUserId: true,
            funderId: true,
            amount: true,
            exceptionMessage: true,
          },
        },
        paymentAllocations: {
          select: {
            amount: true,
            payment: {
              select: { serviceUserId: true, funderId: true },
            },
          },
        },
        documents: {
          select: { invoiceNumber: true, serviceUserId: true },
          orderBy: { sequenceValue: 'asc' },
        },
      },
    });
    const actorIds = [
      ...new Set(
        rows
          .flatMap((r) => [
            r.createdById,
            r.approvedById,
            r.lockedById,
            r.sentById,
          ])
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const actorMap = await this.loadUserNameMap(actorIds);
    return {
      data: rows.map((r) => {
        const paymentStats = this.computeListPaymentStats(
          r.lines,
          r.paymentAllocations,
          branch?.serviceUserIds,
        );
        const documents = branch
          ? r.documents.filter((d) => branch.serviceUserIds.has(d.serviceUserId))
          : r.documents;
        const docNumbers = documents.flatMap((d) => d.invoiceNumber ?? []);
        const invoiceNumbers =
          docNumbers.length > 0
            ? docNumbers
            : r.invoiceNumber && !branch && !MUTABLE_STATUSES.includes(r.status)
              ? [r.invoiceNumber]
              : [];
        const mapped = this.mapRow(r, paymentStats, actorMap, invoiceNumbers);
        return branch ? this.branchShareOfRow(mapped, r.lines, branch) : mapped;
      }),
    };
  }

  async getSummary(locationId?: string, actor?: RequestUser) {
    this.assertBillingBranchFilter(locationId, actor);
    const where: Prisma.InvoiceRunWhereInput = {
      status: {
        in: [
          InvoiceRunStatus.DRAFT,
          InvoiceRunStatus.CALCULATING,
          InvoiceRunStatus.EXCEPTION_FOUND,
          InvoiceRunStatus.READY_FOR_REVIEW,
        ],
      },
    };
    if (locationId) {
      const suIds = await serviceUserIdsInBranches(this.prisma, [locationId]);
      where.OR = [
        { lines: { none: {} } },
        ...(suIds.length
          ? [{ lines: { some: { serviceUserId: { in: suIds } } } }]
          : []),
      ];
    }
    const drafts = await this.prisma.invoiceRun.count({ where });
    return { data: { invoiceDrafts: drafts } };
  }

  /**
   * Invoice history for one service user — runs that include their lines,
   * with funder rollups and ready-to-invoice visit count.
   */
  async getForServiceUser(serviceUserId: string, actor?: RequestUser) {
    // RP-40: per-person invoices follow the person's branch (the route declares the same rule).
    if (actor) {
      await this.orgScope.assertServiceUserInScope(this.orgScope.fromRequestUser(actor), serviceUserId);
    }
    const serviceUser = await this.prisma.serviceUser.findFirst({
      where: { id: serviceUserId, deletedAt: null },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        preferredName: true,
        serviceUserNumber: true,
        address: {
          select: {
            addressLine1: true,
            addressLine2: true,
            postcode: true,
          },
        },
      },
    });
    if (!serviceUser) throw new NotFoundException('Service user not found');

    const address = [
      serviceUser.address?.addressLine1,
      serviceUser.address?.addressLine2,
      serviceUser.address?.postcode,
    ]
      .filter(Boolean)
      .join(', ')
      .trim();
    const serviceUserName =
      serviceUser.preferredName?.trim() ||
      `${serviceUser.firstName} ${serviceUser.lastName}`.trim();

    const lines = await this.prisma.invoiceRunLine.findMany({
      where: { serviceUserId },
      include: {
        invoiceRun: true,
        // Late cancellation lines have no visit reconciliation: their times come from the visit.
        scheduledJobCancellation: {
          select: {
            noticeHours: true,
            chargePercent: true,
            suggestedChargePercent: true,
            scheduledJob: {
              select: { jobName: true, scheduledStartDateTime: true, scheduledEndDateTime: true },
            },
          },
        },
      },
      orderBy: [{ createdAt: 'desc' }],
      take: 500,
    });

    const funderIds = [
      ...new Set(
        lines.map((l) => l.funderId).filter((id): id is string => Boolean(id)),
      ),
    ];
    const reconIds = [
      ...new Set(lines.map((l) => l.visitReconciliationId).filter((v): v is string => Boolean(v))),
    ];
    const [funders, recons, timeZone] = await Promise.all([
      funderIds.length
        ? this.prisma.funder.findMany({
            where: { id: { in: funderIds } },
            select: { id: true, name: true, code: true },
          })
        : Promise.resolve([]),
      reconIds.length
        ? this.prisma.visitReconciliation.findMany({
            where: { id: { in: reconIds } },
            select: {
              id: true,
              visitRef: true,
              employeeId: true,
              scheduledVisitId: true,
              plannedStartDateTime: true,
              plannedEndDateTime: true,
              actualStartDateTime: true,
              actualEndDateTime: true,
            },
          })
        : Promise.resolve([]),
      this.orgSettings.getOperationalTimezone(),
    ]);
    const funderMap = new Map(funders.map((f) => [f.id, f]));
    const reconMap = new Map(recons.map((r) => [r.id, r]));

    const employeeIds = [
      ...new Set(
        recons
          .map((r) => r.employeeId)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const scheduledVisitIds = [
      ...new Set(recons.map((r) => r.scheduledVisitId).filter(Boolean)),
    ];
    const [employees, scheduledVisits] = await Promise.all([
      employeeIds.length
        ? this.prisma.employee.findMany({
            where: { id: { in: employeeIds } },
            select: {
              id: true,
              personalDetail: {
                select: { firstName: true, lastName: true },
              },
            },
          })
        : Promise.resolve([]),
      scheduledVisitIds.length
        ? this.prisma.scheduledVisit.findMany({
            where: { id: { in: scheduledVisitIds } },
            select: {
              id: true,
              visitName: true,
              visitPlanSlot: {
                select: {
                  slotCode: true,
                  medicationRoundCode: true,
                },
              },
            },
          })
        : Promise.resolve([]),
    ]);
    const empMap = new Map(
      employees.map((e) => {
        const name = [e.personalDetail?.firstName, e.personalDetail?.lastName]
          .filter(Boolean)
          .join(' ')
          .trim();
        return [e.id, name] as const;
      }),
    );
    const visitSlotMap = new Map(
      scheduledVisits.map((v) => {
        const slot =
          v.visitName?.trim() ||
          v.visitPlanSlot?.medicationRoundCode?.trim() ||
          v.visitPlanSlot?.slotCode?.trim() ||
          '';
        return [v.id, slot] as const;
      }),
    );

    const byRun = new Map<
      string,
      {
        run: (typeof lines)[number]['invoiceRun'];
        lines: typeof lines;
      }
    >();
    for (const line of lines) {
      const existing = byRun.get(line.invoiceRunId);
      if (existing) existing.lines.push(line);
      else
        byRun.set(line.invoiceRunId, { run: line.invoiceRun, lines: [line] });
    }

    // Funder payments recorded against each run (paid vs the run's net total).
    const paymentsByRun = await this.prisma.paymentAllocation.groupBy({
      by: ['invoiceRunId'],
      where: { invoiceRunId: { in: [...byRun.keys()] } },
      _sum: { amount: true },
    });
    const paidByRun = new Map(
      paymentsByRun.map((p) => [p.invoiceRunId, Number(p._sum.amount ?? 0)]),
    );

    const runIdsForDocs = [...byRun.keys()];
    if (runIdsForDocs.length) {
      await this.prisma.$transaction(async (tx) => {
        for (const runId of runIdsForDocs) {
          await this.syncInvoiceDocuments(tx, runId, [serviceUserId]);
        }
      });
    }
    const suInvoiceDocs = runIdsForDocs.length
      ? await this.prisma.invoiceDocument.findMany({
          where: {
            invoiceRunId: { in: runIdsForDocs },
            serviceUserId,
          },
          select: {
            invoiceRunId: true,
            invoiceNumber: true,
            payerKey: true,
            dueDate: true,
            invoiceDate: true,
            paymentTerms: true,
            lastSentAt: true,
          },
          orderBy: { dueDate: 'desc' },
        })
      : [];
    const invoiceNumberByRun = new Map(
      [...groupDocs(suInvoiceDocs, (d) => d.invoiceRunId)].map(([runId, docs]) => [runId, joinInvoiceNumbers(docs)]),
    );
    const dueMetaByRun = new Map(
      suInvoiceDocs.map((d) => [
        d.invoiceRunId,
        {
          dueDate: d.dueDate?.toISOString().slice(0, 10) ?? null,
          invoiceDate: d.invoiceDate?.toISOString().slice(0, 10) ?? null,
          paymentTerms: d.paymentTerms ?? null,
          sentAt: d.lastSentAt?.toISOString() ?? null,
        },
      ]),
    );

    // Per-funder paid: each payment carries the funder that sent it, so attribute
    // allocations to (run, funder) to show how much each funder has settled.
    const runFunderAllocations = await this.prisma.paymentAllocation.findMany({
      where: { invoiceRunId: { in: runIdsForDocs } },
      select: {
        invoiceRunId: true,
        amount: true,
        payment: { select: { funderId: true, serviceUserId: true } },
      },
    });

    const runs = [...byRun.values()]
      .sort((a, b) => b.run.periodEnd.getTime() - a.run.periodEnd.getTime())
      .map(({ run, lines: runLines }) => {
        const mappedLines = runLines.map((l) => {
          const funder = l.funderId ? funderMap.get(l.funderId) : null;
          const recon = l.visitReconciliationId ? reconMap.get(l.visitReconciliationId) : undefined;
          const cancelledJob = l.scheduledJobCancellation?.scheduledJob ?? null;
          const visitDetails = cancelledJob
            ? buildInvoiceExportVisitRow({
                visitRef: l.visitRef ?? cancelledJob.jobName,
                plannedStart: cancelledJob.scheduledStartDateTime,
                plannedEnd: cancelledJob.scheduledEndDateTime,
                actualStart: null,
                actualEnd: null,
                slot: '',
                serviceUserName,
                carerName: '',
                address,
                funderName: linePayerName(funder?.name, l),
                amountValue: Number(l.amount),
                paidValue: 0,
                outstandingValue: 0,
                timeZone,
              })
            : recon
            ? buildInvoiceExportVisitRow({
                visitRef: recon.visitRef || l.visitRef,
                plannedStart: recon.plannedStartDateTime,
                plannedEnd: recon.plannedEndDateTime,
                actualStart: recon.actualStartDateTime,
                actualEnd: recon.actualEndDateTime,
                slot: visitSlotMap.get(recon.scheduledVisitId) ?? '',
                serviceUserName,
                carerName: recon.employeeId
                  ? (empMap.get(recon.employeeId) ?? '')
                  : '',
                address,
                funderName: linePayerName(funder?.name, l),
                amountValue: Number(l.amount),
                paidValue: 0,
                outstandingValue: 0,
                timeZone,
              })
            : null;
          return {
            id: l.id,
            lineType: l.lineType,
            cancellationNoticeHours: l.scheduledJobCancellation?.noticeHours ?? null,
            cancellationChargePercent: l.scheduledJobCancellation
              ? lateCancellationPercent(
                  l.scheduledJobCancellation.chargePercent,
                  l.scheduledJobCancellation.suggestedChargePercent,
                )
              : null,
            visitRef: l.visitRef ?? visitDetails?.visitRef ?? null,
            serviceUserId: l.serviceUserId,
            serviceUserName,
            serviceUserNumber: serviceUser.serviceUserNumber,
            funderId: l.funderId,
            funderName: linePayerName(funder?.name, l),
            funderCode: funder?.code ?? null,
            description: l.description,
            minutes: l.minutes,
            splitPercent:
              l.splitPercent != null ? Number(l.splitPercent) : null,
            amount: formatMoney(Number(l.amount)),
            amountValue: Number(l.amount),
            exceptionMessage: l.exceptionMessage,
            date: visitDetails?.date ?? null,
            slot: visitDetails?.slot || null,
            carerName: visitDetails?.carerName || null,
            plannedStart: visitDetails?.plannedStart || null,
            plannedEnd: visitDetails?.plannedEnd || null,
            actualStart: visitDetails?.actualStart || null,
            actualEnd: visitDetails?.actualEnd || null,
            plannedDuration: visitDetails?.plannedDuration || null,
            actualDuration: visitDetails?.actualDuration || null,
            durationVariance: visitDetails?.durationVariance || null,
            address: visitDetails?.address || address || null,
          };
        });
        const baseSummaries = this.buildFunderSummaries(mappedLines);
        const paidForSu = new Map<string, number>();
        let unscopedPaid = 0;
        let directToThisSu = 0;
        for (const a of runFunderAllocations.filter(
          (row) => row.invoiceRunId === run.id,
        )) {
          const amount = Number(a.amount);
          const paymentSuId = a.payment?.serviceUserId ?? null;
          // Payments tagged to another service user do not count here.
          if (paymentSuId && paymentSuId !== serviceUser.id) continue;
          if (paymentSuId === serviceUser.id) {
            directToThisSu += amount;
            const key = a.payment?.funderId ?? '__direct__';
            if (baseSummaries.some((fs) => (fs.funderId ?? '__direct__') === key)) {
              paidForSu.set(key, (paidForSu.get(key) ?? 0) + amount);
            } else {
              unscopedPaid += amount;
            }
            continue;
          }
          const key = a.payment?.funderId ?? '__direct__';
          if (key === '__direct__') {
            unscopedPaid += amount;
            continue;
          }
          if (baseSummaries.some((fs) => fs.funderId === key)) {
            paidForSu.set(key, (paidForSu.get(key) ?? 0) + amount);
          }
        }
        if (unscopedPaid > 0) {
          paidForSu.set(
            '__direct__',
            (paidForSu.get('__direct__') ?? 0) + unscopedPaid,
          );
        }
        const attributedPaid = this.attributePaidToFunders(
          baseSummaries.map((fs) => ({
            funderId: fs.funderId,
            subtotalValue: fs.subtotalValue,
          })),
          paidForSu,
        );
        const funderSummaries = baseSummaries.map((fs) => {
          const key = fs.funderId ?? '__direct__';
          const paidF = attributedPaid.get(key) ?? 0;
          const outstandingF = Math.max(
            0,
            Math.round((fs.subtotalValue - paidF) * 100) / 100,
          );
          const fsStatus: 'UNPAID' | 'PART_PAID' | 'PAID' =
            paidF <= 0
              ? 'UNPAID'
              : outstandingF <= 0.001
                ? 'PAID'
                : 'PART_PAID';
          return {
            ...fs,
            paid: formatMoney(paidF),
            paidValue: paidF,
            outstanding: formatMoney(outstandingF),
            outstandingValue: outstandingF,
            paymentStatus: fsStatus,
          };
        });
        const subtotal = mappedLines.reduce((sum, l) => sum + l.amountValue, 0);
        const exceptionCount = mappedLines.filter(
          (l) => l.exceptionMessage,
        ).length;
        const sent =
          run.status === InvoiceRunStatus.SENT ||
          run.status === InvoiceRunStatus.PART_PAID ||
          run.status === InvoiceRunStatus.PAID ||
          run.exportStatus === BillingRunExportStatus.SENT;
        const runNetTotal = Number(run.netTotal ?? 0);
        const paidFromFunders = funderSummaries.reduce(
          (s, f) => s + f.paidValue,
          0,
        );
        const paid = Math.min(
          Math.round(
            Math.max(paidFromFunders, Math.min(directToThisSu, subtotal)) * 100,
          ) / 100,
          Math.round(subtotal * 100) / 100,
        );
        const outstanding = Math.max(
          0,
          Math.round((subtotal - paid) * 100) / 100,
        );
        const paymentStatus: 'UNPAID' | 'PART_PAID' | 'PAID' =
          paid <= 0 ? 'UNPAID' : outstanding <= 0.001 ? 'PAID' : 'PART_PAID';
        const dueMeta = dueMetaByRun.get(run.id);
        return {
          id: run.id,
          period: run.periodLabel,
          periodStart: run.periodStart.toISOString().slice(0, 10),
          periodEnd: run.periodEnd.toISOString().slice(0, 10),
          status: run.status,
          exportStatus: run.exportStatus,
          sentAt: dueMeta?.sentAt ?? run.sentAt?.toISOString() ?? null,
          lockedAt: run.lockedAt?.toISOString() ?? null,
          invoiceNumber: invoiceNumberByRun.get(run.id) ?? null,
          dueDate: dueMeta?.dueDate ?? null,
          invoiceDate: dueMeta?.invoiceDate ?? null,
          paymentTerms: dueMeta?.paymentTerms ?? null,
          lineCount: mappedLines.length,
          subtotal: formatMoney(subtotal),
          subtotalValue: Math.round(subtotal * 100) / 100,
          exceptions: exceptionCount,
          funders: funderSummaries.length,
          funderSummaries,
          lines: mappedLines,
          runNetTotal: formatMoney(runNetTotal),
          runNetTotalValue: Math.round(runNetTotal * 100) / 100,
          paid: formatMoney(paid),
          paidValue: paid,
          outstanding: formatMoney(outstanding),
          outstandingValue: outstanding,
          paymentStatus,
          sent,
          canSend:
            run.status === InvoiceRunStatus.APPROVED ||
            run.status === InvoiceRunStatus.LOCKED ||
            run.status === InvoiceRunStatus.SENT ||
            run.status === InvoiceRunStatus.PART_PAID ||
            run.status === InvoiceRunStatus.PAID,
        };
      });

    const readyToInvoiceCount = await this.prisma.visitReconciliation.count({
      where: {
        serviceUserId,
        includedInInvoiceRunId: null,
        status: { in: INVOICE_ELIGIBLE_RECON },
      },
    });

    const invoicedStatuses: InvoiceRunStatus[] = [
      InvoiceRunStatus.DRAFT,
      InvoiceRunStatus.READY_FOR_REVIEW,
      InvoiceRunStatus.EXCEPTION_FOUND,
      InvoiceRunStatus.APPROVED,
      InvoiceRunStatus.LOCKED,
      InvoiceRunStatus.SENT,
      InvoiceRunStatus.PART_PAID,
      InvoiceRunStatus.PAID,
    ];
    const totalInvoiced = runs
      .filter((r) => invoicedStatuses.includes(r.status) && r.subtotalValue > 0)
      .reduce((sum, r) => sum + r.subtotalValue, 0);
    const totalPaid = runs
      .filter((r) => r.subtotalValue > 0)
      .reduce((sum, r) => sum + r.paidValue, 0);
    const openBalance = runs
      .filter((r) => r.subtotalValue > 0)
      .reduce((sum, r) => sum + r.outstandingValue, 0);

    return {
      data: {
        serviceUserId,
        serviceUserName:
          serviceUser.preferredName?.trim() ||
          `${serviceUser.firstName} ${serviceUser.lastName}`.trim(),
        serviceUserNumber: serviceUser.serviceUserNumber,
        readyToInvoiceCount,
        totalInvoiced: formatMoney(totalInvoiced),
        totalInvoicedValue: Math.round(totalInvoiced * 100) / 100,
        totalPaid: formatMoney(totalPaid),
        totalPaidValue: Math.round(totalPaid * 100) / 100,
        openBalance: formatMoney(openBalance),
        openBalanceValue: Math.round(openBalance * 100) / 100,
        runCount: runs.length,
        runs,
      },
    };
  }

  /**
   * Per-service-user invoice status across every invoice run (period). For each service user
   * it returns how many invoices they have, how many are sent vs still outstanding, and a
   * month-by-month breakdown. Optional `month` (YYYY-MM) filters to a single billing period.
   */
  async getServiceUserInvoicesOverview(params: {
    month?: string;
    locationId?: string;
  } = {}, actor?: RequestUser) {
    this.assertBillingBranchFilter(params.locationId, actor);
    const runWhere: Prisma.InvoiceRunWhereInput = {};
    if (params.month && /^\d{4}-\d{2}$/.test(params.month)) {
      const [year, month] = params.month.split('-').map(Number);
      runWhere.periodStart = {
        gte: new Date(Date.UTC(year, month - 1, 1)),
        lt: new Date(Date.UTC(year, month, 1)),
      };
    }

    const locationSuIds = params.locationId
      ? await serviceUserIdsInBranches(this.prisma, [params.locationId])
      : undefined;
    if (params.locationId && locationSuIds && !locationSuIds.length) {
      return { data: { months: [], serviceUsers: [] } };
    }

    const runs = await this.prisma.invoiceRun.findMany({
      where: runWhere,
      select: {
        id: true,
        periodLabel: true,
        periodStart: true,
        periodEnd: true,
        status: true,
        exportStatus: true,
        sentAt: true,
        netTotal: true,
      },
      orderBy: { periodStart: 'desc' },
    });

    const months = [
      ...new Set(runs.map((r) => r.periodStart.toISOString().slice(0, 7))),
    ].sort((a, b) => b.localeCompare(a));

    if (!runs.length) {
      return { data: { months, serviceUsers: [] } };
    }

    const runMap = new Map(runs.map((r) => [r.id, r]));
    const runIds = runs.map((r) => r.id);
    const lineScope: Prisma.InvoiceRunLineWhereInput = {
      invoiceRunId: { in: runIds },
      ...(locationSuIds ? { serviceUserId: { in: locationSuIds } } : {}),
    };

    // Per-funder invoiced amount for each (service user, run) — the funder split of the invoice.
    const funderGrouped = await this.prisma.invoiceRunLine.groupBy({
      by: ['serviceUserId', 'invoiceRunId', 'funderId'],
      where: lineScope,
      _sum: { amount: true },
    });

    // Per-funder paid: allocations are recorded against a run, and each payment carries the
    // funder that sent it. Attribute paid amounts to (run, funder) so we can show who has paid.
    const funderAllocations = await this.prisma.paymentAllocation.findMany({
      where: { invoiceRunId: { in: runIds } },
      select: {
        invoiceRunId: true,
        amount: true,
        payment: { select: { funderId: true, serviceUserId: true } },
      },
    });
    const runFunderKey = (runId: string, funderId: string | null) =>
      `${runId}::${funderId ?? '__direct__'}`;
    const paidByRunFunder = new Map<string, number>();
    /** `${runId}::${serviceUserId}::${funderId}` — funder-tagged payments for one SU */
    const paidByRunSuFunder = new Map<string, number>();
    /** `${runId}::${serviceUserId}` — SU-tagged payments with no funder (whole invoice) */
    const paidByRunSuOrphan = new Map<string, number>();
    for (const a of funderAllocations) {
      const amount = Number(a.amount);
      const suId = a.payment?.serviceUserId ?? null;
      const funderId = a.payment?.funderId ?? null;
      if (suId) {
        if (funderId) {
          const key = `${a.invoiceRunId}::${suId}::${funderId}`;
          paidByRunSuFunder.set(key, (paidByRunSuFunder.get(key) ?? 0) + amount);
        } else {
          const key = `${a.invoiceRunId}::${suId}`;
          paidByRunSuOrphan.set(
            key,
            (paidByRunSuOrphan.get(key) ?? 0) + amount,
          );
        }
      } else {
        const key = runFunderKey(a.invoiceRunId, funderId);
        paidByRunFunder.set(key, (paidByRunFunder.get(key) ?? 0) + amount);
      }
    }

    const overviewFunderIds = [
      ...new Set(
        funderGrouped
          .map((f) => f.funderId)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const overviewFunders = overviewFunderIds.length
      ? await this.prisma.funder.findMany({
          where: { id: { in: overviewFunderIds } },
          select: { id: true, name: true },
        })
      : [];
    const funderNameMap = new Map(overviewFunders.map((f) => [f.id, f.name]));

    const invoiceDocs = await this.prisma.invoiceDocument.findMany({
      where: {
        invoiceRunId: { in: runIds },
        ...(locationSuIds ? { serviceUserId: { in: locationSuIds } } : {}),
      },
      select: {
        invoiceRunId: true,
        serviceUserId: true,
        invoiceNumber: true,
        payerKey: true,
        dueDate: true,
        invoiceDate: true,
        paymentTerms: true,
      },
      orderBy: { dueDate: 'desc' },
    });
    const invoiceNumberByRunSu = new Map(
      [...groupDocs(invoiceDocs, (d) => `${d.invoiceRunId}::${d.serviceUserId}`)].map(([k, docs]) => [k, joinInvoiceNumbers(docs)]),
    );
    const dueMetaByRunSu = new Map(
      invoiceDocs.map((d) => [
        `${d.invoiceRunId}::${d.serviceUserId}`,
        {
          dueDate: d.dueDate?.toISOString().slice(0, 10) ?? null,
          invoiceDate: d.invoiceDate?.toISOString().slice(0, 10) ?? null,
          paymentTerms: d.paymentTerms ?? null,
        },
      ]),
    );

    const grouped = await this.prisma.invoiceRunLine.groupBy({
      by: ['serviceUserId', 'invoiceRunId'],
      where: lineScope,
      _sum: { amount: true },
      _count: { _all: true },
    });

    const serviceUserIds = [...new Set(grouped.map((g) => g.serviceUserId))];
    const serviceUserRows = serviceUserIds.length
      ? await this.prisma.serviceUser.findMany({
          where: { id: { in: serviceUserIds } },
          select: {
            id: true,
            firstName: true,
            lastName: true,
            preferredName: true,
            serviceUserNumber: true,
          },
        })
      : [];
    const suMap = new Map(serviceUserRows.map((s) => [s.id, s]));
    const suName = (id: string) => {
      const su = suMap.get(id);
      if (!su) return 'Unknown service user';
      return (
        su.preferredName?.trim() || `${su.firstName} ${su.lastName}`.trim()
      );
    };

    const sentStatuses: InvoiceRunStatus[] = [
      InvoiceRunStatus.SENT,
      InvoiceRunStatus.PART_PAID,
      InvoiceRunStatus.PAID,
    ];
    const isSent = (run: (typeof runs)[number]) =>
      sentStatuses.includes(run.status) ||
      run.exportStatus === BillingRunExportStatus.SENT;

    type MonthRow = {
      runId: string;
      period: string;
      periodStart: string;
      periodEnd: string;
      status: InvoiceRunStatus;
      exportStatus: BillingRunExportStatus;
      sent: boolean;
      sentAt: string | null;
      /** QBO-style sequential number, e.g. INV-1001 */
      invoiceNumber: string | null;
      dueDate: string | null;
      invoiceDate: string | null;
      paymentTerms: string | null;
      lineCount: number;
      subtotal: string;
      subtotalValue: number;
      /** Run-level funder payment status (the whole invoice run is what the funder pays). */
      runNetTotal: string;
      runNetTotalValue: number;
      paid: string;
      paidValue: number;
      outstanding: string;
      outstandingValue: number;
      paymentStatus: 'UNPAID' | 'PART_PAID' | 'PAID';
      canRecordPayment: boolean;
      serviceUserId?: string;
      /** Per-funder split of this invoice — who is invoiced, and how much each has paid. */
      funders: {
        funderId: string | null;
        funderName: string;
        invoiced: string;
        invoicedValue: number;
        paid: string;
        paidValue: number;
        outstanding: string;
        outstandingValue: number;
        paymentStatus: 'UNPAID' | 'PART_PAID' | 'PAID';
      }[];
    };
    type SuRow = {
      serviceUserId: string;
      serviceUserName: string;
      serviceUserNumber: string | null;
      invoiceCount: number;
      sentCount: number;
      pendingCount: number;
      totalInvoiced: string;
      totalInvoicedValue: number;
      lastPeriodEnd: string | null;
      months: MonthRow[];
    };

    const bySu = new Map<string, SuRow>();
    for (const g of grouped) {
      const run = runMap.get(g.invoiceRunId);
      if (!run) continue;
      const amount = Number(g._sum.amount ?? 0);
      const sent = isSent(run);
      const runNetTotal = Number(run.netTotal ?? 0);
      let row = bySu.get(g.serviceUserId);
      if (!row) {
        row = {
          serviceUserId: g.serviceUserId,
          serviceUserName: suName(g.serviceUserId),
          serviceUserNumber:
            suMap.get(g.serviceUserId)?.serviceUserNumber ?? null,
          invoiceCount: 0,
          sentCount: 0,
          pendingCount: 0,
          totalInvoiced: formatMoney(0),
          totalInvoicedValue: 0,
          lastPeriodEnd: null,
          months: [],
        };
        bySu.set(g.serviceUserId, row);
      }
      row.invoiceCount += 1;
      if (sent) row.sentCount += 1;
      else row.pendingCount += 1;
      row.totalInvoicedValue += amount;

      const funders = funderGrouped
        .filter(
          (f) =>
            f.serviceUserId === g.serviceUserId &&
            f.invoiceRunId === g.invoiceRunId,
        )
        .map((f) => {
          const invoiced = Math.round(Number(f._sum.amount ?? 0) * 100) / 100;
          const taggedPaid =
            f.funderId != null
              ? Math.round(
                  (paidByRunSuFunder.get(
                    `${run.id}::${g.serviceUserId}::${f.funderId}`,
                  ) ?? 0) * 100,
                ) / 100
              : 0;
          const unscopedFunderPaid =
            Math.round(
              (paidByRunFunder.get(runFunderKey(run.id, f.funderId)) ?? 0) * 100,
            ) / 100;
          // Whole-invoice SU payments (no funder): share across this SU's funders by invoiced.
          const suOrphan =
            Math.round(
              (paidByRunSuOrphan.get(`${run.id}::${g.serviceUserId}`) ?? 0) *
                100,
            ) / 100;
          const suInvoicedTotal = Math.round(amount * 100) / 100;
          const orphanShare =
            suInvoicedTotal > 0.001
              ? Math.round(((invoiced / suInvoicedTotal) * suOrphan) * 100) / 100
              : 0;
          const paidF = Math.min(
            invoiced,
            taggedPaid + unscopedFunderPaid + orphanShare,
          );
          const outstandingF = Math.max(
            0,
            Math.round((invoiced - paidF) * 100) / 100,
          );
          const funderPaymentStatus: 'UNPAID' | 'PART_PAID' | 'PAID' =
            paidF <= 0 ? 'UNPAID' : outstandingF <= 0.001 ? 'PAID' : 'PART_PAID';
          return {
            funderId: f.funderId,
            funderName: f.funderId
              ? (funderNameMap.get(f.funderId) ?? 'Unknown funder')
              : 'Direct / family',
            invoiced: formatMoney(invoiced),
            invoicedValue: invoiced,
            paid: formatMoney(paidF),
            paidValue: paidF,
            outstanding: formatMoney(outstandingF),
            outstandingValue: outstandingF,
            paymentStatus: funderPaymentStatus,
          };
        })
        .sort((a, b) => b.invoicedValue - a.invoicedValue);

      const suPaidTagged = Math.round(
        [...paidByRunSuFunder.entries()]
          .filter(([k]) => k.startsWith(`${run.id}::${g.serviceUserId}::`))
          .reduce((s, [, v]) => s + v, 0) * 100,
      ) / 100;
      const suPaidOrphan =
        Math.round(
          (paidByRunSuOrphan.get(`${run.id}::${g.serviceUserId}`) ?? 0) * 100,
        ) / 100;
      const paidFromFunders = funders.reduce((s, f) => s + f.paidValue, 0);
      const suPaid = Math.min(
        Math.round(amount * 100) / 100,
        Math.max(
          paidFromFunders,
          Math.min(suPaidTagged + suPaidOrphan, amount),
        ),
      );
      const suOutstanding = Math.max(
        0,
        Math.round((amount - suPaid) * 100) / 100,
      );
      const suPaymentStatus: 'UNPAID' | 'PART_PAID' | 'PAID' =
        suPaid <= 0 ? 'UNPAID' : suOutstanding <= 0.001 ? 'PAID' : 'PART_PAID';
      const receivable =
        run.status === InvoiceRunStatus.APPROVED ||
        run.status === InvoiceRunStatus.LOCKED ||
        run.status === InvoiceRunStatus.SENT ||
        run.status === InvoiceRunStatus.PART_PAID;

      row.months.push({
        runId: run.id,
        period: run.periodLabel,
        periodStart: run.periodStart.toISOString().slice(0, 10),
        periodEnd: run.periodEnd.toISOString().slice(0, 10),
        status: run.status,
        exportStatus: run.exportStatus,
        sent,
        sentAt: run.sentAt?.toISOString() ?? null,
        invoiceNumber:
          invoiceNumberByRunSu.get(`${run.id}::${g.serviceUserId}`) ?? null,
        dueDate:
          dueMetaByRunSu.get(`${run.id}::${g.serviceUserId}`)?.dueDate ?? null,
        invoiceDate:
          dueMetaByRunSu.get(`${run.id}::${g.serviceUserId}`)?.invoiceDate ??
          null,
        paymentTerms:
          dueMetaByRunSu.get(`${run.id}::${g.serviceUserId}`)?.paymentTerms ??
          null,
        lineCount: g._count._all,
        subtotal: formatMoney(amount),
        subtotalValue: Math.round(amount * 100) / 100,
        runNetTotal: formatMoney(runNetTotal),
        runNetTotalValue: Math.round(runNetTotal * 100) / 100,
        paid: formatMoney(suPaid),
        paidValue: suPaid,
        outstanding: formatMoney(suOutstanding),
        outstandingValue: suOutstanding,
        paymentStatus: suPaymentStatus,
        canRecordPayment: receivable && suOutstanding > 0.001,
        serviceUserId: g.serviceUserId,
        funders,
      });
    }

    const serviceUsers = [...bySu.values()].map((row) => {
      row.months.sort((a, b) => b.periodStart.localeCompare(a.periodStart));
      row.totalInvoicedValue = Math.round(row.totalInvoicedValue * 100) / 100;
      row.totalInvoiced = formatMoney(row.totalInvoicedValue);
      row.lastPeriodEnd = row.months[0]?.periodEnd ?? null;
      return row;
    });
    serviceUsers.sort(
      (a, b) =>
        b.pendingCount - a.pendingCount ||
        a.serviceUserName.localeCompare(b.serviceUserName),
    );

    return { data: { months, serviceUsers } };
  }

  async getById(id: string, locationId?: string) {
    const row = await this.prisma.invoiceRun.findUnique({
      where: { id },
      include: {
        lines: {
          orderBy: [{ visitRef: 'asc' }, { description: 'asc' }],
          take: 500,
        },
        paymentAllocations: {
          select: {
            id: true,
            amount: true,
            createdAt: true,
            createdById: true,
            notes: true,
            payment: {
              select: {
                id: true,
                reference: true,
                amount: true,
                receivedDate: true,
                createdAt: true,
                paymentType: true,
                funderId: true,
                serviceUserId: true,
                createdById: true,
              },
            },
          },
        },
        auditEvents: {
          orderBy: [{ occurredAt: 'asc' }, { createdAt: 'asc' }],
        },
      },
    });
    if (!row) throw new NotFoundException('Invoice run not found');

    const scopedLocationId = locationId?.trim() || undefined;
    if (scopedLocationId) {
      const locationSuIds = await serviceUserIdsInBranches(
        this.prisma,
        [scopedLocationId],
      );
      const locationSuSet = new Set(locationSuIds);
      row.lines = row.lines.filter((line) =>
        locationSuSet.has(line.serviceUserId),
      );
      row.paymentAllocations = row.paymentAllocations.filter((allocation) => {
        const suId = allocation.payment?.serviceUserId;
        return Boolean(suId && locationSuSet.has(suId));
      });
    }

    // Backfill QBO-style numbers for runs calculated before InvoiceDocument existed.
    const suIdsOnRun = [...new Set(row.lines.map((l) => l.serviceUserId))];
    if (suIdsOnRun.length) {
      await this.prisma.$transaction(async (tx) => {
        await this.syncInvoiceDocuments(tx, id, suIdsOnRun);
      });
    }

    const documents = await this.prisma.invoiceDocument.findMany({
      where: { invoiceRunId: id },
      select: {
        id: true,
        serviceUserId: true,
        invoiceNumber: true,
        issuedAsNumber: true,
        payerKey: true,
        funderId: true,
        total: true,
        paidAmount: true,
        creditedAmount: true,
        status: true,
        lastSentAt: true,
        dueDate: true,
        invoiceDate: true,
        paymentTerms: true,
      },
      orderBy: { dueDate: 'desc' },
    });
    const invoiceNumberBySu = new Map(
      [...groupDocs(documents, (d) => d.serviceUserId)].map(([su, docs]) => [su, joinInvoiceNumbers(docs)]),
    );
    // RP-34: each payer's invoice for the person, with its own total, payments, credits and balance.
    const payerInvoicesBySu = groupDocs(
      documents.map((d) => ({
        invoiceDocumentId: d.id,
        serviceUserId: d.serviceUserId,
        invoiceNumber: d.invoiceNumber,
        issuedAsNumber: d.issuedAsNumber,
        payerKey: d.payerKey,
        funderId: d.funderId,
        total: new Prisma.Decimal(d.total).toFixed(2),
        paid: new Prisma.Decimal(d.paidAmount).toFixed(2),
        credited: new Prisma.Decimal(d.creditedAmount).toFixed(2),
        outstanding: Prisma.Decimal.max(0, new Prisma.Decimal(d.total).minus(d.creditedAmount).minus(d.paidAmount)).toFixed(2),
        status: d.status,
        dueDate: d.dueDate?.toISOString().slice(0, 10) ?? null,
      })),
      (d) => d.serviceUserId,
    );
    const lastSentAtBySu = new Map(
      documents
        .filter((d) => d.lastSentAt)
        .map((d) => [d.serviceUserId, d.lastSentAt!.toISOString()]),
    );
    const dueDateBySu = new Map(
      documents
        .filter((d) => d.dueDate)
        .map((d) => [d.serviceUserId, d.dueDate!.toISOString().slice(0, 10)]),
    );
    const invoiceDateBySu = new Map(
      documents.map((d) => [
        d.serviceUserId,
        (d.invoiceDate ?? d.lastSentAt)?.toISOString().slice(0, 10) ?? null,
      ]),
    );
    const paymentTermsBySu = new Map(
      documents
        .filter((d) => d.paymentTerms)
        .map((d) => [d.serviceUserId, d.paymentTerms!]),
    );

    const serviceUserIds = [...new Set(row.lines.map((l) => l.serviceUserId))];
    const funderIds = [
      ...new Set(
        row.lines
          .map((l) => l.funderId)
          .filter((id): id is string => Boolean(id)),
      ),
    ];

    const [serviceUsers, funders] = await Promise.all([
      serviceUserIds.length
        ? this.prisma.serviceUser.findMany({
            where: { id: { in: serviceUserIds } },
            select: {
              id: true,
              firstName: true,
              lastName: true,
              preferredName: true,
              serviceUserNumber: true,
              invoiceBillingFrequency: true,
            },
          })
        : Promise.resolve([]),
      funderIds.length
        ? this.prisma.funder.findMany({
            where: { id: { in: funderIds } },
            select: { id: true, name: true, code: true },
          })
        : Promise.resolve([]),
    ]);

    const serviceUserMap = new Map(
      serviceUsers.map((su) => [
        su.id,
        {
          name:
            su.preferredName?.trim() || `${su.firstName} ${su.lastName}`.trim(),
          number: su.serviceUserNumber,
          invoiceBillingFrequency: su.invoiceBillingFrequency,
        },
      ]),
    );
    const funderMap = new Map(funders.map((f) => [f.id, f]));

    const paidAmount = row.paymentAllocations.reduce(
      (sum, a) => sum + Number(a.amount),
      0,
    );
    const netTotal = scopedLocationId
      ? row.lines.reduce((sum, line) => sum + Number(line.amount), 0)
      : Number(row.netTotal);
    const outstanding = Math.max(0, netTotal - paidAmount);

    const paidByFunder = new Map<string, number>();
    const paidByServiceUserDirect = new Map<string, number>();
    const paidByFunderUnscoped = new Map<string, number>();
    /** SU + funder tagged payments: `${serviceUserId}::${funderKey}` */
    const paidBySuFunder = new Map<string, number>();
    /** SU-tagged payments with no funder (whole-invoice remit) — fill remaining funder balances. */
    const paidBySuOrphan = new Map<string, number>();
    for (const a of row.paymentAllocations) {
      const amount = Number(a.amount);
      const funderKey = a.payment?.funderId ?? '__direct__';
      paidByFunder.set(funderKey, (paidByFunder.get(funderKey) ?? 0) + amount);
      const suId = a.payment?.serviceUserId ?? null;
      if (suId) {
        paidByServiceUserDirect.set(
          suId,
          (paidByServiceUserDirect.get(suId) ?? 0) + amount,
        );
        if (a.payment?.funderId) {
          const suFunderKey = `${suId}::${a.payment.funderId}`;
          paidBySuFunder.set(
            suFunderKey,
            (paidBySuFunder.get(suFunderKey) ?? 0) + amount,
          );
        } else {
          paidBySuOrphan.set(suId, (paidBySuOrphan.get(suId) ?? 0) + amount);
        }
      } else {
        paidByFunderUnscoped.set(
          funderKey,
          (paidByFunderUnscoped.get(funderKey) ?? 0) + amount,
        );
      }
    }

    const lines = row.lines.map((l) => {
      const su = serviceUserMap.get(l.serviceUserId);
      const funder = l.funderId ? funderMap.get(l.funderId) : null;
      return {
        id: l.id,
        visitRef: l.visitRef,
        serviceUserId: l.serviceUserId,
        serviceUserName: su?.name ?? 'Unknown service user',
        serviceUserNumber: su?.number ?? null,
        invoiceBillingFrequency:
          su?.invoiceBillingFrequency ?? BillingFrequency.WEEKLY,
        funderId: l.funderId,
        funderName: linePayerName(funder?.name, l),
        funderCode: funder?.code ?? null,
        description: l.description,
        minutes: l.minutes,
        splitPercent: l.splitPercent != null ? Number(l.splitPercent) : null,
        amount: formatMoney(Number(l.amount)),
        amountValue: Number(l.amount),
        exceptionMessage: l.exceptionMessage,
      };
    });

    const baseSummaries = this.buildFunderSummaries(lines);
    const attributedPaid = this.attributePaidToFunders(
      baseSummaries.map((fs) => ({
        funderId: fs.funderId,
        subtotalValue: fs.subtotalValue,
      })),
      paidByFunder,
    );

    const funderSummaries = baseSummaries.map((fs) => {
      const key = fs.funderId ?? '__direct__';
      const paid = attributedPaid.get(key) ?? 0;
      const outstandingF = Math.max(
        0,
        Math.round((fs.subtotalValue - paid) * 100) / 100,
      );
      const paymentStatus: 'UNPAID' | 'PART_PAID' | 'PAID' =
        paid <= 0 ? 'UNPAID' : outstandingF <= 0.001 ? 'PAID' : 'PART_PAID';
      const { lines: _funderLines, ...funderRest } = fs;
      return {
        ...funderRest,
        paid: formatMoney(paid),
        paidValue: paid,
        outstanding: formatMoney(outstandingF),
        outstandingValue: outstandingF,
        paymentStatus,
      };
    });

    const funderTotals = new Map(
      funderSummaries.map((fs) => [
        fs.funderId ?? '__direct__',
        fs.subtotalValue,
      ]),
    );

    type HistoryEvent = {
      id: string;
      type: 'CREATED' | 'APPROVED' | 'LOCKED' | 'SENT' | 'PAYMENT';
      at: string;
      label: string;
      detail: string | null;
      amount: string | null;
      amountValue: number | null;
      reference: string | null;
      funderName: string | null;
      actorUserId: string | null;
      actorName: string | null;
    };

    const actorMap = await this.loadUserNameMap(
      [
        row.createdById,
        row.approvedById,
        row.lockedById,
        row.sentById,
        ...row.paymentAllocations.map(
          (a) => a.createdById ?? a.payment?.createdById ?? null,
        ),
        ...row.auditEvents.map((e) => e.actorUserId),
      ].filter((id): id is string => Boolean(id)),
    );

    const runMilestones: HistoryEvent[] = [
      {
        id: `created-${row.id}`,
        type: 'CREATED',
        at: row.createdAt.toISOString(),
        label: 'Invoice created',
        detail: row.periodLabel,
        amount: null,
        amountValue: null,
        reference: null,
        funderName: null,
        actorUserId: row.createdById,
        actorName: actorMap.get(row.createdById ?? '') ?? null,
      },
    ];
    if (row.approvedAt) {
      runMilestones.push({
        id: `approved-${row.id}`,
        type: 'APPROVED',
        at: row.approvedAt.toISOString(),
        label: 'Invoice approved',
        detail: null,
        amount: null,
        amountValue: null,
        reference: null,
        funderName: null,
        actorUserId: row.approvedById,
        actorName: actorMap.get(row.approvedById ?? '') ?? null,
      });
    }
    if (row.lockedAt) {
      runMilestones.push({
        id: `locked-${row.id}`,
        type: 'LOCKED',
        at: row.lockedAt.toISOString(),
        label: 'Invoice locked',
        detail: null,
        amount: null,
        amountValue: null,
        reference: null,
        funderName: null,
        actorUserId: row.lockedById,
        actorName: actorMap.get(row.lockedById ?? '') ?? null,
      });
    }
    // Per–service-user email times are attached below (InvoiceDocument.lastSentAt).
    // Run-level sentAt remains a fallback when a document has never been emailed.

    const serviceUserSummaries = this.buildServiceUserSummaries(lines).map(
      (su) => {
        let paidRaw = paidByServiceUserDirect.get(su.serviceUserId) ?? 0;
        // Funder-only payments (no service user tag) still share across clients on that funder.
        for (const line of su.lines) {
          const key = line.funderId ?? '__direct__';
          const funderTotal = funderTotals.get(key) ?? 0;
          const funderPaid = paidByFunderUnscoped.get(key) ?? 0;
          if (funderTotal > 0.001 && funderPaid > 0) {
            paidRaw += (line.amountValue / funderTotal) * funderPaid;
          }
        }
        const paid = Math.min(
          Math.round(paidRaw * 100) / 100,
          su.subtotalValue,
        );
        const outstandingSu = Math.max(
          0,
          Math.round((su.subtotalValue - paid) * 100) / 100,
        );
        const paymentStatus: 'UNPAID' | 'PART_PAID' | 'PAID' =
          paid <= 0
            ? 'UNPAID'
            : outstandingSu <= 0.001
              ? 'PAID'
              : 'PART_PAID';

        const suFunderKeys = new Set(
          su.funders.map((f) => f.funderId ?? '__direct__'),
        );

        const paidForSuFunders = new Map<string, number>();
        for (const f of su.funders) {
          const key = f.funderId ?? '__direct__';
          let paidF = 0;
          if (f.funderId) {
            paidF +=
              paidBySuFunder.get(`${su.serviceUserId}::${f.funderId}`) ?? 0;
          }
          // Funder remittance with no SU tag — share across clients on this funder.
          const funderTotal = funderTotals.get(key) ?? 0;
          const funderPaidUnscoped = paidByFunderUnscoped.get(key) ?? 0;
          if (funderTotal > 0.001 && funderPaidUnscoped > 0) {
            paidF += (f.invoicedValue / funderTotal) * funderPaidUnscoped;
          }
          paidForSuFunders.set(key, paidF);
        }
        const suOrphan = paidBySuOrphan.get(su.serviceUserId) ?? 0;
        if (suOrphan > 0.001) {
          paidForSuFunders.set('__su_orphan__', suOrphan);
        }
        const attributedSuPaid = this.attributePaidToFunders(
          su.funders.map((f) => ({
            funderId: f.funderId,
            subtotalValue: f.invoicedValue,
          })),
          paidForSuFunders,
        );
        const fundersWithPaid = su.funders.map((f) => {
          const key = f.funderId ?? '__direct__';
          const paidF = attributedSuPaid.get(key) ?? 0;
          const outstandingF = Math.max(
            0,
            Math.round((f.invoicedValue - paidF) * 100) / 100,
          );
          const funderPaymentStatus: 'UNPAID' | 'PART_PAID' | 'PAID' =
            paidF <= 0
              ? 'UNPAID'
              : outstandingF <= 0.001
                ? 'PAID'
                : 'PART_PAID';
          return {
            ...f,
            paid: formatMoney(paidF),
            paidValue: paidF,
            outstanding: formatMoney(outstandingF),
            outstandingValue: outstandingF,
            paymentStatus: funderPaymentStatus,
          };
        });

        const history: HistoryEvent[] = runMilestones.map((event) => {
          if (event.type !== 'CREATED') return { ...event };
          return {
            ...event,
            id: `created-${row.id}-${su.serviceUserId}`,
            amount: formatMoney(su.subtotalValue),
            amountValue: su.subtotalValue,
            detail: row.periodLabel
              ? `${row.periodLabel} · ${su.funderLabel}`
              : su.funderLabel,
          };
        });

        const sentAt = lastSentAtBySu.get(su.serviceUserId) ?? null;
        if (sentAt) {
          history.push({
            id: `sent-${row.id}-${su.serviceUserId}`,
            type: 'SENT',
            at: sentAt,
            label: 'Invoice emailed',
            detail: null,
            amount: null,
            amountValue: null,
            reference: null,
            funderName: null,
            actorUserId: row.sentById,
            actorName: actorMap.get(row.sentById ?? '') ?? null,
          });
        }

        let paidAt: string | null = null;
        for (const a of row.paymentAllocations) {
          const pay = a.payment;
          if (!pay) continue;
          const amount = Number(a.amount);
          const paymentSuId = pay.serviceUserId ?? null;
          const funderKey = pay.funderId ?? '__direct__';
          if (paymentSuId && paymentSuId !== su.serviceUserId) continue;
          if (!paymentSuId && !suFunderKeys.has(funderKey)) continue;

          let displayAmount = amount;
          if (!paymentSuId) {
            const funderTotal = funderTotals.get(funderKey) ?? 0;
            const suFunderInvoiced = su.lines
              .filter((l) => (l.funderId ?? '__direct__') === funderKey)
              .reduce((s, l) => s + l.amountValue, 0);
            displayAmount =
              funderTotal > 0.001
                ? Math.round((suFunderInvoiced / funderTotal) * amount * 100) /
                  100
                : 0;
            if (displayAmount <= 0.001) continue;
          }

          const funderName = pay.funderId
            ? (funderMap.get(pay.funderId)?.name ?? 'Unknown funder')
            : 'Direct / family';
          // Prefer allocation/payment createdAt so History shows real clock time,
          // not date-only receivedDate (which serialises as 00:00).
          const at = (a.createdAt ?? pay.createdAt).toISOString();
          if (!paidAt || at > paidAt) paidAt = at;
          history.push({
            id: a.id,
            type: 'PAYMENT',
            at,
            label: 'Payment recorded',
            detail: paymentSuId
              ? funderName
              : `${funderName} · shared remittance`,
            amount: formatMoney(displayAmount),
            amountValue: displayAmount,
            reference: pay.reference,
            funderName,
            actorUserId: a.createdById ?? pay.createdById ?? null,
            actorName:
              actorMap.get(a.createdById ?? pay.createdById ?? '') ?? null,
          });
        }

        history.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));

        const { lines: _lines, ...summary } = su;
        return {
          ...summary,
          invoiceNumber:
            invoiceNumberBySu.get(su.serviceUserId) ?? null,
          // RP-34: one invoice per payer (own number, total, payments, credits, balance, status).
          payerInvoices: payerInvoicesBySu.get(su.serviceUserId) ?? [],
          funders: fundersWithPaid,
          paid: formatMoney(paid),
          paidValue: paid,
          outstanding: formatMoney(outstandingSu),
          outstandingValue: outstandingSu,
          paymentStatus,
          paidAt,
          sentAt,
          dueDate: dueDateBySu.get(su.serviceUserId) ?? null,
          invoiceDate: invoiceDateBySu.get(su.serviceUserId) ?? null,
          paymentTerms: paymentTermsBySu.get(su.serviceUserId) ?? null,
          exceptionCount: su.lines.filter((l) => l.exceptionMessage).length,
          history,
        };
      },
    );

    const auditTrail = await this.buildAuditTrail(row, actorMap);
    const scopedInvoiceNumbers = scopedLocationId
      ? documents
          .filter((d) =>
            serviceUserSummaries.some((s) => s.serviceUserId === d.serviceUserId),
          )
          .flatMap((d) => d.invoiceNumber ?? [])
      : documents.flatMap((d) => d.invoiceNumber ?? []);
    const invoiceNumbers =
      scopedInvoiceNumbers.length > 0
        ? scopedInvoiceNumbers
        : !scopedLocationId && row.invoiceNumber && !MUTABLE_STATUSES.includes(row.status)
          ? [row.invoiceNumber]
          : [];

    return {
      data: {
        ...this.mapRow(
          {
            ...row,
            netTotal: netTotal as unknown as Prisma.Decimal,
            serviceUserCount: serviceUserSummaries.length,
            funderCount: funderSummaries.length,
            exceptionCount: lines.filter((l) => l.exceptionMessage).length,
          },
          {
            invoicesPaid: serviceUserSummaries.filter(
              (s) => s.paymentStatus === 'PAID',
            ).length,
            invoicesUnpaid: serviceUserSummaries.filter(
              (s) => s.paymentStatus === 'UNPAID',
            ).length,
            invoicesPartPaid: serviceUserSummaries.filter(
              (s) => s.paymentStatus === 'PART_PAID',
            ).length,
            paidAmountValue: paidAmount,
          },
          actorMap,
          invoiceNumbers,
        ),
        netTotal: formatMoney(netTotal),
        notes: row.notes,
        lineCount: row.lines.length,
        createdAt: row.createdAt.toISOString(),
        approvedAt: row.approvedAt?.toISOString() ?? null,
        lockedAt: row.lockedAt?.toISOString() ?? null,
        sentAt: row.sentAt?.toISOString() ?? null,
        paidAmount: formatMoney(paidAmount),
        outstanding: formatMoney(outstanding),
        paidAmountValue: paidAmount,
        outstandingValue: outstanding,
        netTotalValue: netTotal,
        lines,
        funderSummaries,
        // RP-29: people with approved visits in the period left out for their invoice cadence.
        cadenceExclusions: (row.cadenceExclusions as InvoiceRunCadenceExclusions | null) ?? null,
        // BL-3: visits in the period that are not on the run yet, while it can still be calculated.
        visitsNotOnRun: MUTABLE_STATUSES.includes(row.status) ? await this.visitsNotOnRun(row) : null,
        serviceUserSummaries: await this.withBillTo(
          serviceUserSummaries,
          row.periodStart,
          row.periodEnd,
          fundingLinesUsedOnRun(row.lines),
        ),
        auditTrail,
      },
    };
  }

  /**
   * Add who each invoice is addressed to: per payer share, the bill-to from the one resolver
   * (`loadBillToResolver`). `billTo` is set when one payer pays.
   */
  private async withBillTo<
    S extends { serviceUserId: string; funders: Array<{ funderId: string | null }> },
  >(
    summaries: S[],
    periodStart: Date,
    periodEnd: Date,
    /**
     * RP-18: per `serviceUserId|funderId` (`|direct` for direct / family), the funding lines the
     * run's lines were billed to. The bill-to comes from those lines when given.
     */
    usedFundingIds?: Map<string, Set<string>>,
  ) {
    const billFor = await this.loadBillToResolver(
      summaries.flatMap((s) => s.funders.map((f) => ({ serviceUserId: s.serviceUserId, funderId: f.funderId }))),
      periodStart,
      periodEnd,
      usedFundingIds,
    );
    return summaries.map((s) => {
      const funders = s.funders.map((f) => ({ ...f, billTo: billFor(s.serviceUserId, f.funderId) }));
      return { ...s, funders, billTo: funders.length === 1 ? funders[0].billTo : null };
    });
  }

  /**
   * The one bill-to resolver (invoice-bill-to.util) behind the run page, the PDF / CSV bill-to, the
   * email recipient list and every invoice email. For a funder share: the funding line's own billing
   * details when it has any, otherwise the funder's (Settings > Funders). For direct / family lines:
   * the funding line's own billing details, if any. The funding line is the one the run billed
   * (`usedFundingIds`), else the line live in the period.
   */
  private async loadBillToResolver(
    pairs: Array<{ serviceUserId: string; funderId: string | null }>,
    periodStart: Date,
    periodEnd: Date,
    usedFundingIds?: Map<string, Set<string>>,
  ): Promise<(serviceUserId: string, funderId: string | null) => InvoiceBillTo | null> {
    if (!pairs.length) return () => null;
    const funderIds = [...new Set(pairs.map((p) => p.funderId).filter((v): v is string => Boolean(v)))];
    const [funderRows, fundingRows] = await Promise.all([
      funderIds.length
        ? this.prisma.funder.findMany({
            where: { id: { in: funderIds } },
            select: {
              id: true,
              name: true,
              contactName: true,
              email: true,
              addressLine1: true,
              addressLine2: true,
              town: true,
              county: true,
              postcode: true,
            },
          })
        : Promise.resolve([]),
      this.prisma.serviceUserFunding.findMany({
        where: {
          deletedAt: null,
          serviceUserId: { in: [...new Set(pairs.map((p) => p.serviceUserId))] },
        },
        select: {
          id: true,
          serviceUserId: true,
          funderId: true,
          startDate: true,
          endDate: true,
          status: true,
          updatedAt: true,
          billingContactName: true,
          billingContactEmail: true,
          billingAddressLine1: true,
          billingAddressLine2: true,
          billingTown: true,
          billingCounty: true,
          billingPostcode: true,
          purchaseOrderNumber: true,
          fundingReference: true,
        },
      }),
    ]);
    const funderById = new Map(funderRows.map((f) => [f.id, f]));
    return (serviceUserId, funderId) => {
      const candidates = fundingRows.filter(
        (r) => r.serviceUserId === serviceUserId && (r.funderId ?? null) === (funderId ?? null),
      );
      const used = usedFundingIds?.get(billToKey(serviceUserId, funderId));
      const billed = used ? candidates.filter((r) => used.has(r.id)) : [];
      const line = pickFundingLineForPeriod(billed.length ? billed : candidates, periodStart, periodEnd);
      if (!funderId) return resolveDirectBillTo(line);
      const funder = funderById.get(funderId);
      return funder ? resolveInvoiceBillTo(funder, line) : null;
    };
  }

  /** Build a downloadable CSV or Excel of the invoice run's visits (one row per visit × funder). */
  async exportRun(
    id: string,
    format: 'csv' | 'xlsx',
    opts?: { serviceUserId?: string; funderId?: string | null },
    actorUserId?: string,
  ): Promise<{ filename: string; mime: string; body: string | Buffer }> {
    const serviceUserId = opts?.serviceUserId;
    const funderScoped = opts != null && 'funderId' in opts;
    const funderId = funderScoped ? opts!.funderId ?? null : undefined;
    const row = await this.prisma.invoiceRun.findUnique({
      where: { id },
      include: {
        lines: {
          where: {
            ...(serviceUserId ? { serviceUserId } : {}),
            ...(funderScoped ? { funderId: funderId ?? null } : {}),
          },
          orderBy: [{ visitRef: 'asc' }, { description: 'asc' }],
          select: {
            visitReconciliationId: true,
            scheduledJobCancellation: {
              select: {
                scheduledJob: {
                  select: { scheduledStartDateTime: true, scheduledEndDateTime: true },
                },
              },
            },
            serviceUserId: true,
            visitRef: true,
            description: true,
            lineType: true,
            funderId: true,
            amount: true,
            agreedChargeOccurrence: true,
          },
        },
      },
    });
    if (!row) throw new NotFoundException('Invoice run not found');
    if ((serviceUserId || funderScoped) && row.lines.length === 0) {
      throw new NotFoundException(
        funderScoped
          ? 'No invoice lines for this funder on the run'
          : 'No invoice lines for this service user on the run',
      );
    }

    const reconIds = [
      ...new Set(row.lines.map((l) => l.visitReconciliationId).filter((v): v is string => Boolean(v))),
    ];
    const funderIds = [
      ...new Set(
        row.lines.map((l) => l.funderId).filter((fid): fid is string => Boolean(fid)),
      ),
    ];
    const [recons, displaySettings, funders, allocations] = await Promise.all([
      reconIds.length
        ? this.prisma.visitReconciliation.findMany({
            where: { id: { in: reconIds } },
            select: {
              id: true,
              visitRef: true,
              serviceUserId: true,
              employeeId: true,
              scheduledVisitId: true,
              plannedStartDateTime: true,
              plannedEndDateTime: true,
              actualStartDateTime: true,
              actualEndDateTime: true,
            },
          })
        : Promise.resolve([]),
      this.orgSettings.getOperationalDisplaySettings(),
      funderIds.length
        ? this.prisma.funder.findMany({
            where: { id: { in: funderIds } },
            select: { id: true, name: true },
          })
        : Promise.resolve([]),
      this.prisma.paymentAllocation.findMany({
        where: { invoiceRunId: id },
        select: {
          amount: true,
          payment: { select: { funderId: true } },
        },
      }),
    ]);
    const { timeZone, dateDisplayFormat, timeDisplayFormat } = displaySettings;
    const reconMap = new Map(recons.map((r) => [r.id, r]));
    const funderNameMap = new Map(funders.map((f) => [f.id, f.name]));

    const funderKey = (funderId: string | null | undefined) =>
      funderId ?? '__direct__';
    const funderLabel = (funderId: string | null | undefined) =>
      funderId
        ? (funderNameMap.get(funderId) ?? 'Unknown funder')
        : 'Direct / family';

    // Invoiced per funder within this export scope (optionally one service user).
    const invoicedByFunder = new Map<string, number>();
    for (const line of row.lines) {
      const key = funderKey(line.funderId);
      invoicedByFunder.set(
        key,
        (invoicedByFunder.get(key) ?? 0) + Number(line.amount),
      );
    }

    // Payments recorded against this run, attributed by paying funder.
    const paidByFunder = new Map<string, number>();
    for (const a of allocations) {
      const key = funderKey(a.payment?.funderId ?? null);
      paidByFunder.set(key, (paidByFunder.get(key) ?? 0) + Number(a.amount));
    }

    const funderPayment = (funderId: string | null | undefined) => {
      const key = funderKey(funderId);
      const invoiced = Math.round((invoicedByFunder.get(key) ?? 0) * 100) / 100;
      const paidRaw = Math.round((paidByFunder.get(key) ?? 0) * 100) / 100;
      // Cap paid at invoiced for this export scope so a run-level remittance
      // does not show more paid than this CSV's lines cover.
      const paid = Math.min(paidRaw, invoiced);
      const outstanding = Math.max(0, Math.round((invoiced - paid) * 100) / 100);
      return { invoiced, paid, outstanding };
    };

    const serviceUserIds = [
      ...new Set([
        ...row.lines.map((l) => l.serviceUserId),
        ...recons.map((r) => r.serviceUserId),
      ]),
    ];
    const employeeIds = [
      ...new Set(
        recons
          .map((r) => r.employeeId)
          .filter((eid): eid is string => Boolean(eid)),
      ),
    ];
    const scheduledVisitIds = [
      ...new Set(recons.map((r) => r.scheduledVisitId).filter(Boolean)),
    ];

    const [serviceUsers, employees, scheduledVisits] = await Promise.all([
      serviceUserIds.length
        ? this.prisma.serviceUser.findMany({
            where: { id: { in: serviceUserIds } },
            select: {
              id: true,
              firstName: true,
              lastName: true,
              preferredName: true,
              address: {
                select: {
                  addressLine1: true,
                  addressLine2: true,
                  postcode: true,
                },
              },
            },
          })
        : Promise.resolve([]),
      employeeIds.length
        ? this.prisma.employee.findMany({
            where: { id: { in: employeeIds } },
            select: {
              id: true,
              personalDetail: {
                select: { firstName: true, lastName: true },
              },
            },
          })
        : Promise.resolve([]),
      scheduledVisitIds.length
        ? this.prisma.scheduledVisit.findMany({
            where: { id: { in: scheduledVisitIds } },
            select: {
              id: true,
              visitName: true,
              visitPlanSlot: {
                select: {
                  slotCode: true,
                  medicationRoundCode: true,
                },
              },
            },
          })
        : Promise.resolve([]),
    ]);

    const suMap = new Map(
      serviceUsers.map((su) => {
        const address = [
          su.address?.addressLine1,
          su.address?.addressLine2,
          su.address?.postcode,
        ]
          .filter(Boolean)
          .join(', ')
          .trim();
        return [
          su.id,
          {
            name:
              su.preferredName?.trim() ||
              `${su.firstName} ${su.lastName}`.trim(),
            address,
          },
        ] as const;
      }),
    );
    const empMap = new Map(
      employees.map((e) => {
        const name = [
          e.personalDetail?.firstName,
          e.personalDetail?.lastName,
        ]
          .filter(Boolean)
          .join(' ')
          .trim();
        return [e.id, name] as const;
      }),
    );
    const visitMap = new Map(
      scheduledVisits.map((v) => {
        const slot =
          v.visitName?.trim() ||
          v.visitPlanSlot?.medicationRoundCode?.trim() ||
          v.visitPlanSlot?.slotCode?.trim() ||
          '';
        return [v.id, slot] as const;
      }),
    );

    // One CSV row per invoice line (visit × funder share).
    const exportLines: InvoiceRunExportModel['lines'] = [];
    for (const line of row.lines) {
      const recon = line.visitReconciliationId ? reconMap.get(line.visitReconciliationId) : undefined;
      const cancelledJob = line.scheduledJobCancellation?.scheduledJob ?? null;
      const su = suMap.get(recon?.serviceUserId ?? line.serviceUserId);
      const pay = funderPayment(line.funderId);
      const funderName = funderLabel(line.funderId);
      const amountValue = Number(line.amount);
      if (!recon) {
        exportLines.push(
          buildInvoiceExportVisitRow({
            // No visit: a late cancellation keeps its ref; other lines (timebank hours, paid from
            // timebank, credits) carry their description so the emailed CSV says what they are.
            visitRef: cancelledJob
              ? `Late cancellation — ${line.visitRef ?? ''}`
              : line.description?.trim() || line.visitRef,
            plannedStart: cancelledJob?.scheduledStartDateTime ?? line.agreedChargeOccurrence ?? row.periodStart,
            plannedEnd: cancelledJob?.scheduledEndDateTime ?? null,
            actualStart: null,
            actualEnd: null,
            slot: '',
            serviceUserName: su?.name ?? 'Unknown service user',
            carerName: '',
            address: su?.address ?? '',
            funderName,
            amountValue,
            paidValue: pay.paid,
            outstandingValue: pay.outstanding,
            timeZone,
            dateDisplayFormat,
            timeDisplayFormat,
          }),
        );
        continue;
      }
      // The part of a visit paid from timebank hours already charged: same visit, minus amount,
      // so the CSV says why next to the visit ref.
      const reconRef = recon.visitRef || line.visitRef;
      exportLines.push(
        buildInvoiceExportVisitRow({
          visitRef:
            line.lineType === InvoiceRunLineType.TIMEBANK_USED
              ? `${reconRef ?? ''} — ${line.description}`.trim()
              : reconRef,
          plannedStart: recon.plannedStartDateTime,
          plannedEnd: recon.plannedEndDateTime,
          actualStart: recon.actualStartDateTime,
          actualEnd: recon.actualEndDateTime,
          slot: visitMap.get(recon.scheduledVisitId) ?? '',
          serviceUserName: su?.name ?? 'Unknown service user',
          carerName: recon.employeeId
            ? (empMap.get(recon.employeeId) ?? '')
            : '',
          address: su?.address ?? '',
          funderName,
          amountValue,
          paidValue: pay.paid,
          outstandingValue: pay.outstanding,
          timeZone,
          dateDisplayFormat,
          timeDisplayFormat,
        }),
      );
    }

    const funderSummaries = [...invoicedByFunder.keys()]
      .map((key) => {
        const funderId = key === '__direct__' ? null : key;
        const pay = funderPayment(funderId);
        return {
          funderName: funderLabel(funderId),
          invoicedValue: pay.invoiced,
          paidValue: pay.paid,
          outstandingValue: pay.outstanding,
        };
      })
      .sort((a, b) => a.funderName.localeCompare(b.funderName));

    const periodStart = row.periodStart.toISOString().slice(0, 10);
    const periodEnd = row.periodEnd.toISOString().slice(0, 10);
    const model: InvoiceRunExportModel = {
      periodLabel: row.periodLabel,
      periodStart,
      periodEnd,
      periodStartLabel: formatOrganisationIsoDate(periodStart, dateDisplayFormat),
      periodEndLabel: formatOrganisationIsoDate(periodEnd, dateDisplayFormat),
      status: row.status,
      currency: row.currency,
      netTotalValue: Number(row.netTotal),
      timeZone,
      dateDisplayFormat,
      timeDisplayFormat,
      lines: exportLines,
      funderSummaries,
    };

    if (format === 'xlsx') {
      const result = {
        filename: invoiceRunExportFilename(model, 'xlsx'),
        mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        body: await buildInvoiceRunXlsx(model),
      };
      await recordInvoiceRunAuditEvent(this.prisma, {
        invoiceRunId: id,
        action: InvoiceRunAuditAction.EXPORTED,
        actorUserId: actorUserId ?? null,
        detail: `Excel export${serviceUserId ? ' (service user filter)' : ''}`,
        metadata: {
          format: 'xlsx',
          serviceUserId: serviceUserId ?? null,
          funderId: funderScoped ? funderId ?? null : null,
        },
      });
      return result;
    }
    const csvResult = {
      filename: invoiceRunExportFilename(model, 'csv'),
      mime: 'text/csv; charset=utf-8',
      body: buildInvoiceRunCsv(model),
    };
    await recordInvoiceRunAuditEvent(this.prisma, {
      invoiceRunId: id,
      action: InvoiceRunAuditAction.EXPORTED,
      actorUserId: actorUserId ?? null,
      detail: `CSV export${serviceUserId ? ' (service user filter)' : ''}`,
      metadata: {
        format: 'csv',
        serviceUserId: serviceUserId ?? null,
        funderId: funderScoped ? funderId ?? null : null,
      },
    });
    return csvResult;
  }

  async create(userId: string, dto: CreateBillingRunDto) {
    const periodStart = parseBillingDateOnly(dto.periodStart);
    const periodEnd = parseBillingDateOnly(dto.periodEnd);
    if (periodEnd < periodStart) {
      throw new BadRequestException(
        'Period end must be on or after period start',
      );
    }

    const created = await this.prisma.$transaction(async (tx) => {
      // BL-4: no invoice number yet. Invoices are numbered when the run is approved, so a draft that is
      // abandoned or recalculated uses none up.
      const run = await tx.invoiceRun.create({
        data: {
          periodLabel: formatPeriodLabel(periodStart, periodEnd),
          periodStart,
          periodEnd,
          notes: dto.notes?.trim() || null,
          createdById: userId,
        },
      });
      await recordInvoiceRunAuditEvent(tx, {
        invoiceRunId: run.id,
        action: InvoiceRunAuditAction.CREATED,
        actorUserId: userId,
        detail: run.periodLabel,
      });
      return run;
    });
    const actorMap = await this.loadUserNameMap([userId]);
    return {
      message: 'Invoice run created',
      data: this.mapRow(created, undefined, actorMap, []),
    };
  }

  /**
   * RP-25: calculates the run under a lease. The run moves to CALCULATING only if it is still in
   * the status read (409 otherwise); the result is written, in one transaction with the lines, only
   * while this calculation still holds the lease. If anything fails, the run goes back to the status
   * it had, with the error recorded on the run and in its audit trail, and its previous lines stay.
   */
  async calculate(userId: string, id: string) {
    const lease = await this.startCalculation(id);
    try {
      for (let attempt = 1; ; attempt += 1) {
        try {
          await this.calculateUnderLease(userId, id, lease);
          break;
        } catch (err) {
          if (!(err instanceof InvoiceRunClaimConflictException) || attempt >= CALCULATION_CLAIM_ATTEMPTS) {
            throw err;
          }
          this.logger.warn(
            `Invoice run ${id}: ${err.conflicts.length} source(s) were claimed by another run while calculating; calculating again (attempt ${attempt + 1})`,
          );
        }
      }
    } catch (err) {
      await this.failCalculation(userId, id, lease, err);
      throw err;
    }
    return this.getById(id);
  }

  private async startCalculation(id: string): Promise<CalculationLease> {
    let run = await this.prisma.invoiceRun.findUnique({ where: { id } });
    if (!run) throw new NotFoundException('Invoice run not found');
    if (run.status === InvoiceRunStatus.CALCULATING) {
      const now = new Date();
      if (run.calculationLeaseExpiresAt && run.calculationLeaseExpiresAt > now) {
        throw new ConflictException(
          'This invoice run is already being calculated. Wait for it to finish, then reload.',
        );
      }
      // A calculation that stopped without finishing: release the run first (recorded), then start.
      await this.releaseStaleCalculation(run, now);
      run = await this.prisma.invoiceRun.findUnique({ where: { id } });
      if (!run) throw new NotFoundException('Invoice run not found');
    }
    if (!MUTABLE_STATUSES.includes(run.status)) {
      throw new BadRequestException(
        `Cannot recalculate invoice run in status ${run.status}`,
      );
    }

    const token = randomUUID();
    const startedAt = new Date();
    const previousStatus = run.status;
    await transitionInvoiceRun(this.prisma, {
      id,
      from: previousStatus,
      to: InvoiceRunStatus.CALCULATING,
      data: {
        calculationToken: token,
        calculationStartedAt: startedAt,
        calculationLeaseExpiresAt: new Date(startedAt.getTime() + INVOICE_RUN_CALCULATION_LEASE_MS),
        calculationPreviousStatus: previousStatus,
      },
      conflictMessage:
        'This invoice run was changed by someone else before the calculation started. Reload it and try again.',
    });

    let renewedAt = startedAt.getTime();
    const renew = async () => {
      const now = Date.now();
      if (now - renewedAt < INVOICE_RUN_CALCULATION_RENEW_AFTER_MS) return;
      const res = await this.prisma.invoiceRun.updateMany({
        where: { id, status: InvoiceRunStatus.CALCULATING, calculationToken: token },
        data: { calculationLeaseExpiresAt: new Date(now + INVOICE_RUN_CALCULATION_LEASE_MS) },
      });
      if (res.count === 0) {
        throw new ConflictException(
          'This calculation took too long and was stopped. Calculate the run again.',
        );
      }
      renewedAt = now;
    };
    return { token, previousStatus, renew };
  }

  /**
   * Puts a run whose calculation failed back to the status it had, with the reason, unless the
   * calculation no longer holds it (then whoever took it over owns the outcome).
   */
  private async failCalculation(
    userId: string,
    id: string,
    lease: CalculationLease,
    err: unknown,
  ): Promise<void> {
    const message =
      (err instanceof Error ? err.message : String(err)).slice(0, 1000) || 'Calculation failed';
    const failedAt = new Date();
    try {
      await this.prisma.$transaction(async (tx) => {
        await transitionInvoiceRun(tx, {
          id,
          from: InvoiceRunStatus.CALCULATING,
          to: lease.previousStatus,
          where: { calculationToken: lease.token },
          data: {
            ...CLEARED_CALCULATION_LEASE,
            lastCalculationError: message,
            lastCalculationErrorAt: failedAt,
          },
        });
        await recordInvoiceRunAuditEvent(tx, {
          invoiceRunId: id,
          action: InvoiceRunAuditAction.CALCULATION_FAILED,
          actorUserId: userId,
          occurredAt: failedAt,
          detail: message,
          metadata: { restoredStatus: lease.previousStatus },
        });
      });
    } catch (restoreErr) {
      if (restoreErr instanceof ConflictException) return; // no longer ours
      this.logger.error(
        `Invoice run ${id}: calculation failed (${message}) and the run could not be restored: ${
          restoreErr instanceof Error ? restoreErr.message : String(restoreErr)
        }`,
      );
    }
  }

  /** Releases one CALCULATING run whose lease has passed, back to the status it had (recorded). */
  private async releaseStaleCalculation(
    run: {
      id: string;
      calculationToken: string | null;
      calculationPreviousStatus: InvoiceRunStatus | null;
      calculationStartedAt: Date | null;
    },
    now: Date,
  ): Promise<boolean> {
    const restoreTo = run.calculationPreviousStatus ?? InvoiceRunStatus.DRAFT;
    const message = run.calculationStartedAt
      ? `The calculation started at ${run.calculationStartedAt.toISOString()} stopped without finishing (its lease ran out). Calculate the run again.`
      : 'A calculation stopped without finishing. Calculate the run again.';
    try {
      await this.prisma.$transaction(async (tx) => {
        await transitionInvoiceRun(tx, {
          id: run.id,
          from: InvoiceRunStatus.CALCULATING,
          to: restoreTo,
          where: {
            calculationToken: run.calculationToken,
            OR: [{ calculationLeaseExpiresAt: null }, { calculationLeaseExpiresAt: { lte: now } }],
          },
          data: {
            ...CLEARED_CALCULATION_LEASE,
            lastCalculationError: message,
            lastCalculationErrorAt: now,
          },
        });
        await recordInvoiceRunAuditEvent(tx, {
          invoiceRunId: run.id,
          action: InvoiceRunAuditAction.CALCULATION_FAILED,
          actorUserId: null,
          occurredAt: now,
          detail: message,
          metadata: { restoredStatus: restoreTo, leaseExpired: true },
        });
      });
      return true;
    } catch (err) {
      if (err instanceof ConflictException) return false; // renewed or released by someone else
      throw err;
    }
  }

  /**
   * RP-25: releases every run left in CALCULATING past its lease (a process that stopped mid
   * calculation: restart, deploy, crash). Run by the invoice-run-calculation-recovery job.
   */
  async recoverStaleCalculations(now = new Date()): Promise<{ released: string[] }> {
    const stale = await this.prisma.invoiceRun.findMany({
      where: {
        status: InvoiceRunStatus.CALCULATING,
        OR: [{ calculationLeaseExpiresAt: null }, { calculationLeaseExpiresAt: { lte: now } }],
      },
      select: {
        id: true,
        calculationToken: true,
        calculationPreviousStatus: true,
        calculationStartedAt: true,
      },
    });
    const released: string[] = [];
    for (const run of stale) {
      if (await this.releaseStaleCalculation(run, now)) released.push(run.id);
    }
    return { released };
  }

  private async calculateUnderLease(userId: string, id: string, lease: CalculationLease) {
    const run = await this.prisma.invoiceRun.findUnique({ where: { id } });
    if (!run) throw new NotFoundException('Invoice run not found');

    const timeZone = await this.orgSettings.getOperationalTimezone();
    const periodStartIso = run.periodStart.toISOString().slice(0, 10);
    const periodEndIso = run.periodEnd.toISOString().slice(0, 10);
    const periodStartBound = operationalDayBounds(periodStartIso, timeZone).start;
    const periodEndBound = operationalDayBounds(periodEndIso, timeZone).end;

    // RP-22: visits another run has claimed (InvoiceRunClaim, any status) are never pulled in here.
    // The claim is checked again, under the claim lock and the unique constraint, when the lines
    // are written, so a run that claims them in the meantime still wins.
    const unclaimedElsewhere = {
      OR: [{ invoiceRunClaim: { is: null } }, { invoiceRunClaim: { is: { invoiceRunId: id } } }],
    };

    // Late charges: a visit approved after the run for its dates was finished is billed by the next
    // run (before this period). A date still covered by another open run stays with that run.
    const openRuns = await this.prisma.invoiceRun.findMany({
      where: { id: { not: id }, status: { in: MUTABLE_STATUSES } },
      select: { periodStart: true, periodEnd: true },
    });
    const openWindows = openRuns.map((r) => ({
      start: operationalDayBounds(r.periodStart.toISOString().slice(0, 10), timeZone).start,
      end: operationalDayBounds(r.periodEnd.toISOString().slice(0, 10), timeZone).end,
    }));

    const reconciliations = (
      await this.prisma.visitReconciliation.findMany({
        where: {
          status: { in: INVOICE_ELIGIBLE_RECON },
          includedInInvoiceRunId: null,
          ...unclaimedElsewhere,
          approvedBillStart: { lte: periodEndBound },
        },
        orderBy: { approvedBillStart: 'asc' },
      })
    ).filter(
      (r) =>
        r.approvedBillStart! >= periodStartBound ||
        !openWindows.some((w) => r.approvedBillStart! >= w.start && r.approvedBillStart! <= w.end),
    );

    const runCadence = resolveInvoiceRunCadence(run.periodStart, run.periodEnd);
    let eligibleRecons = reconciliations;
    // RP-29: who this run leaves out because they are invoiced on another cadence (shown on the run).
    let cadenceExclusions: InvoiceRunCadenceExclusions | null = null;
    if (runCadence) {
      const reconSuIds = [...new Set(reconciliations.map((r) => r.serviceUserId))];
      const suCadenceRows = reconSuIds.length
        ? await this.prisma.serviceUser.findMany({
            where: { id: { in: reconSuIds } },
            select: { id: true, invoiceBillingFrequency: true },
          })
        : [];
      const cadenceBySu = new Map(
        suCadenceRows.map((s) => [s.id, s.invoiceBillingFrequency]),
      );
      eligibleRecons = reconciliations.filter((r) => {
        const freq = cadenceBySu.get(r.serviceUserId) ?? BillingFrequency.WEEKLY;
        return freq === runCadence;
      });
      cadenceExclusions = await this.describeCadenceExclusions(
        reconciliations.filter(
          (r) =>
            (cadenceBySu.get(r.serviceUserId) ?? BillingFrequency.WEEKLY) !== runCadence &&
            r.approvedBillStart! >= periodStartBound &&
            r.approvedBillStart! <= periodEndBound,
        ),
        cadenceBySu,
        runCadence,
      );
    }

    const lineData: Prisma.InvoiceRunLineCreateManyInput[] = [];
    let exceptionCount = 0;
    const serviceUserIds = new Set<string>();
    const funderIds = new Set<string>();
    // RP-18: each visit is billed to the funding in force on its local day (organisation timezone).
    const fundingOn = await this.loadInvoiceFundingResolver(
      eligibleRecons.map((r) => r.serviceUserId),
      timeZone,
    );
    // RP-28: the charge shares stored when each visit was priced.
    const sharesByRecon = new Map<string, VisitChargeShareRow[]>();
    if (eligibleRecons.length) {
      for (const share of await this.prisma.visitChargeShare.findMany({
        where: { visitReconciliationId: { in: eligibleRecons.map((r) => r.id) } },
      })) {
        sharesByRecon.set(share.visitReconciliationId, [...(sharesByRecon.get(share.visitReconciliationId) ?? []), share]);
      }
    }

    // RP-37: a visit whose charge change is waiting for a second approver is not billed at the old
    // or the new amount until the change is decided: it is an exception line, left for the next run.
    const pendingOverrides = await this.approvals?.pendingForMany(
      ApprovalKind.BILLABLE_OVERRIDE,
      eligibleRecons.map((r) => r.id),
    );

    for (const recon of eligibleRecons) {
      await lease.renew();
      const billMins = recon.billableMinutes ?? 0;
      const billAmt =
        recon.billableAmount != null ? Number(recon.billableAmount) : 0;
      // FIXED multi-carer mode zeroes secondary carers — skip empty charge lines.
      if (billMins <= 0 && billAmt <= 0) {
        continue;
      }

      const issues: string[] = [];
      if (recon.billableAmount == null)
        issues.push('Billable amount not calculated');
      if (!recon.approvedBillStart || !recon.approvedBillEnd) {
        issues.push('Approved billable time missing');
      }
      if (!recon.chargeCardId) issues.push('Charge card missing');
      if (pendingOverrides?.has(recon.id)) {
        issues.push("A change to this visit's charge is waiting for approval");
      }

      serviceUserIds.add(recon.serviceUserId);
      const chargeLabel =
        recon.approvedBillStart && recon.approvedBillStart < periodStartBound
          ? `Late charge (visit on ${operationalTodayIso(recon.approvedBillStart, timeZone)}) — ${recon.visitRef}`
          : `Visit charge — ${recon.visitRef}`;

      const onDay = fundingOn(
        recon.serviceUserId,
        recon.approvedBillStart ?? recon.plannedStartDateTime,
      );
      // RP-28: the visit's charge is billed as the typed charge shares stored when it was priced (one per
      // payer: funding line, funder, exact amount, card), copied as they are. RP-18: every share must name
      // a funding line in force on the visit's day; zero tolerance: the shares must add up to the charge.
      const shareCheck = issues.length
        ? null
        : this.invoiceSharesForVisit(recon, sharesByRecon.get(recon.id) ?? [], onDay);
      if (shareCheck?.issue) issues.push(shareCheck.issue);

      if (issues.length || !shareCheck) {
        exceptionCount += 1;
        lineData.push({
          invoiceRunId: id,
          visitReconciliationId: recon.id,
          serviceUserId: recon.serviceUserId,
          serviceUserFundingId: null,
          funderId: null,
          lineType: InvoiceRunLineType.VISIT_CHARGE,
          description: chargeLabel,
          minutes: recon.billableMinutes,
          amount: 0,
          chargeCardId: recon.chargeCardId,
          visitRef: recon.visitRef,
          exceptionMessage: issues.join('; '),
        });
        continue;
      }

      for (const share of shareCheck.shares) {
        if (share.amount.isZero()) continue;
        if (share.funderId) funderIds.add(share.funderId);
        const funderName = onDay.all.find((l) => l.id === share.serviceUserFundingId)?.funder?.name ?? null;
        lineData.push({
          invoiceRunId: id,
          visitReconciliationId: recon.id,
          serviceUserId: recon.serviceUserId,
          serviceUserFundingId: share.serviceUserFundingId,
          funderId: share.funderId,
          lineType: InvoiceRunLineType.VISIT_CHARGE,
          description: funderName ? `${chargeLabel} (${funderName})` : chargeLabel,
          minutes: recon.billableMinutes,
          splitPercent: share.splitPercent,
          amount: share.amount,
          chargeCardId: share.chargeCardId ?? recon.chargeCardId,
          visitRef: recon.visitRef,
          exceptionMessage: null,
        });
      }
    }

    exceptionCount += await this.addLateCancellationLines({
      runId: id,
      lineData,
      serviceUserIds,
      funderIds,
      periodStartBound,
      periodEndBound,
      openWindows,
      runCadence,
      timeZone,
    });

    // Timebank hours of the finished weeks, and visits paid from hours already charged (after the
    // visit lines, which it reads).
    exceptionCount += await this.invoiceTimebank.addLines({
      runId: id,
      lineData,
      serviceUserIds,
      funderIds,
      periodEndIso,
      runCadence,
      timeZone,
    });

    // RP-19: the charges agreed with the client (set-up fee, mileage, extras, discounts), after the
    // visit lines, which a percentage discount reads.
    exceptionCount += await this.addAgreedChargeLines({
      runId: id,
      lineData,
      serviceUserIds,
      funderIds,
      periodStartIso,
      periodEndIso,
      openWindows,
      runCadence,
      timeZone,
      visitDayByReconciliation: new Map(
        eligibleRecons.map((r) => [r.id, dayKeyInTimeZone(r.approvedBillStart ?? r.plannedStartDateTime, timeZone)]),
      ),
    });

    const netTotal = sumLineAmounts(lineData);
    let exportStatus: BillingRunExportStatus =
      BillingRunExportStatus.NOT_STARTED;
    if (lineData.length > 0 && exceptionCount === 0) {
      exportStatus = BillingRunExportStatus.READY_TO_RENDER;
    }

    await lease.renew();
    await this.prisma.$transaction(async (tx) => {
      // The result is written only while this calculation still holds the run (RP-25): a
      // calculation whose lease was released, or a run moved on by someone else, writes nothing.
      await transitionInvoiceRun(tx, {
        id,
        from: InvoiceRunStatus.CALCULATING,
        to:
          exceptionCount > 0
            ? InvoiceRunStatus.EXCEPTION_FOUND
            : lineData.length
              ? InvoiceRunStatus.READY_FOR_REVIEW
              : InvoiceRunStatus.DRAFT,
        where: { calculationToken: lease.token },
        data: {
          ...CLEARED_CALCULATION_LEASE,
          lastCalculationError: null,
          lastCalculationErrorAt: null,
          serviceUserCount: serviceUserIds.size,
          funderCount: funderIds.size,
          netTotal,
          exceptionCount,
          exportStatus,
          cadenceExclusions: cadenceExclusions
            ? (cadenceExclusions as unknown as Prisma.InputJsonValue)
            : Prisma.DbNull,
        },
        conflictMessage:
          'This calculation no longer holds the invoice run (it took too long or the run was changed). Calculate the run again.',
      });
      // RP-37: an approval asked for the previous lines can no longer be given.
      await this.approvals?.supersedePending(tx, ApprovalKind.INVOICE_RUN, id, userId, 'The run was calculated again');
      await tx.invoiceRunClaim.deleteMany({ where: { invoiceRunId: id } });
      await tx.invoiceRunLine.deleteMany({ where: { invoiceRunId: id } });
      if (lineData.length) {
        await tx.invoiceRunLine.createMany({ data: lineData });
      }
      // RP-22: the run claims what its lines bill, in the same transaction. If another run claimed
      // any of it first, this throws (409, naming them) and nothing above is kept. RP-23: exception
      // lines claim nothing, so their visits stay free for the next run.
      await claimForRun(
        tx,
        id,
        claimsForRunLines(lineData, await loadChargedWeekCounts(tx, lineData), {
          claimsExceptions: false,
        }),
      );
      await this.syncInvoiceDocuments(
        tx,
        id,
        [...serviceUserIds],
      );
      await recordInvoiceRunAuditEvent(tx, {
        invoiceRunId: id,
        action: InvoiceRunAuditAction.CALCULATED,
        actorUserId: userId,
        detail: `${serviceUserIds.size} service user${serviceUserIds.size === 1 ? '' : 's'} · ${formatMoney(netTotal.toFixed(2))}`,
        metadata: {
          serviceUserCount: serviceUserIds.size,
          funderCount: funderIds.size,
          netTotal: netTotal.toFixed(2),
          exceptionCount,
        },
      });
    }, CALCULATION_WRITE_TRANSACTION);
  }

  /**
   * BL-3: visits dated in the run's period that it cannot bill: still waiting for approval, or already
   * on another invoice run. Waiting visits of people invoiced on the other cadence are counted apart:
   * approving them does not put them on this run (RP-29 names those already approved).
   */
  private async visitsNotOnRun(run: {
    id: string;
    periodStart: Date;
    periodEnd: Date;
  }): Promise<{ waitingForApproval: number; waitingOtherCadence: number; onAnotherRun: number }> {
    const timeZone = await this.orgSettings.getOperationalTimezone();
    const gte = operationalDayBounds(run.periodStart.toISOString().slice(0, 10), timeZone).start;
    const lte = operationalDayBounds(run.periodEnd.toISOString().slice(0, 10), timeZone).end;
    const [waiting, elsewhere] = await Promise.all([
      this.prisma.visitReconciliation.findMany({
        where: { status: { in: INVOICE_WAITING_RECON }, plannedStartDateTime: { gte, lte } },
        select: { serviceUserId: true },
      }),
      this.prisma.visitReconciliation.findMany({
        where: {
          status: { in: [...INVOICE_ELIGIBLE_RECON, VisitReconciliationStatus.LOCKED] },
          approvedBillStart: { gte, lte },
          OR: [{ includedInInvoiceRunId: { not: null } }, { invoiceRunClaim: { isNot: null } }],
          NOT: { OR: [{ includedInInvoiceRunId: run.id }, { invoiceRunClaim: { is: { invoiceRunId: run.id } } }] },
        },
        select: { serviceUserId: true },
      }),
    ]);
    const cadence = resolveInvoiceRunCadence(run.periodStart, run.periodEnd);
    const people = cadence
      ? await this.prisma.serviceUser.findMany({
          where: { id: { in: [...new Set([...waiting, ...elsewhere].map((v) => v.serviceUserId))] } },
          select: { id: true, invoiceBillingFrequency: true },
        })
      : [];
    const frequency = new Map(people.map((p) => [p.id, p.invoiceBillingFrequency]));
    const forThisRun = (v: { serviceUserId: string }) =>
      !cadence || (frequency.get(v.serviceUserId) ?? BillingFrequency.WEEKLY) === cadence;
    const waitingForApproval = waiting.filter(forThisRun).length;
    return {
      waitingForApproval,
      waitingOtherCadence: waiting.length - waitingForApproval,
      onAnotherRun: elsewhere.filter(forThisRun).length,
    };
  }

  /**
   * RP-29: the people a weekly / monthly run leaves out because their invoice frequency is another
   * cadence, from their approved visits dated in the run's period: name, frequency and visit count.
   */
  private async describeCadenceExclusions(
    excluded: Array<{ serviceUserId: string }>,
    cadenceBySu: Map<string, BillingFrequency>,
    runCadence: 'WEEKLY' | 'MONTHLY',
  ): Promise<InvoiceRunCadenceExclusions> {
    const visits = new Map<string, number>();
    for (const r of excluded) visits.set(r.serviceUserId, (visits.get(r.serviceUserId) ?? 0) + 1);
    const people = visits.size
      ? await this.prisma.serviceUser.findMany({
          where: { id: { in: [...visits.keys()] } },
          select: { id: true, firstName: true, lastName: true, preferredName: true, serviceUserNumber: true },
        })
      : [];
    const serviceUsers = people
      .map((p) => ({
        serviceUserId: p.id,
        name: p.preferredName?.trim() || `${p.firstName} ${p.lastName}`.trim(),
        serviceUserNumber: p.serviceUserNumber ?? null,
        invoiceBillingFrequency: cadenceBySu.get(p.id) ?? BillingFrequency.WEEKLY,
        approvedVisits: visits.get(p.id) ?? 0,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { runCadence, count: serviceUsers.length, serviceUsers };
  }

  /**
   * RP-19: lines for the ACTIVE charges agreed with the client (see invoice-agreed-charges.util.ts).
   *
   * - People follow the run's cadence filter, like their visits.
   * - A £ occurrence already claimed by another run is left out (the claim is checked again, under the
   *   claim lock and the unique key, when the lines are written); an occurrence before the period is a
   *   late charge unless another open run's period covers its day.
   * - The payer is the charge's funding line, or the person's primary line, as in force on the
   *   occurrence's first day (the dated resolver, RP-18); funderId follows the line, so the run's single
   *   bill-to resolver addresses it. A missing / not-in-force payer or a charge with no amount is an
   *   exception line (it claims nothing and goes to the next run once fixed, RP-23).
   * Returns the number of exception lines added.
   */
  private async addAgreedChargeLines(ctx: {
    runId: string;
    lineData: Prisma.InvoiceRunLineCreateManyInput[];
    serviceUserIds: Set<string>;
    funderIds: Set<string>;
    periodStartIso: string;
    periodEndIso: string;
    openWindows: Array<{ start: Date; end: Date }>;
    runCadence: 'WEEKLY' | 'MONTHLY' | null;
    timeZone: string;
    visitDayByReconciliation: Map<string, string>;
  }): Promise<number> {
    let charges = await this.prisma.serviceUserAgreedCharge.findMany({
      where: {
        status: 'ACTIVE',
        deletedAt: null,
        effectiveFrom: { lte: new Date(`${ctx.periodEndIso}T00:00:00.000Z`) },
        serviceUser: { deletedAt: null },
      },
      orderBy: [{ serviceUserId: 'asc' }, { effectiveFrom: 'asc' }, { createdAt: 'asc' }],
    });
    if (!charges.length) return 0;

    if (ctx.runCadence) {
      const cadence = new Map(
        (
          await this.prisma.serviceUser.findMany({
            where: { id: { in: [...new Set(charges.map((c) => c.serviceUserId))] } },
            select: { id: true, invoiceBillingFrequency: true },
          })
        ).map((s) => [s.id, s.invoiceBillingFrequency]),
      );
      charges = charges.filter((c) => (cadence.get(c.serviceUserId) ?? BillingFrequency.WEEKLY) === ctx.runCadence);
      if (!charges.length) return 0;
    }

    const claimedElsewhere = new Set(
      (
        await this.prisma.invoiceRunClaim.findMany({
          where: { agreedChargeId: { in: charges.map((c) => c.id) }, invoiceRunId: { not: ctx.runId } },
          select: { claimKey: true },
        })
      ).map((c) => c.claimKey),
    );
    const fundingOn = await this.loadInvoiceFundingResolver(
      charges.map((c) => c.serviceUserId),
      ctx.timeZone,
    );
    const dayStart = (dayIso: string) => operationalDayBounds(dayIso, ctx.timeZone).start;
    const coveredByAnotherOpenRun = (dayIso: string) => {
      const at = dayStart(dayIso);
      return ctx.openWindows.some((w) => at >= w.start && at <= w.end);
    };
    /** The payer line of a charge on a day, or why there is none. */
    const payerOn = (
      c: (typeof charges)[number],
      dayIso: string,
    ): { line: InvoiceFundingLine | null; issue: string | null } => {
      const onDay = fundingOn(c.serviceUserId, dayStart(dayIso));
      if (c.serviceUserFundingId) {
        const line = onDay.inForce.find((l) => l.id === c.serviceUserFundingId);
        if (line) return { line, issue: null };
        const named = onDay.all.find((l) => l.id === c.serviceUserFundingId);
        return {
          line: null,
          issue: `${c.description}: its payer (${named ? fundingLineName(named) : 'a funding line that has been removed'}) has no funding in force on ${dayIso}. Add the dates to the funding line (Funding tab)`,
        };
      }
      const primary = onDay.inForce.find((l) => l.isPrimary) ?? (onDay.inForce.length === 1 ? onDay.inForce[0] : null);
      if (primary) return { line: primary, issue: null };
      return {
        line: null,
        issue: `${c.description}: ${
          onDay.inForce.length
            ? `no primary funding line on ${dayIso} to bill it to. Mark the payer as primary (Funding tab)`
            : (invoiceFundingIssue(onDay, fundingLineName) ?? `No funding in force on ${dayIso}`)
        }`,
      };
    };

    let exceptions = 0;
    const push = (
      c: (typeof charges)[number],
      occurrenceKey: string,
      description: string,
      amount: Prisma.Decimal,
      line: InvoiceFundingLine | null,
      issue: string | null,
    ) => {
      if (issue) exceptions += 1;
      ctx.serviceUserIds.add(c.serviceUserId);
      if (!issue && line?.funderId) ctx.funderIds.add(line.funderId);
      ctx.lineData.push({
        invoiceRunId: ctx.runId,
        serviceUserId: c.serviceUserId,
        serviceUserFundingId: line?.id ?? null,
        funderId: line?.funderId ?? null,
        lineType: InvoiceRunLineType.AGREED_CHARGE,
        agreedChargeId: c.id,
        agreedChargeOccurrence: new Date(`${occurrenceKey}T00:00:00.000Z`),
        description,
        amount: issue ? 0 : amount,
        exceptionMessage: issue,
      });
    };

    // £ charges (set-up fee, mileage, other extras, £ discounts): one line per occurrence.
    const percentCharges: typeof charges = [];
    for (const c of charges) {
      if (isPercentageDiscount(c)) {
        percentCharges.push(c);
        continue;
      }
      const amount = agreedChargeAmount(c);
      const occurrences = agreedChargeOccurrences(c, ctx.periodEndIso).filter(
        (o) =>
          !claimedElsewhere.has(agreedChargeClaimKey(c.id, o.key)) &&
          (o.dayIso >= ctx.periodStartIso || !coveredByAnotherOpenRun(o.dayIso)),
      );
      for (const o of occurrences) {
        const late = o.dayIso < ctx.periodStartIso;
        const description = agreedChargeLineDescription(c, o, late);
        if (amount == null) {
          push(c, o.key, description, new Prisma.Decimal(0), null, `${c.description}: no amount recorded for this agreed charge`);
          continue;
        }
        if (amount.isZero()) continue;
        const payer = payerOn(c, o.dayIso);
        push(c, o.key, description, amount, payer.line, payer.issue);
      }
    }

    // Percentage discounts: a share of what this run bills the discount's payer line.
    if (percentCharges.length) {
      const chargeById = new Map(charges.map((c) => [c.id, c]));
      const isPrimaryLine = new Map<string, boolean>();
      for (const c of percentCharges) {
        for (const l of fundingOn(c.serviceUserId, dayStart(ctx.periodEndIso)).all) isPrimaryLine.set(l.id, l.isPrimary);
      }
      for (const c of percentCharges) {
        const oneOff = c.frequency === 'ONE_OFF';
        const occurrenceKey = oneOff ? c.effectiveFrom.toISOString().slice(0, 10) : ctx.periodStartIso;
        if (claimedElsewhere.has(agreedChargeClaimKey(c.id, occurrenceKey))) continue;
        const base = new Map<string, Prisma.Decimal>();
        for (const l of ctx.lineData) {
          if (l.serviceUserId !== c.serviceUserId || l.exceptionMessage || !l.serviceUserFundingId) continue;
          if (c.serviceUserFundingId ? l.serviceUserFundingId !== c.serviceUserFundingId : !isPrimaryLine.get(l.serviceUserFundingId)) {
            continue;
          }
          let counts = false;
          if (l.lineType === InvoiceRunLineType.VISIT_CHARGE && !oneOff && l.visitReconciliationId) {
            const day = ctx.visitDayByReconciliation.get(l.visitReconciliationId);
            counts = Boolean(day && agreedChargeCoversDay(c, day));
          } else if (l.lineType === InvoiceRunLineType.AGREED_CHARGE && l.agreedChargeId) {
            const other = chargeById.get(l.agreedChargeId);
            const occ = l.agreedChargeOccurrence ? new Date(l.agreedChargeOccurrence).toISOString().slice(0, 10) : null;
            counts = Boolean(
              other &&
                other.kind !== 'DISCOUNT' &&
                (oneOff ? other.frequency === 'ONE_OFF' : other.frequency !== 'ONE_OFF') &&
                occ &&
                (oneOff || agreedChargeCoversDay(c, occ)),
            );
          }
          if (!counts) continue;
          base.set(
            l.serviceUserFundingId,
            (base.get(l.serviceUserFundingId) ?? new Prisma.Decimal(0)).plus(new Prisma.Decimal(l.amount as Prisma.Decimal.Value)),
          );
        }
        for (const [fundingId, baseAmount] of base) {
          if (!baseAmount.gt(0)) continue;
          const discount = percentageDiscountAmount(baseAmount, c.percent!);
          if (discount.isZero()) continue;
          // The base lines were billed to this line, so it is one of the person's funding lines.
          const line = fundingOn(c.serviceUserId, dayStart(ctx.periodEndIso)).all.find((x) => x.id === fundingId);
          if (!line) continue;
          push(
            c,
            occurrenceKey,
            `${c.description.trim()} (${new Prisma.Decimal(c.percent!).toFixed()}% of ${formatMoney(baseAmount.toFixed(2))})`,
            discount,
            line,
            null,
          );
        }
      }
    }
    return exceptions;
  }

  /**
   * RP-23: approval separates the clean lines from the exceptions. Exception lines (a visit or
   * cancellation that could not be priced, e.g. no funding) are taken off the run in the approval
   * transaction: they never claimed their visits, so those visits go to the next run (as late
   * charges) once fixed, and they can never be issued or marked as invoiced. Approving a run that
   * has any needs a reason; the lines taken off, with their messages, and the reason are recorded
   * (EXCEPTIONS_EXCLUDED). The run's totals and invoice documents are worked out again without them.
   */
  /**
   * RP-37: approving a run goes through the maker / checker mechanism (ApprovalsService). Pressing
   * Approve:
   *  - by someone who did not prepare the run (calculate it, or create it) and holds
   *    billing.invoice_runs.approve: the run is approved now (recorded as a second-person approval);
   *  - by someone who prepared it (or without the approve permission): a request waits in the
   *    Approvals queue for someone else; the run stays Ready for review;
   *  - when the organisation's policy needs no second person for this run's total: approved now and
   *    recorded as a single-person approval.
   * The checker approves exactly the lines and total that were asked for: recalculating the run
   * supersedes the request.
   */
  async approve(actor: RequestUser, id: string, dto?: ApproveInvoiceRunDto, meta?: RequestAuditMeta) {
    const outcome = await this.prisma.$transaction(async (tx) => {
      const run = await tx.invoiceRun.findUnique({ where: { id } });
      if (!run) throw new NotFoundException('Invoice run not found');
      if (run.status !== InvoiceRunStatus.READY_FOR_REVIEW && run.status !== InvoiceRunStatus.EXCEPTION_FOUND) {
        throw new BadRequestException('Only runs ready for review can be approved');
      }
      const reason = dto?.exceptionsReason?.trim() || null;
      if (run.exceptionCount > 0 && (!reason || reason.length < 5)) {
        throw new BadRequestException(
          `This run has ${run.exceptionCount} exception line${run.exceptionCount === 1 ? '' : 's'}. ` +
            'Approving takes them off the run and leaves their visits for the next run: give a reason (at least 5 characters).',
        );
      }
      const snapshot = await this.approvalSnapshot(tx, run, reason);
      return this.approvals.request(tx, {
        kind: ApprovalKind.INVOICE_RUN,
        subjectType: 'InvoiceRun',
        subjectId: id,
        title: ['Invoice run', run.periodLabel].join(' · '),
        amount: run.netTotal,
        snapshot,
        locationId: null,
        actor,
        preparedByIds: await this.runPreparers(tx, run),
        reason,
        actorApproves: true,
        meta,
      });
    });
    const view = await this.getById(id);
    return {
      ...view,
      message:
        outcome.outcome === 'APPLIED'
          ? 'Invoice run approved'
          : 'Sent for approval: someone other than the people who prepared this run must approve it',
      approval: { outcome: outcome.outcome, requestId: outcome.request.id },
    };
  }

  /**
   * RP-37: who prepared the run (none of them may approve it): whoever calculated it last, and who
   * created it. Latest first.
   */
  private async runPreparers(
    tx: Prisma.TransactionClient,
    run: { id: string; createdById: string | null },
  ): Promise<string[]> {
    const calculated = await tx.invoiceRunAuditEvent.findFirst({
      where: { invoiceRunId: run.id, action: InvoiceRunAuditAction.CALCULATED, actorUserId: { not: null } },
      orderBy: { occurredAt: 'desc' },
      select: { actorUserId: true },
    });
    return [calculated?.actorUserId, run.createdById].filter((v): v is string => Boolean(v));
  }

  /**
   * RP-37: what a checker approves on a run: its number, period, status, total, counts and a
   * fingerprint of every line (id, amount, exception), plus the reason given for leaving exception
   * lines off. Recalculating rewrites the lines, so the fingerprint changes.
   */
  private async approvalSnapshot(
    tx: Prisma.TransactionClient,
    run: {
      id: string;
      invoiceNumber: string | null;
      periodStart: Date;
      periodEnd: Date;
      status: InvoiceRunStatus;
      netTotal: Prisma.Decimal;
      exceptionCount: number;
    },
    exceptionsReason: string | null,
  ): Promise<ApprovalSnapshot> {
    const lines = await tx.invoiceRunLine.findMany({
      where: { invoiceRunId: run.id },
      select: { id: true, amount: true, exceptionMessage: true },
    });
    const fingerprint = createHash('sha256')
      .update(
        lines
          .map((l) => `${l.id}|${l.amount.toFixed(2)}|${l.exceptionMessage ?? ''}`)
          .sort()
          .join('\n'),
      )
      .digest('hex');
    return {
      invoiceRunId: run.id,
      invoiceNumber: run.invoiceNumber,
      periodStart: run.periodStart.toISOString().slice(0, 10),
      periodEnd: run.periodEnd.toISOString().slice(0, 10),
      status: run.status,
      netTotal: run.netTotal.toFixed(2),
      lineCount: lines.length,
      exceptionCount: run.exceptionCount,
      linesFingerprint: fingerprint,
      exceptionsReason,
    };
  }

  /** RP-37: the run's approval requests (pending one first) and whether this user can decide. */
  async approvalState(actor: RequestUser, id: string) {
    const run = await this.prisma.invoiceRun.findUnique({ where: { id }, select: { id: true, createdById: true } });
    if (!run) throw new NotFoundException('Invoice run not found');
    const history = await this.approvals.historyFor(actor, ApprovalKind.INVOICE_RUN, id);
    const preparedByIds = await this.runPreparers(this.prisma as unknown as Prisma.TransactionClient, run);
    const policy = await this.approvals.policyLine(ApprovalKind.INVOICE_RUN);
    return {
      data: {
        pending: history.find((h) => h.status === 'PENDING') ?? null,
        history,
        preparedByMe: preparedByIds.includes(actor.id),
        canApprovePermission: hasPermission(actor, APPROVAL_KIND_INFO.INVOICE_RUN.approvePermission),
        policy,
      },
    };
  }

  /** RP-37 handler: the invoice run approval kind. */
  private registerApprovalHandler() {
    this.approvals.register({
      kind: ApprovalKind.INVOICE_RUN,
      currentSnapshot: async (tx, request) => {
        const run = await tx.invoiceRun.findUnique({ where: { id: request.subjectId } });
        if (!run) return null;
        if (run.status !== InvoiceRunStatus.READY_FOR_REVIEW && run.status !== InvoiceRunStatus.EXCEPTION_FOUND) return null;
        const asked = request.snapshot as { exceptionsReason?: string | null };
        return this.approvalSnapshot(tx, run, asked.exceptionsReason ?? null);
      },
      apply: async (tx, request, ctx) => {
        const asked = request.snapshot as { exceptionsReason?: string | null };
        await this.approveRun(tx, request.subjectId, ctx.approverId ?? request.requestedById, asked.exceptionsReason ?? null, ctx.at, request.id);
      },
      link: (request) => `/billing/invoice-runs/${request.subjectId}`,
    });
  }

  /**
   * The approval itself, inside the decision's transaction (called by the RP-37 handler only):
   * Ready for review / Exception found -> Approved, exception lines taken off (reason required),
   * charges frozen (RP-24), one-off agreed charges invoiced (RP-19), audited.
   */
  async approveRun(
    tx: Prisma.TransactionClient,
    id: string,
    approverId: string,
    exceptionsReason: string | null,
    approvedAt: Date,
    approvalRequestId?: string,
  ) {
    const reason = exceptionsReason?.trim() || null;
    await transitionInvoiceRun(tx, {
      id,
      from: [InvoiceRunStatus.READY_FOR_REVIEW, InvoiceRunStatus.EXCEPTION_FOUND],
      to: InvoiceRunStatus.APPROVED,
      data: { approvedAt, approvedById: approverId },
    });
    const excluded = await this.excludeExceptionLines(tx, id, approverId, reason, approvedAt);
    // BL-4: these are invoices from here on, so they get their numbers now.
    await this.assignInvoiceNumbers(tx, id);
    // L4-M6-011: a visit whose charge changed after the run was calculated would be frozen at an amount
    // the invoice does not show. Nothing is approved; the run must be calculated again.
    await this.assertLinesMatchCurrentCharges(tx, id);
    // RP-24: from approval on, the charge of every visit the run bills is frozen.
    await this.lockChargesOfRun(tx, id, approvedAt);
    // RP-19: a one-off agreed charge the run bills is now invoiced (never billed again).
    await this.markOneOffAgreedChargesInvoiced(tx, id, approvedAt);
    const metadata = {
      ...(excluded ? { exceptionsExcluded: excluded, reason } : {}),
      ...(approvalRequestId ? { approvalRequestId } : {}),
    };
    await recordInvoiceRunAuditEvent(tx, {
      invoiceRunId: id,
      action: InvoiceRunAuditAction.APPROVED,
      actorUserId: approverId,
      occurredAt: approvedAt,
      ...(excluded
        ? { detail: `${excluded} exception line${excluded === 1 ? '' : 's'} left for the next run` }
        : {}),
      ...(Object.keys(metadata).length ? { metadata } : {}),
    });
  }

  /** RP-34: Sent / Part paid / Paid from the run's (non-void) invoices: payments and credits against totals. */
  private async syncPaymentProgress(tx: Prisma.TransactionClient, id: string): Promise<void> {
    const run = await tx.invoiceRun.findUnique({
      where: { id },
      include: { documents: { where: { status: { not: 'VOID' } } } },
    });
    const progress: InvoiceRunStatus[] = [InvoiceRunStatus.SENT, InvoiceRunStatus.PART_PAID, InvoiceRunStatus.PAID];
    if (!run || !progress.includes(run.status)) return;
    const zero = new Prisma.Decimal(0);
    const documents = run.documents ?? [];
    const settled = documents.reduce((t, d) => t.plus(d.paidAmount).plus(d.creditedAmount), zero);
    const outstanding = documents.reduce(
      (t, d) => t.plus(Prisma.Decimal.max(zero, new Prisma.Decimal(d.total).minus(d.paidAmount).minus(d.creditedAmount))),
      zero,
    );
    const next = settled.lte(0) ? InvoiceRunStatus.SENT : outstanding.lte(0) ? InvoiceRunStatus.PAID : InvoiceRunStatus.PART_PAID;
    if (next !== run.status) await transitionInvoiceRun(tx, { id, from: run.status, to: next });
  }

  /** L4-M6-011: every billed visit line still equals the visit's current payer share. */
  private async assertLinesMatchCurrentCharges(tx: Prisma.TransactionClient, id: string): Promise<void> {
    const lines = await tx.invoiceRunLine.findMany({
      where: { invoiceRunId: id, exceptionMessage: null, lineType: InvoiceRunLineType.VISIT_CHARGE, visitReconciliationId: { not: null } },
      select: { visitReconciliationId: true, serviceUserFundingId: true, amount: true, visitRef: true },
    });
    if (!lines.length) return;
    const shares = await tx.visitChargeShare.findMany({
      where: { visitReconciliationId: { in: [...new Set(lines.map((l) => l.visitReconciliationId!))] } },
      select: { visitReconciliationId: true, serviceUserFundingId: true, amount: true },
    });
    const shareOf = new Map(shares.map((sh) => [`${sh.visitReconciliationId}|${sh.serviceUserFundingId}`, sh.amount]));
    const changed = lines.filter((l) => {
      const now = shareOf.get(`${l.visitReconciliationId}|${l.serviceUserFundingId}`);
      return now === undefined || !new Prisma.Decimal(now).equals(l.amount);
    });
    if (changed.length) {
      throw new ConflictException(
        `The charge of ${changed.length === 1 ? `visit ${changed[0]!.visitRef ?? ''}` : `${changed.length} visits`} changed after this run was calculated. Nothing was approved: calculate the run again.`,
      );
    }
  }

  /**
   * RP-19: inside the approval transaction, every one-off agreed charge the run bills moves ACTIVE ->
   * INVOICED with this run, guarded on its status: if one was cancelled or invoiced elsewhere since the
   * run was calculated, nothing is approved (409) and the run must be calculated again.
   */
  private async markOneOffAgreedChargesInvoiced(tx: Prisma.TransactionClient, id: string, at: Date): Promise<void> {
    const lines = await tx.invoiceRunLine.findMany({
      where: {
        invoiceRunId: id,
        lineType: InvoiceRunLineType.AGREED_CHARGE,
        exceptionMessage: null,
        agreedCharge: { is: { frequency: 'ONE_OFF' } },
      },
      select: { agreedChargeId: true },
    });
    const ids = [...new Set(lines.map((l) => l.agreedChargeId).filter((v): v is string => Boolean(v)))];
    if (!ids.length) return;
    const moved = await tx.serviceUserAgreedCharge.updateMany({
      where: { id: { in: ids }, status: 'ACTIVE', deletedAt: null },
      data: { status: 'INVOICED', invoicedAt: at, invoiceRunId: id },
    });
    if (moved.count !== ids.length) {
      throw new ConflictException(
        'An agreed charge on this run was cancelled or invoiced on another run after the run was calculated. Nothing was approved: calculate the run again.',
      );
    }
  }

  /**
   * Takes a run's exception lines off it (inside the approval transaction) and works out its totals
   * and documents again. Returns how many lines were taken off. Refuses (400) without a reason.
   */
  private async excludeExceptionLines(
    tx: Prisma.TransactionClient,
    id: string,
    userId: string,
    reason: string | null,
    at: Date,
  ): Promise<number> {
    const exceptionLines = await tx.invoiceRunLine.findMany({
      where: { invoiceRunId: id, exceptionMessage: { not: null } },
      select: {
        id: true,
        lineType: true,
        serviceUserId: true,
        visitReconciliationId: true,
        scheduledJobCancellationId: true,
        timebankWeekStart: true,
        visitRef: true,
        description: true,
        amount: true,
        exceptionMessage: true,
      },
    });
    if (!exceptionLines.length) return 0;
    if (!reason || reason.length < 5) {
      throw new BadRequestException(
        `This run has ${exceptionLines.length} exception line${exceptionLines.length === 1 ? '' : 's'}. ` +
          'Approving takes them off the run and leaves their visits for the next run: give a reason (at least 5 characters).',
      );
    }

    await tx.invoiceRunLine.deleteMany({
      where: { invoiceRunId: id, exceptionMessage: { not: null } },
    });
    const remaining = await tx.invoiceRunLine.findMany({
      where: { invoiceRunId: id },
      select: {
        serviceUserId: true,
        funderId: true,
        amount: true,
        visitReconciliationId: true,
        scheduledJobCancellationId: true,
      },
    });
    // Exception lines claim nothing (RP-22/23); a claim left by an older calculation on a visit
    // that now has no line on the run is released too.
    const stillBilledRecons = new Set(remaining.map((l) => l.visitReconciliationId).filter(Boolean));
    const stillBilledCancellations = new Set(
      remaining.map((l) => l.scheduledJobCancellationId).filter(Boolean),
    );
    const releaseRecons = [
      ...new Set(
        exceptionLines
          .map((l) => l.visitReconciliationId)
          .filter((v): v is string => Boolean(v) && !stillBilledRecons.has(v)),
      ),
    ];
    const releaseCancellations = [
      ...new Set(
        exceptionLines
          .map((l) => l.scheduledJobCancellationId)
          .filter((v): v is string => Boolean(v) && !stillBilledCancellations.has(v)),
      ),
    ];
    if (releaseRecons.length || releaseCancellations.length) {
      await tx.invoiceRunClaim.deleteMany({
        where: {
          invoiceRunId: id,
          OR: [
            { visitReconciliationId: { in: releaseRecons } },
            { scheduledJobCancellationId: { in: releaseCancellations } },
          ],
        },
      });
    }

    const serviceUserIds = new Set(remaining.map((l) => l.serviceUserId));
    const funderIds = new Set(remaining.map((l) => l.funderId).filter(Boolean));
    await tx.invoiceRun.update({
      where: { id },
      data: {
        serviceUserCount: serviceUserIds.size,
        funderCount: funderIds.size,
        netTotal: sumLineAmounts(remaining),
        exceptionCount: 0,
        exportStatus: remaining.length
          ? BillingRunExportStatus.READY_TO_RENDER
          : BillingRunExportStatus.NOT_STARTED,
      },
    });
    // RP-34: invoices follow the remaining lines per person and payer (a payer whose every line was an
    // exception has no invoice on this run).
    await this.syncInvoiceDocuments(tx, id, [...serviceUserIds]);

    await recordInvoiceRunAuditEvent(tx, {
      invoiceRunId: id,
      action: InvoiceRunAuditAction.EXCEPTIONS_EXCLUDED,
      actorUserId: userId,
      occurredAt: at,
      detail: `${exceptionLines.length} exception line${exceptionLines.length === 1 ? '' : 's'} left for the next run: ${reason}`,
      metadata: {
        reason,
        lines: exceptionLines.map((l) => ({
          lineType: l.lineType,
          serviceUserId: l.serviceUserId,
          visitReconciliationId: l.visitReconciliationId,
          scheduledJobCancellationId: l.scheduledJobCancellationId,
          timebankWeekStart: l.timebankWeekStart?.toISOString().slice(0, 10) ?? null,
          visitRef: l.visitRef,
          description: l.description,
          amount: l.amount.toFixed(2),
          exceptionMessage: l.exceptionMessage,
        })),
      },
    });
    return exceptionLines.length;
  }

  /**
   * Delete every invoice run (destructive reset). Payment allocations reference runs with an
   * FK Restrict, so they are cleared first; reconciliations auto-unlink (SetNull) and run lines
   * cascade. Affected payments are reset to unmatched.
   */
  async deleteAll() {
    // Test reset only: refused in production and unless the server opts in (SI-06).
    assertFinancialResetEnvironment();
    const deleted = await this.prisma.$transaction(async (tx) => {
      // RP-37: issued runs are protected by database triggers; a test reset opens the switch.
      await allowFinancialResetInTransaction(tx);
      // RP-19: one-off agreed charges invoiced by the deleted runs are owed again.
      await tx.serviceUserAgreedCharge.updateMany({
        where: { status: 'INVOICED', invoiceRunId: { not: null } },
        data: { status: 'ACTIVE', invoicedAt: null, invoiceRunId: null },
      });
      await tx.paymentAllocation.deleteMany({});
      await tx.payment.updateMany({
        data: { matchedAmount: 0, matchStatus: PaymentMatchStatus.UNMATCHED },
      });
      const result = await tx.invoiceRun.deleteMany({});
      return result.count;
    });
    return {
      message: `Deleted ${deleted} invoice run${deleted === 1 ? '' : 's'}`,
      data: { deleted },
    };
  }

  /**
   * Visits cancelled with a Charge decision (Job Cancellation rules) in the period, as
   * LATE_CANCELLATION lines: priced like a delivered visit of the planned length × the charge
   * percent, split between funders like a visit. Returns how many had a problem.
   */
  private async addLateCancellationLines(ctx: {
    runId: string;
    lineData: Prisma.InvoiceRunLineCreateManyInput[];
    serviceUserIds: Set<string>;
    funderIds: Set<string>;
    periodStartBound: Date;
    periodEndBound: Date;
    openWindows: Array<{ start: Date; end: Date }>;
    runCadence: 'WEEKLY' | 'MONTHLY' | null;
    timeZone: string;
  }): Promise<number> {
    const rows = (
      await this.prisma.scheduledJobCancellation.findMany({
        where: {
          chargeDecision: 'CHARGE',
          reinstatedAt: null,
          includedInInvoiceRunId: null,
          // RP-22: not claimed by another run.
          OR: [
            { invoiceRunClaim: { is: null } },
            { invoiceRunClaim: { is: { invoiceRunId: ctx.runId } } },
          ],
          scheduledJob: {
            deletedAt: null,
            scheduledStartDateTime: { lte: ctx.periodEndBound },
          },
        },
        include: {
          scheduledJob: {
            select: {
              jobName: true,
              status: true,
              scheduledStartDateTime: true,
              scheduledEndDateTime: true,
              estimatedDurationMinutes: true,
              requiredCarers: true,
            },
          },
        },
        orderBy: { scheduledJob: { scheduledStartDateTime: 'asc' } },
      })
    ).filter((c) => {
      const start = c.scheduledJob.scheduledStartDateTime;
      // Only cancellations recorded under the timebank / billing rule, still cancelled or called off.
      if (!isTimebankChargeableCancellation(c)) return false;
      if (c.scheduledJob.status !== 'CANCELLED' && c.scheduledJob.status !== 'CALLED_OFF') return false;
      return (
        start >= ctx.periodStartBound ||
        !ctx.openWindows.some((w) => start >= w.start && start <= w.end)
      );
    });
    if (!rows.length) return 0;

    let eligible = rows;
    if (ctx.runCadence) {
      const suIds = [...new Set(rows.map((r) => r.serviceUserId))];
      const cadence = new Map(
        (
          await this.prisma.serviceUser.findMany({
            where: { id: { in: suIds } },
            select: { id: true, invoiceBillingFrequency: true },
          })
        ).map((s) => [s.id, s.invoiceBillingFrequency]),
      );
      eligible = rows.filter(
        (r) => (cadence.get(r.serviceUserId) ?? BillingFrequency.WEEKLY) === ctx.runCadence,
      );
    }
    if (!eligible.length) return 0;

    const starts = eligible.map((r) => r.scheduledJob.scheduledStartDateTime.getTime());
    const bankHolidays = await loadBankHolidayDateSet(
      this.prisma,
      new Date(Math.min(...starts)),
      new Date(Math.max(...starts)),
      ctx.timeZone,
    );
    const isBankHolidayFn = (d: Date) => bankHolidays.has(dayKeyInTimeZone(d, ctx.timeZone));

    // RP-18: a cancelled visit is billed to the funding in force on its planned local day.
    const fundingOn = await this.loadInvoiceFundingResolver(
      eligible.map((c) => c.serviceUserId),
      ctx.timeZone,
    );

    let exceptions = 0;
    for (const c of eligible) {
      const job = c.scheduledJob;
      const percent = lateCancellationPercent(c.chargePercent, c.suggestedChargePercent);
      const minutes = lateCancellationMinutes(job);
      const carers = Math.max(1, job.requiredCarers ?? 1);
      const late = job.scheduledStartDateTime < ctx.periodStartBound;
      const when = `${operationalTodayIso(job.scheduledStartDateTime, ctx.timeZone)} ${job.scheduledStartDateTime.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: ctx.timeZone })}`;
      const description = lateCancellationDescription({
        jobName: job.jobName,
        when,
        noticeHours: c.noticeHours,
        percent,
        late,
      });

      const issues: string[] = [];
      let chargeCardId: string | null = null;
      let amount: number | null = null;
      try {
        // RP-18: the charge card of the funding in force on the cancelled visit's day.
        const dayFunding = fundingOn(c.serviceUserId, job.scheduledStartDateTime);
        const cardFunding = [...dayFunding.inForce].sort(
          (a, b) => Number(b.isPrimary) - Number(a.isPrimary) || a.splitPriority - b.splitPriority,
        )[0];
        const card = (
          await this.chargeCards.resolveForServiceUser(
            c.serviceUserId,
            dayFunding.all.length ? { fundingId: cardFunding?.id ?? null } : undefined,
          )
        ).data.chargeCard;
        if (!card) issues.push('Charge card missing');
        else {
          chargeCardId = card.id;
          amount = lateCancellationAmount({
            rules: card.rules ?? [],
            defaultChargeMethod: card.defaultChargeMethod ?? 'HOURLY_PRO_RATA',
            start: job.scheduledStartDateTime,
            minutes,
            carers,
            percent,
            isBankHolidayFn,
            timeZone: ctx.timeZone,
          });
          if (amount == null) issues.push('No charge rate on the charge card for this visit');
        }
      } catch (err) {
        issues.push(err instanceof Error ? err.message : 'Charge card could not be resolved');
      }

      ctx.serviceUserIds.add(c.serviceUserId);
      const base = {
        invoiceRunId: ctx.runId,
        visitReconciliationId: null,
        scheduledJobCancellationId: c.id,
        serviceUserId: c.serviceUserId,
        lineType: InvoiceRunLineType.LATE_CANCELLATION,
        minutes: minutes * carers,
        chargeCardId,
        visitRef: job.jobName,
      };

      const onDay = fundingOn(c.serviceUserId, job.scheduledStartDateTime);
      const splits = buildFundingSplits(onDay.inForce, { inForce: true });
      if (!splits.length) {
        issues.push(invoiceFundingIssue(onDay, fundingLineName) ?? 'No funding in force');
      }
      // RP-21: exact shares (largest remainder), and only when the split is complete for the day.
      const allocation = splits.length && !issues.length ? allocateFundingSplits(amount ?? 0, splits, onDay.dayKey) : null;
      if (allocation?.issue) issues.push(allocation.issue);

      if (issues.length) {
        exceptions += 1;
        ctx.lineData.push({
          ...base,
          serviceUserFundingId: splits[0]?.id ?? null,
          funderId: splits[0]?.funderId ?? null,
          description,
          amount: 0,
          exceptionMessage: issues.join('; '),
        });
        continue;
      }

      for (const share of allocation?.shares ?? []) {
        if (!share.amount.gt(0)) continue;
        const split = share.line;
        if (split.funderId) ctx.funderIds.add(split.funderId);
        ctx.lineData.push({
          ...base,
          serviceUserFundingId: split.id,
          funderId: split.funderId,
          description: split.funderName ? `${description} (${split.funderName})` : description,
          splitPercent: share.splitPercent,
          amount: share.amount,
          exceptionMessage: null,
        });
      }
    }
    return exceptions;
  }

  /**
   * RP-22: locking makes the run's claims final. Every visit, cancellation and timebank week its
   * lines bill must be claimed by this run (claims missing from runs calculated before claims
   * existed are taken now); if another run owns any, the lock fails with a 409 naming them and
   * nothing changes. Visits and cancellations are then marked as invoiced by this run, all of them.
   */
  async lock(userId: string, id: string) {
    const run = await this.prisma.invoiceRun.findUnique({ where: { id } });
    if (!run) throw new NotFoundException('Invoice run not found');
    if (run.status !== InvoiceRunStatus.APPROVED) {
      throw new BadRequestException('Approve the invoice run before locking');
    }

    await this.prisma.$transaction(async (tx) => {
      const lockedAt = new Date();
      // Guarded first: only the request that moves APPROVED -> LOCKED runs the lock's side effects.
      await transitionInvoiceRun(tx, {
        id,
        from: InvoiceRunStatus.APPROVED,
        to: InvoiceRunStatus.LOCKED,
        data: {
          lockedAt,
          lockedById: userId,
          approvedById: run.approvedById ?? userId,
          exportStatus: BillingRunExportStatus.EXPORTED,
        },
      });
      const lines = await tx.invoiceRunLine.findMany({
        where: { invoiceRunId: id },
        select: {
          lineType: true,
          visitReconciliationId: true,
          scheduledJobCancellationId: true,
          serviceUserId: true,
          timebankWeekStart: true,
          visitRef: true,
          exceptionMessage: true,
          agreedChargeId: true,
          agreedChargeOccurrence: true,
          description: true,
        },
      });
      // RP-23: exception lines are never invoiced: they claim nothing and their visits are not
      // marked, so they appear in the next run (approval normally takes them off the run already).
      const billable = lines.filter((l) => !l.exceptionMessage);
      const claims = claimsForRunLines(billable, await loadChargedWeekCounts(tx, billable), {
        claimsExceptions: false,
      });
      await claimForRun(tx, id, claims, 'lock');
      await this.releaseUnbilledClaims(tx, id, claims.map((c) => c.claimKey));
      await this.markInvoicedByRun(tx, id, billable);
      // RP-24: runs approved before the charge lock existed get it now (no-op otherwise).
      await this.lockChargesOfRun(tx, id, lockedAt);
      // Timebank hours charged and used on this run: recorded so no week or hour is billed twice.
      await this.invoiceTimebank.recordOnLock(tx, id);
      await recordInvoiceRunAuditEvent(tx, {
        invoiceRunId: id,
        action: InvoiceRunAuditAction.LOCKED,
        actorUserId: userId,
        occurredAt: lockedAt,
      });
    });

    return this.getById(id);
  }

  /**
   * RP-18: loads the service users' funding lines once and returns `(serviceUserId, instant)` →
   * the lines in force on that instant's local day (organisation timezone), via the shared dated
   * resolver `invoiceFundingOn` (same day rules as carer pay's `payFunderOn`).
   */
  private async loadInvoiceFundingResolver(
    serviceUserIds: string[],
    timeZone: string,
  ): Promise<
    (serviceUserId: string, at: Date) => InvoiceFundingOnDay<InvoiceFundingLine> & { all: InvoiceFundingLine[] }
  > {
    const ids = [...new Set(serviceUserIds)];
    const rows: InvoiceFundingLine[] = ids.length
      ? await this.prisma.serviceUserFunding.findMany({
          where: { serviceUserId: { in: ids }, deletedAt: null },
          include: { funder: { select: { id: true, name: true } } },
        })
      : [];
    const bySu = new Map<string, InvoiceFundingLine[]>();
    for (const row of rows) bySu.set(row.serviceUserId, [...(bySu.get(row.serviceUserId) ?? []), row]);
    const dayOf = (d: Date) => dayKeyInTimeZone(d, timeZone);
    return (serviceUserId, at) => {
      const all = bySu.get(serviceUserId) ?? [];
      return { ...invoiceFundingOn(all, dayOf(at), dayOf), all };
    };
  }

  /**
   * RP-22/23: a run gives up any visit or cancellation it claims but does not bill (an exception
   * line, or a claim taken before exception lines stopped claiming), and the charge lock it put on
   * such a visit. The release goes through the database's sanctioned path
   * (careflow.charge_lock_release = this run, allowed only for visits the run no longer claims).
   */
  private async releaseUnbilledClaims(
    tx: Prisma.TransactionClient,
    id: string,
    billedClaimKeys: string[],
  ): Promise<void> {
    await tx.invoiceRunClaim.deleteMany({
      where: {
        invoiceRunId: id,
        kind: { in: [InvoiceRunClaimKind.VISIT, InvoiceRunClaimKind.LATE_CANCELLATION, InvoiceRunClaimKind.AGREED_CHARGE] },
        claimKey: { notIn: billedClaimKeys },
      },
    });
    await tx.$executeRaw`SELECT set_config('careflow.charge_lock_release', ${id}, true)`;
    await tx.visitReconciliation.updateMany({
      where: {
        chargeLockedByInvoiceRunId: id,
        NOT: { invoiceRunClaim: { is: { invoiceRunId: id } } },
      },
      data: { chargeLockedByInvoiceRunId: null, chargeLockedAt: null },
    });
    await tx.$executeRaw`SELECT set_config('careflow.charge_lock_release', '', true)`;
  }

  /**
   * RP-24: freezes the charge side of every visit the run has claimed (chargeLockedByInvoiceRunId),
   * inside the approval / lock transaction. Visit-reconciliation writers then leave the charge alone
   * and a database trigger refuses any change to it.
   */
  private async lockChargesOfRun(tx: Prisma.TransactionClient, id: string, at: Date): Promise<void> {
    await tx.visitReconciliation.updateMany({
      where: {
        invoiceRunClaim: { is: { invoiceRunId: id } },
        chargeLockedByInvoiceRunId: null,
      },
      data: { chargeLockedByInvoiceRunId: id, chargeLockedAt: at },
    });
  }

  /**
   * Sets includedInInvoiceRunId on every visit and cancellation the lines bill. A row another run
   * already holds fails the lock (409, naming it) instead of being skipped while its line and total
   * stay on this run.
   */
  private async markInvoicedByRun(
    tx: Prisma.TransactionClient,
    id: string,
    lines: Array<{
      visitReconciliationId: string | null;
      scheduledJobCancellationId: string | null;
      visitRef: string | null;
    }>,
  ): Promise<void> {
    const refByRecon = new Map<string, string>();
    const refByCancellation = new Map<string, string>();
    for (const l of lines) {
      if (l.visitReconciliationId) refByRecon.set(l.visitReconciliationId, l.visitRef ?? l.visitReconciliationId);
      else if (l.scheduledJobCancellationId)
        refByCancellation.set(l.scheduledJobCancellationId, l.visitRef ?? l.scheduledJobCancellationId);
    }
    const reconIds = [...refByRecon.keys()];
    const cancellationIds = [...refByCancellation.keys()];
    if (reconIds.length) {
      await tx.visitReconciliation.updateMany({
        where: { id: { in: reconIds }, includedInInvoiceRunId: null },
        data: { includedInInvoiceRunId: id },
      });
      const heldElsewhere = await tx.visitReconciliation.findMany({
        where: { id: { in: reconIds }, NOT: { includedInInvoiceRunId: id } },
        select: { id: true, includedInInvoiceRunId: true },
      });
      if (heldElsewhere.length) {
        throw new InvoiceRunClaimConflictException(
          await nameConflictingRuns(
            tx,
            heldElsewhere.map((r) => ({
              claimKey: `VISIT:${r.id}`,
              label: `visit ${refByRecon.get(r.id)}`,
              invoiceRunId: r.includedInInvoiceRunId,
            })),
          ),
          'lock',
        );
      }
    }
    if (cancellationIds.length) {
      await tx.scheduledJobCancellation.updateMany({
        where: { id: { in: cancellationIds }, includedInInvoiceRunId: null },
        data: { includedInInvoiceRunId: id },
      });
      const heldElsewhere = await tx.scheduledJobCancellation.findMany({
        where: { id: { in: cancellationIds }, NOT: { includedInInvoiceRunId: id } },
        select: { id: true, includedInInvoiceRunId: true },
      });
      if (heldElsewhere.length) {
        throw new InvoiceRunClaimConflictException(
          await nameConflictingRuns(
            tx,
            heldElsewhere.map((c) => ({
              claimKey: `CANCELLATION:${c.id}`,
              label: `cancelled visit ${refByCancellation.get(c.id)}`,
              invoiceRunId: c.includedInInvoiceRunId,
            })),
          ),
          'lock',
        );
      }
    }
  }

  async markSent(userId: string, id: string) {
    const run = await this.prisma.invoiceRun.findUnique({ where: { id } });
    if (!run) throw new NotFoundException('Invoice run not found');
    // RP-26: SENT only from LOCKED. Locking claims the visits and cancellations and records the
    // timebank weeks; a run issued without it would bill them again on the next run.
    if (run.status !== InvoiceRunStatus.LOCKED) {
      throw new BadRequestException(
        run.status === InvoiceRunStatus.APPROVED
          ? 'Lock the invoice run before marking it as sent'
          : `An invoice run in status ${run.status} cannot be marked as sent`,
      );
    }

    const sentAt = new Date();
    await this.prisma.$transaction(async (tx) => {
      await transitionInvoiceRun(tx, {
        id,
        from: InvoiceRunStatus.LOCKED,
        to: InvoiceRunStatus.SENT,
        where: { lockedAt: { not: null } },
        data: {
          sentAt,
          sentById: userId,
          exportStatus: BillingRunExportStatus.SENT,
        },
      });
      await recordInvoiceRunAuditEvent(tx, {
        invoiceRunId: id,
        action: InvoiceRunAuditAction.SENT,
        actorUserId: userId,
        occurredAt: sentAt,
      });
      // L4-M7-003: money allocated (or credited) while the run was approved or locked counts at once:
      // the run moves on from Sent to Part paid / Paid from its invoices' balances.
      await this.syncPaymentProgress(tx, id);
    });
    return this.getById(id);
  }

  /**
   * Resolve likely invoice email recipients for a service user on a run.
   * When the SU has multiple funders, returns per-funder totals and suggested emails
   * so each funder can be billed separately.
   */
  async getServiceUserEmailPreview(runId: string, serviceUserId: string) {
    const run = await this.prisma.invoiceRun.findUnique({
      where: { id: runId },
      select: {
        id: true,
        periodLabel: true,
        periodStart: true,
        periodEnd: true,
        status: true,
        currency: true,
      },
    });
    if (!run) throw new NotFoundException('Invoice run not found');

    const su = await this.prisma.serviceUser.findFirst({
      where: { id: serviceUserId, deletedAt: null },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        preferredName: true,
        serviceUserNumber: true,
        email: true,
      },
    });
    if (!su) throw new NotFoundException('Service user not found');

    // Exception lines are never issued (RP-23).
    const lines = await this.prisma.invoiceRunLine.findMany({
      where: { invoiceRunId: runId, serviceUserId, exceptionMessage: null },
      select: { amount: true, funderId: true, serviceUserFundingId: true },
    });
    if (!lines.length) {
      throw new NotFoundException('No invoice lines for this service user on the run');
    }
    const hasDirect = lines.some((l) => !l.funderId);
    // The recipient of each share is its bill-to: the same resolver as the run page and the PDF.
    const billToFor = await this.loadBillToResolver(
      [...new Set(lines.map((l) => l.funderId ?? null))].map((funderId) => ({ serviceUserId, funderId })),
      run.periodStart,
      run.periodEnd,
      fundingLinesUsedOnRun(lines.map((l) => ({ ...l, serviceUserId }))),
    );

    type Suggestion = { email: string; source: string; label: string };
    const pushSuggestion = (
      list: Suggestion[],
      seen: Set<string>,
      email: string | null | undefined,
      source: string,
      label: string,
    ) => {
      const e = email?.trim().toLowerCase();
      if (!e || seen.has(e)) return;
      seen.add(e);
      list.push({ email: e, source, label });
    };

    const amountByFunder = new Map<string, Prisma.Decimal>();
    for (const line of lines) {
      const key = line.funderId ?? '__direct__';
      amountByFunder.set(key, (amountByFunder.get(key) ?? new Prisma.Decimal(0)).plus(line.amount));
    }

    const funderShares: Array<{
      funderId: string | null;
      funderName: string;
      subtotal: string;
      subtotalValue: number;
      defaultToEmail: string | null;
      suggestions: Suggestion[];
    }> = [];

    for (const key of amountByFunder.keys()) {
      const funderId = key === '__direct__' ? null : key;
      const billTo = billToFor(serviceUserId, funderId);
      const funderName = funderId
        ? (billTo?.name ?? 'Unknown funder')
        : 'Direct / family';
      const billingEmail = billTo?.email?.trim().toLowerCase() || null;
      const suggestions: Suggestion[] = billingEmail
        ? [
            {
              email: billingEmail,
              source: 'bill_to',
              label: billTo?.attention ?? billTo?.name ?? 'Billing contact',
            },
          ]
        : [];
      const subtotal = (amountByFunder.get(key) ?? new Prisma.Decimal(0)).toDecimalPlaces(2);
      funderShares.push({
        funderId,
        funderName,
        subtotal: formatMoney(subtotal.toFixed(2)),
        subtotalValue: Number(subtotal.toFixed(2)),
        defaultToEmail: billingEmail,
        suggestions,
      });
    }
    funderShares.sort((a, b) => {
      if (a.funderId == null) return 1;
      if (b.funderId == null) return -1;
      return a.funderName.localeCompare(b.funderName);
    });

    const allSuggestions: Suggestion[] = [];
    const allSeen = new Set<string>();
    for (const share of funderShares) {
      for (const s of share.suggestions) {
        pushSuggestion(allSuggestions, allSeen, s.email, s.source, s.label);
      }
    }

    const subtotal = Number(
      lines.reduce((sum, l) => sum.plus(l.amount), new Prisma.Decimal(0)).toFixed(2),
    );
    const name =
      su.preferredName?.trim() || `${su.firstName} ${su.lastName}`.trim();

    const preferredShare =
      funderShares.find((s) => s.defaultToEmail) ?? funderShares[0] ?? null;

    return {
      data: {
        runId: run.id,
        period: run.periodLabel,
        periodStart: run.periodStart.toISOString().slice(0, 10),
        periodEnd: run.periodEnd.toISOString().slice(0, 10),
        status: run.status,
        currency: run.currency,
        serviceUserId: su.id,
        serviceUserName: name,
        serviceUserNumber: su.serviceUserNumber,
        subtotal: formatMoney(subtotal),
        subtotalValue: Math.round(subtotal * 100) / 100,
        defaultToEmail:
          preferredShare?.defaultToEmail ?? allSuggestions[0]?.email ?? null,
        suggestions: allSuggestions,
        funders: funderShares,
        defaultFunderId: preferredShare?.funderId ?? null,
        requiresFunderSelection: funderShares.length > 1,
        // RP-26: a run is recorded as sent only once locked.
        canMarkSent: run.status === InvoiceRunStatus.LOCKED,
        hasDirectLines: hasDirect,
      },
    };
  }

  /** Email this service user's invoice CSV (optionally one funder's share). */
  async emailToServiceUser(
    userId: string,
    runId: string,
    dto: EmailInvoiceToServiceUserDto,
  ) {
    const run = await this.prisma.invoiceRun.findUnique({ where: { id: runId } });
    if (!run) throw new NotFoundException('Invoice run not found');
    // RP-26: invoices are issued only once the run is locked (its visits and timebank weeks are
    // then claimed and recorded, so nothing on the invoice can be billed again).
    if (!EMAILABLE_RUN_STATUSES.includes(run.status)) {
      throw new BadRequestException('Lock the invoice run before sending invoices');
    }

    const preview = await this.getServiceUserEmailPreview(runId, dto.serviceUserId);
    const rawFunder = dto.funderId?.trim();
    const funderScoped = rawFunder !== undefined && rawFunder !== '';
    const isDirect = rawFunder === 'direct';
    const funderId = !funderScoped ? undefined : isDirect ? null : rawFunder;

    if (preview.data.requiresFunderSelection && !funderScoped) {
      throw new BadRequestException(
        'This invoice has multiple funders — choose which funder to email',
      );
    }

    const share = funderScoped
      ? preview.data.funders.find((f) =>
          isDirect ? f.funderId == null : f.funderId === funderId,
        )
      : preview.data.funders.length === 1
        ? preview.data.funders[0]
        : null;
    if (funderScoped && !share) {
      throw new BadRequestException(
        'Selected funder has no lines on this invoice for the service user',
      );
    }

    const to =
      dto.toEmail?.trim().toLowerCase() ||
      share?.defaultToEmail ||
      preview.data.defaultToEmail;
    if (!to) {
      throw new BadRequestException(
        'No email address found. Add a funding billing contact email or service user email, or enter an address manually.',
      );
    }

    const amountLabel = share?.subtotal ?? preview.data.subtotal;
    const funderLabel = share?.funderName;
    const exportFunderId =
      funderScoped
        ? funderId ?? null
        : share?.funderId !== undefined
          ? share.funderId
          : undefined;
    const exported = await this.exportRun(
      runId,
      'csv',
      {
        serviceUserId: dto.serviceUserId,
        ...(exportFunderId !== undefined ? { funderId: exportFunderId } : {}),
      },
      userId,
    );

    const subject = funderLabel
      ? `Invoice — ${preview.data.serviceUserName} — ${funderLabel} — ${preview.data.period}`
      : `Invoice — ${preview.data.serviceUserName} — ${preview.data.period}`;
    const text = [
      `Dear recipient,`,
      ``,
      `Please find attached the invoice for ${preview.data.serviceUserName}`,
      preview.data.serviceUserNumber
        ? `(${preview.data.serviceUserNumber})`
        : '',
      funderLabel ? `— funder share: ${funderLabel}` : '',
      `for the period ${preview.data.periodStart} to ${preview.data.periodEnd}.`,
      ``,
      `Amount: ${amountLabel} ${preview.data.currency}`,
      ``,
      `This message was sent from CareAdmin.`,
    ]
      .filter(Boolean)
      .join('\n');

    const sent = await this.mail.send({ kind: 'invoices',
      to,
      subject,
      text,
      html: `<p>Dear recipient,</p>
<p>Please find attached the invoice for <strong>${preview.data.serviceUserName}</strong>${
        preview.data.serviceUserNumber
          ? ` (${preview.data.serviceUserNumber})`
          : ''
      }${
        funderLabel ? ` — <strong>${funderLabel}</strong>` : ''
      } for the period <strong>${preview.data.periodStart}</strong> to <strong>${preview.data.periodEnd}</strong>.</p>
<p>Amount: <strong>${amountLabel} ${preview.data.currency}</strong></p>
<p>This message was sent from CareAdmin.</p>`,
      attachments: [
        {
          filename: exported.filename,
          content: exported.body,
          contentType: exported.mime,
        },
      ],
    });

    const emailedAt = new Date();
    await this.prisma.$transaction(async (tx) => {
      await this.syncInvoiceDocuments(tx, runId, [dto.serviceUserId]);
      await tx.invoiceDocument.updateMany({
        where: { invoiceRunId: runId, serviceUserId: dto.serviceUserId },
        data: { lastSentAt: emailedAt },
      });
      await recordInvoiceRunAuditEvent(tx, {
        invoiceRunId: runId,
        action: InvoiceRunAuditAction.EMAIL_SENT,
        actorUserId: userId,
        occurredAt: emailedAt,
        detail: `To ${to}${funderLabel ? ` · ${funderLabel}` : ''}`,
        metadata: {
          to,
          serviceUserId: dto.serviceUserId,
          funderId: share?.funderId ?? null,
          funderName: funderLabel ?? null,
        },
      });
    });

    const shouldMarkSent = dto.markSent !== false && preview.data.canMarkSent;
    let markedSent = false;
    if (shouldMarkSent) {
      await this.markSent(userId, runId);
      markedSent = true;
    }

    return {
      message: markedSent
        ? 'Invoice emailed and run marked as sent'
        : 'Invoice emailed',
      data: {
        to,
        messageId: sent.messageId,
        mode: sent.mode,
        markedSent,
        runId,
        serviceUserId: dto.serviceUserId,
        funderId: share?.funderId ?? null,
        funderName: funderLabel ?? null,
      },
    };
  }

  /**
   * RP-26: everyone the run's invoices go to — one row per service user and payer (funder share,
   * or direct / family) — with the default email, the amount, and when that recipient was last
   * emailed (from the EMAIL_SENT audit entries).
   */
  async getEmailRecipients(runId: string) {
    const run = await this.prisma.invoiceRun.findUnique({
      where: { id: runId },
      select: { id: true, status: true },
    });
    if (!run) throw new NotFoundException('Invoice run not found');
    const suIds = [
      ...new Set(
        (
          await this.prisma.invoiceRunLine.findMany({
            where: { invoiceRunId: runId, exceptionMessage: null },
            select: { serviceUserId: true },
            distinct: ['serviceUserId'],
          })
        ).map((l) => l.serviceUserId),
      ),
    ];
    const sentEvents = await this.prisma.invoiceRunAuditEvent.findMany({
      where: { invoiceRunId: runId, action: InvoiceRunAuditAction.EMAIL_SENT },
      select: { occurredAt: true, metadata: true },
      orderBy: { occurredAt: 'desc' },
    });
    const lastSent = new Map<string, { at: Date; to: string | null }>();
    for (const e of sentEvents) {
      const m = (e.metadata ?? {}) as Record<string, unknown>;
      const key = `${String(m.serviceUserId ?? '')}|${m.funderId == null ? 'direct' : String(m.funderId)}`;
      if (!lastSent.has(key)) lastSent.set(key, { at: e.occurredAt, to: typeof m.to === 'string' ? m.to : null });
    }

    const recipients: Array<{
      serviceUserId: string;
      serviceUserName: string;
      serviceUserNumber: string | null;
      funderId: string | null;
      funderName: string;
      subtotal: string;
      subtotalValue: number;
      toEmail: string | null;
      lastSentAt: string | null;
      lastSentTo: string | null;
    }> = [];
    for (const serviceUserId of suIds) {
      const preview = (await this.getServiceUserEmailPreview(runId, serviceUserId)).data;
      for (const share of preview.funders) {
        const sent = lastSent.get(`${serviceUserId}|${share.funderId ?? 'direct'}`);
        recipients.push({
          serviceUserId,
          serviceUserName: preview.serviceUserName,
          serviceUserNumber: preview.serviceUserNumber ?? null,
          funderId: share.funderId,
          funderName: share.funderName,
          subtotal: share.subtotal,
          subtotalValue: share.subtotalValue,
          toEmail: share.defaultToEmail,
          lastSentAt: sent?.at.toISOString() ?? null,
          lastSentTo: sent?.to ?? null,
        });
      }
    }
    recipients.sort(
      (a, b) => a.serviceUserName.localeCompare(b.serviceUserName) || a.funderName.localeCompare(b.funderName),
    );
    return {
      data: {
        runId,
        status: run.status,
        canEmail: EMAILABLE_RUN_STATUSES.includes(run.status),
        canMarkSent: run.status === InvoiceRunStatus.LOCKED,
        recipients,
      },
    };
  }

  /**
   * RP-26: email (or resend) the run's invoices to every bill-to recipient with an email address, or
   * to the recipients given. Each email goes through the single-invoice path (attachment, document
   * lastSentAt, EMAIL_SENT audit entry); one recipient failing does not stop the others. When the
   * run is Locked and at least one email went out, it is recorded as sent unless markSent is false.
   */
  async emailInvoices(userId: string, runId: string, dto: EmailInvoiceRunDto) {
    const recipientsResult = await this.getEmailRecipients(runId);
    const { recipients: all, canEmail } = recipientsResult.data;
    if (!canEmail) {
      throw new BadRequestException('Lock the invoice run before sending invoices');
    }
    const keyOf = (serviceUserId: string, funderId: string | null | undefined) =>
      `${serviceUserId}|${funderId == null || funderId === '' || funderId === 'direct' ? 'direct' : funderId}`;
    const known = new Map(all.map((r) => [keyOf(r.serviceUserId, r.funderId), r]));
    let targets: typeof all;
    if (dto.recipients?.length) {
      targets = [];
      for (const wanted of dto.recipients) {
        let match = known.get(keyOf(wanted.serviceUserId, wanted.funderId));
        // A recipient named without a funder on an invoice with one payer means that payer.
        if (!match && !wanted.funderId) {
          const shares = all.filter((r) => r.serviceUserId === wanted.serviceUserId);
          if (shares.length === 1) match = shares[0];
        }
        if (!match) {
          throw new BadRequestException(
            `Service user ${wanted.serviceUserId} has no invoice${wanted.funderId ? ' for that payer' : ''} on this run`,
          );
        }
        if (!targets.includes(match)) targets.push(match);
      }
    } else {
      targets = all;
    }

    const results: Array<{
      serviceUserId: string;
      serviceUserName: string;
      funderId: string | null;
      funderName: string;
      status: 'SENT' | 'SKIPPED' | 'FAILED';
      to: string | null;
      message: string | null;
    }> = [];
    for (const r of targets) {
      const base = {
        serviceUserId: r.serviceUserId,
        serviceUserName: r.serviceUserName,
        funderId: r.funderId,
        funderName: r.funderName,
      };
      if (!r.toEmail) {
        results.push({ ...base, status: 'SKIPPED', to: null, message: 'No billing contact email for this payer' });
        continue;
      }
      try {
        const sent = await this.emailToServiceUser(userId, runId, {
          serviceUserId: r.serviceUserId,
          funderId: r.funderId ?? 'direct',
          markSent: false,
        });
        results.push({ ...base, status: 'SENT', to: sent.data.to, message: null });
      } catch (err) {
        results.push({
          ...base,
          status: 'FAILED',
          to: r.toEmail,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const sentCount = results.filter((r) => r.status === 'SENT').length;
    let markedSent = false;
    if (sentCount > 0 && dto.markSent !== false && recipientsResult.data.canMarkSent) {
      await this.markSent(userId, runId);
      markedSent = true;
    }
    const skipped = results.filter((r) => r.status === 'SKIPPED').length;
    const failed = results.filter((r) => r.status === 'FAILED').length;
    return {
      message:
        `${sentCount} invoice email${sentCount === 1 ? '' : 's'} sent` +
        (skipped ? `, ${skipped} skipped (no email)` : '') +
        (failed ? `, ${failed} failed` : '') +
        (markedSent ? '; run recorded as sent' : ''),
      data: { sent: sentCount, skipped, failed, markedSent, results },
    };
  }

  /**
   * Prefer frozen per-funder shares from the pricing snapshot when they match the
   * stored visit total. Manual overrides clear funderClientCharges, so callers
   * fall back to funding-% splits of the stored total.
   */
  /**
   * RP-28: the lines a visit is invoiced as: its stored charge shares, checked, or why it cannot be.
   * - Shares must exist, name funding lines in force on the visit's day (RP-18), and add up exactly to
   *   the visit's charge (no tolerance).
   * - A visit priced before shares were kept, with a single payer in force (its priced line, or none
   *   recorded), bills that payer the whole charge; any other visit without shares must be re-evaluated.
   */
  private invoiceSharesForVisit(
    recon: { billableAmount: Prisma.Decimal | null; serviceUserFundingId: string | null; chargeCardId: string | null },
    shares: VisitChargeShareRow[],
    onDay: InvoiceFundingOnDay<InvoiceFundingLine> & { all: InvoiceFundingLine[] },
  ): { shares: Array<{ serviceUserFundingId: string; funderId: string | null; amount: Prisma.Decimal; chargeCardId: string | null; splitPercent: Prisma.Decimal | null }>; issue: string | null } {
    const total = new Prisma.Decimal(recon.billableAmount ?? 0);
    const inForceIds = new Set(onDay.inForce.map((l) => l.id));
    const reEvaluate = 'Re-evaluate the visit in Visit reconciliation (or Recalculate amounts) so its charge is shared between the payers in force that day';
    if (!shares.length) {
      // RP-18: priced on a line that no longer covers the day: the price may be wrong.
      if (recon.serviceUserFundingId && !inForceIds.has(recon.serviceUserFundingId)) {
        const pricedOn = onDay.all.find((l) => l.id === recon.serviceUserFundingId);
        return {
          shares: [],
          issue: onDay.inForce.length
            ? `Priced on ${pricedOn ? fundingLineName(pricedOn) : 'a funding line that has since been removed'}, which no longer covers ${onDay.dayKey}. Re-evaluate the visit in Visit reconciliation so it is priced on the funding in force that day`
            : (invoiceFundingIssue(onDay, fundingLineName) ?? `No funding in force on ${onDay.dayKey}`),
        };
      }
      const sole = onDay.inForce.length === 1 ? onDay.inForce[0]! : null;
      if (sole && (!recon.serviceUserFundingId || recon.serviceUserFundingId === sole.id)) {
        return {
          shares: [{ serviceUserFundingId: sole.id, funderId: sole.funderId, amount: total, chargeCardId: recon.chargeCardId, splitPercent: null }],
          issue: null,
        };
      }
      return {
        shares: [],
        issue: onDay.inForce.length
          ? `This visit was priced before each payer's share was kept and ${onDay.inForce.length} funding lines are in force on ${onDay.dayKey}. ${reEvaluate}`
          : (invoiceFundingIssue(onDay, fundingLineName) ?? `No funding in force on ${onDay.dayKey}`),
      };
    }
    const notInForce = shares.find((s) => !inForceIds.has(s.serviceUserFundingId));
    if (notInForce) {
      const line = onDay.all.find((l) => l.id === notInForce.serviceUserFundingId);
      return {
        shares: [],
        issue: `Priced for ${line ? fundingLineName(line) : 'a funding line that has since been removed'}, which has no funding in force on ${onDay.dayKey}. ${reEvaluate}`,
      };
    }
    const sum = sumShares(shares);
    if (!sum.eq(total)) {
      return {
        shares: [],
        issue: `The payers' shares (${formatMoney(sum.toFixed(2))}) do not add up to the visit's charge (${formatMoney(total.toFixed(2))}). ${reEvaluate}`,
      };
    }
    return {
      shares: shares.map((s) => ({
        serviceUserFundingId: s.serviceUserFundingId,
        funderId: s.funderId,
        amount: new Prisma.Decimal(s.amount),
        chargeCardId: s.chargeCardId,
        splitPercent: s.splitPercent,
      })),
      issue: null,
    };
  }

  /**
   * Map payment amounts onto funder invoice buckets.
   * Funder-tagged payments land on that funder; unscoped / orphan amounts
   * (no funder, or funder not on this run) fill remaining balances in order.
   */
  private attributePaidToFunders(
    funders: Array<{ funderId: string | null; subtotalValue: number }>,
    paidByFunder: Map<string, number>,
  ): Map<string, number> {
    const result = new Map<string, number>();
    const keys = funders.map((f) => f.funderId ?? '__direct__');
    const keySet = new Set(keys);
    let orphanPool = 0;

    for (const [key, amount] of paidByFunder) {
      const rounded = Math.round(amount * 100) / 100;
      if (keySet.has(key)) {
        result.set(key, (result.get(key) ?? 0) + rounded);
      } else {
        orphanPool += rounded;
      }
    }

    if (orphanPool > 0.001) {
      for (const f of funders) {
        if (orphanPool <= 0.001) break;
        const key = f.funderId ?? '__direct__';
        const already = result.get(key) ?? 0;
        const room = Math.max(0, Math.round((f.subtotalValue - already) * 100) / 100);
        const take = Math.min(room, orphanPool);
        if (take > 0.001) {
          result.set(key, Math.round((already + take) * 100) / 100);
          orphanPool = Math.round((orphanPool - take) * 100) / 100;
        }
      }
    }

    for (const f of funders) {
      const key = f.funderId ?? '__direct__';
      const paid = Math.min(result.get(key) ?? 0, f.subtotalValue);
      result.set(key, Math.round(paid * 100) / 100);
    }
    return result;
  }

  private buildFunderSummaries(
    lines: Array<{
      funderId: string | null;
      funderName: string;
      funderCode: string | null;
      serviceUserId?: string;
      serviceUserName: string;
      serviceUserNumber: string | null;
      visitRef: string | null;
      description: string;
      minutes: number | null;
      splitPercent: number | null;
      amount: string;
      amountValue: number;
      exceptionMessage?: string | null;
    }>,
  ) {
    const groups = new Map<
      string,
      {
        funderId: string | null;
        funderName: string;
        funderCode: string | null;
        lines: typeof lines;
        subtotal: number;
      }
    >();

    for (const line of lines) {
      // Direct / family and "no funding on <day>" are different payers (RP-18).
      const key = line.funderId ?? `__direct__:${line.funderName}`;
      const existing = groups.get(key);
      if (existing) {
        existing.lines.push(line);
        existing.subtotal += line.amountValue;
      } else {
        groups.set(key, {
          funderId: line.funderId,
          funderName: line.funderName,
          funderCode: line.funderCode,
          lines: [line],
          subtotal: line.amountValue,
        });
      }
    }

    return [...groups.values()]
      .sort((a, b) => a.funderName.localeCompare(b.funderName))
      .map((g) => ({
        funderId: g.funderId,
        funderName: g.funderName,
        funderCode: g.funderCode,
        lineCount: g.lines.length,
        subtotal: formatMoney(g.subtotal),
        subtotalValue: g.subtotal,
        lines: g.lines,
      }));
  }

  /** One invoice per service user (all funders/lines for that person on the run). */
  private buildServiceUserSummaries(
    lines: Array<{
      id?: string;
      funderId: string | null;
      funderName: string;
      funderCode: string | null;
      serviceUserId: string;
      serviceUserName: string;
      serviceUserNumber: string | null;
      invoiceBillingFrequency?: BillingFrequency | string | null;
      visitRef: string | null;
      description: string;
      minutes: number | null;
      splitPercent: number | null;
      amount: string;
      amountValue: number;
      exceptionMessage?: string | null;
    }>,
  ) {
    const groups = new Map<
      string,
      {
        serviceUserId: string;
        serviceUserName: string;
        serviceUserNumber: string | null;
        invoiceBillingFrequency: string;
        lines: typeof lines;
        subtotal: number;
        funders: Map<
          string,
          { funderId: string | null; funderName: string; funderCode: string | null; amount: number }
        >;
      }
    >();

    for (const line of lines) {
      const existing = groups.get(line.serviceUserId);
      const funderKey = line.funderId ?? `__direct__:${line.funderName}`;
      const cadence =
        line.invoiceBillingFrequency === BillingFrequency.MONTHLY ||
        line.invoiceBillingFrequency === 'MONTHLY'
          ? 'MONTHLY'
          : 'WEEKLY';
      if (existing) {
        existing.lines.push(line);
        existing.subtotal += line.amountValue;
        const f = existing.funders.get(funderKey);
        if (f) f.amount += line.amountValue;
        else {
          existing.funders.set(funderKey, {
            funderId: line.funderId,
            funderName: line.funderName,
            funderCode: line.funderCode,
            amount: line.amountValue,
          });
        }
      } else {
        groups.set(line.serviceUserId, {
          serviceUserId: line.serviceUserId,
          serviceUserName: line.serviceUserName,
          serviceUserNumber: line.serviceUserNumber,
          invoiceBillingFrequency: cadence,
          lines: [line],
          subtotal: line.amountValue,
          funders: new Map([
            [
              funderKey,
              {
                funderId: line.funderId,
                funderName: line.funderName,
                funderCode: line.funderCode,
                amount: line.amountValue,
              },
            ],
          ]),
        });
      }
    }

    return [...groups.values()]
      .sort((a, b) => a.serviceUserName.localeCompare(b.serviceUserName))
      .map((g) => {
        const funders = [...g.funders.values()]
          .sort((a, b) => a.funderName.localeCompare(b.funderName))
          .map((f) => ({
            funderId: f.funderId,
            funderName: f.funderName,
            funderCode: f.funderCode,
            invoiced: formatMoney(f.amount),
            invoicedValue: Math.round(f.amount * 100) / 100,
          }));
        return {
          serviceUserId: g.serviceUserId,
          serviceUserName: g.serviceUserName,
          serviceUserNumber: g.serviceUserNumber,
          invoiceBillingFrequency: g.invoiceBillingFrequency,
          lineCount: g.lines.length,
          funderCount: funders.length,
          funderLabel:
            funders.length === 1
              ? funders[0].funderName
              : funders.length > 1
                ? `${funders.length} funders`
                : 'Direct / family',
          funders,
          subtotal: formatMoney(g.subtotal),
          subtotalValue: Math.round(g.subtotal * 100) / 100,
          lines: g.lines,
        };
      });
  }

  /**
   * Ensure each service user on the run has a persisted QBO-style invoice number
   * and due date (invoiceDate + payment terms). Existing numbers are kept.
   * If the run already has a run-level number (assigned on create) and no
   * documents yet, the first service-user document reuses that number.
   */
  /**
   * RP-34: one invoice document per (run, service user, payer) — the unit receivables are tracked
   * against. Groups come from the run's billable (non-exception) lines; each document's total is the
   * exact sum of its lines. A run that is not yet issued keeps its documents in step with its lines
   * (documents for groups that disappeared are removed when nothing was paid against them); an issued
   * run's documents are never renumbered or re-totalled here. BL-4: a draft's documents have no number
   * until the run is approved (assignInvoiceNumbers).
   */
  private async syncInvoiceDocuments(
    tx: Prisma.TransactionClient,
    invoiceRunId: string,
    serviceUserIds: string[],
  ): Promise<void> {
    const run = await tx.invoiceRun.findUnique({
      where: { id: invoiceRunId },
      select: { status: true },
    });
    if (!run) return;
    const issued = ISSUED_RUN_STATUSES.includes(run.status);

    const lines = await tx.invoiceRunLine.findMany({
      where: { invoiceRunId, exceptionMessage: null },
      select: { serviceUserId: true, funderId: true, amount: true },
    });
    type Group = { serviceUserId: string; funderId: string | null; payerKey: string; total: Prisma.Decimal };
    const groups = new Map<string, Group>();
    for (const l of lines) {
      const payerKey = l.funderId ?? DIRECT_PAYER_KEY;
      const key = `${l.serviceUserId}|${payerKey}`;
      const g = groups.get(key) ?? { serviceUserId: l.serviceUserId, funderId: l.funderId, payerKey, total: new Prisma.Decimal(0) };
      g.total = g.total.plus(l.amount);
      groups.set(key, g);
    }

    const existing = await tx.invoiceDocument.findMany({
      where: { invoiceRunId },
      select: {
        id: true,
        serviceUserId: true,
        payerKey: true,
        total: true,
        invoiceDate: true,
        dueDate: true,
        paymentTerms: true,
        createdAt: true,
        _count: { select: { allocations: true } },
      },
    });
    const byKey = new Map(existing.map((d) => [`${d.serviceUserId}|${d.payerKey}`, d]));

    if (!issued) {
      // Groups that no longer exist on a run not yet issued: their documents go (nothing can be paid
      // against a run before approval; anything allocated is kept and refused below).
      for (const d of existing) {
        if (groups.has(`${d.serviceUserId}|${d.payerKey}`)) continue;
        if (d._count.allocations > 0) {
          throw new ConflictException(`Invoice for ${d.serviceUserId} has payments allocated and cannot be removed from the run.`);
        }
        await tx.invoiceDocument.delete({ where: { id: d.id } });
      }
    }

    const termsBySu = await this.resolvePaymentTermsByServiceUser(
      tx,
      [...new Set([...serviceUserIds, ...[...groups.values()].map((g) => g.serviceUserId)].filter(Boolean))],
      invoiceRunId,
    );
    const invoiceDate = utcDateOnly(new Date());

    const ordered = [...groups.values()].sort(
      (a, b) =>
        a.serviceUserId.localeCompare(b.serviceUserId) ||
        Number(a.funderId === null) - Number(b.funderId === null) ||
        a.payerKey.localeCompare(b.payerKey),
    );
    for (const g of ordered) {
      const doc = byKey.get(`${g.serviceUserId}|${g.payerKey}`);
      if (doc) {
        if (!issued && !new Prisma.Decimal(doc.total).equals(g.total)) {
          await tx.invoiceDocument.update({ where: { id: doc.id }, data: { total: g.total, funderId: g.funderId } });
        }
        continue;
      }
      if (issued) continue; // an issued run's invoices are fixed
      const termsRaw = termsBySu.get(g.serviceUserId) ?? null;
      const { dueDate, paymentTermsLabel } = computeInvoiceDueDate(invoiceDate, termsRaw);
      await tx.invoiceDocument.create({
        data: {
          invoiceRunId,
          serviceUserId: g.serviceUserId,
          funderId: g.funderId,
          payerKey: g.payerKey,
          total: g.total,
          invoiceDate,
          dueDate,
          paymentTerms: paymentTermsLabel,
        },
      });
    }

    // Backfill due dates on existing docs that pre-date this feature.
    for (const doc of existing) {
      if (doc.dueDate && doc.paymentTerms) continue;
      const termsRaw = doc.paymentTerms ?? termsBySu.get(doc.serviceUserId) ?? null;
      const invDate = doc.invoiceDate
        ? utcDateOnly(doc.invoiceDate)
        : utcDateOnly(doc.createdAt);
      const { dueDate, paymentTermsLabel } = computeInvoiceDueDate(
        invDate,
        termsRaw,
      );
      await tx.invoiceDocument.update({
        where: { id: doc.id },
        data: {
          invoiceDate: invDate,
          dueDate: doc.dueDate ?? dueDate,
          paymentTerms: doc.paymentTerms ?? paymentTermsLabel,
        },
      });
    }
    if (run.status === InvoiceRunStatus.APPROVED) await this.assignInvoiceNumbers(tx, invoiceRunId);
  }

  /**
   * BL-4: numbers the run's invoices that have none, in a fixed order, when the run is approved. A run
   * prepared before this rule already holds a number: its first invoice takes that one. Numbers already
   * given are never changed.
   */
  private async assignInvoiceNumbers(tx: Prisma.TransactionClient, invoiceRunId: string): Promise<void> {
    const waiting = await tx.invoiceDocument.findMany({
      where: { invoiceRunId, invoiceNumber: null },
      select: { id: true, serviceUserId: true, payerKey: true },
    });
    if (!waiting.length) return;
    const run = await tx.invoiceRun.findUniqueOrThrow({
      where: { id: invoiceRunId },
      select: { invoiceNumber: true, sequenceValue: true },
    });
    let held =
      run.invoiceNumber && run.sequenceValue != null &&
      (await tx.invoiceDocument.count({ where: { invoiceNumber: run.invoiceNumber } })) === 0
        ? { sequenceValue: run.sequenceValue, invoiceNumber: run.invoiceNumber }
        : null;
    let first: { sequenceValue: number; invoiceNumber: string } | null = null;
    waiting.sort(
      (a, b) =>
        a.serviceUserId.localeCompare(b.serviceUserId) ||
        Number(a.payerKey === DIRECT_PAYER_KEY) - Number(b.payerKey === DIRECT_PAYER_KEY) ||
        a.payerKey.localeCompare(b.payerKey),
    );
    for (const doc of waiting) {
      let number = held;
      held = null;
      if (!number) {
        const sequenceValue = await this.allocateInvoiceSequence(tx);
        number = { sequenceValue, invoiceNumber: formatInvoiceNumber(sequenceValue) };
      }
      await tx.invoiceDocument.update({ where: { id: doc.id }, data: number });
      first ??= number;
    }
    // Messages about the run ("on invoice INV-1001") use the run's own number: its first invoice's.
    if (!run.invoiceNumber && first) await tx.invoiceRun.update({ where: { id: invoiceRunId }, data: first });
  }

  /**
   * Funder payment terms for service users (QBO: terms on customer/payer).
   * Uses current funding's funder; falls back to primary active funding funder.
   */
  private async resolvePaymentTermsByServiceUser(
    db: Prisma.TransactionClient | PrismaService,
    serviceUserIds: string[],
    invoiceRunId?: string,
  ): Promise<Map<string, string | null>> {
    const out = new Map<string, string | null>();
    if (!serviceUserIds.length) return out;

    // RP-18: the terms of the funder the invoice actually bills (its lines were billed to the
    // funding in force on each visit's day); with several, the one billed the most.
    if (invoiceRunId) {
      const sums = await db.invoiceRunLine.groupBy({
        by: ['serviceUserId', 'funderId'],
        where: {
          invoiceRunId,
          serviceUserId: { in: serviceUserIds },
          exceptionMessage: null,
          funderId: { not: null },
        },
        _sum: { amount: true },
      });
      const best = new Map<string, { funderId: string; amount: Prisma.Decimal }>();
      for (const s of sums) {
        if (!s.funderId) continue;
        const amount = s._sum.amount ?? new Prisma.Decimal(0);
        const current = best.get(s.serviceUserId);
        if (!current || amount.greaterThan(current.amount)) {
          best.set(s.serviceUserId, { funderId: s.funderId, amount });
        }
      }
      if (best.size) {
        const funders = await db.funder.findMany({
          where: { id: { in: [...new Set([...best.values()].map((b) => b.funderId))] } },
          select: { id: true, paymentTerms: true },
        });
        const termsByFunder = new Map(funders.map((f) => [f.id, f.paymentTerms?.trim() || null]));
        for (const [suId, b] of best) {
          const terms = termsByFunder.get(b.funderId) ?? null;
          if (terms) out.set(suId, terms);
        }
      }
    }
    const remaining = serviceUserIds.filter((id) => !out.has(id));
    if (!remaining.length) return out;

    const rows = await db.serviceUser.findMany({
      where: { id: { in: remaining }, deletedAt: null },
      select: {
        id: true,
        currentFunding: {
          select: {
            funder: { select: { paymentTerms: true } },
          },
        },
        fundings: {
          where: {
            deletedAt: null,
            status: { notIn: ['ENDED', 'REJECTED'] },
          },
          orderBy: [{ isPrimary: 'desc' }, { splitPriority: 'asc' }, { createdAt: 'asc' }],
          take: 5,
          select: {
            isPrimary: true,
            funder: { select: { paymentTerms: true } },
          },
        },
      },
    });

    for (const su of rows) {
      const fromCurrent = su.currentFunding?.funder?.paymentTerms?.trim() || null;
      const fromPrimary =
        su.fundings.find((f) => f.isPrimary)?.funder?.paymentTerms?.trim() ||
        su.fundings.find((f) => f.funder?.paymentTerms)?.funder?.paymentTerms?.trim() ||
        null;
      out.set(su.id, fromCurrent || fromPrimary || null);
    }
    for (const id of serviceUserIds) {
      if (!out.has(id)) out.set(id, null);
    }
    return out;
  }

  /** Atomic global increment — same pattern as IncidentNumberSequence / QBO DocNumber. */
  private async allocateInvoiceSequence(
    tx: Prisma.TransactionClient,
  ): Promise<number> {
    const rows = await tx.$queryRaw<Array<{ lastValue: number }>>(Prisma.sql`
      INSERT INTO "billing"."InvoiceNumberSequence" ("id", "lastValue", "updatedAt")
      VALUES (1, 1001, now())
      ON CONFLICT ("id")
      DO UPDATE SET "lastValue" = "InvoiceNumberSequence"."lastValue" + 1, "updatedAt" = now()
      RETURNING "lastValue"
    `);
    return rows[0]?.lastValue ?? 1001;
  }

  /**
   * List-row payment rollup: count of per–service-user invoices by payment
   * status + total allocated paid amount (same attribution rules as getById).
   */
  private computeListPaymentStats(
    lines: Array<{
      serviceUserId: string;
      funderId: string | null;
      amount: Prisma.Decimal | number;
    }>,
    allocations: Array<{
      amount: Prisma.Decimal | number;
      payment: {
        serviceUserId: string | null;
        funderId: string | null;
      } | null;
    }>,
    /** RP-40: count only these people's invoices (a branch's share); payer totals stay whole-run. */
    onlyServiceUserIds?: Set<string>,
  ): {
    invoicesPaid: number;
    invoicesUnpaid: number;
    invoicesPartPaid: number;
    paidAmountValue: number;
  } {
    let paidAmountValue = Math.round(
      allocations.reduce((sum, a) => sum + Number(a.amount), 0) * 100,
    ) / 100;
    let branchPaid = 0;

    const suTotals = new Map<string, number>();
    const funderTotals = new Map<string, number>();
    const linesBySu = new Map<
      string,
      Array<{ funderId: string | null; amountValue: number }>
    >();

    for (const l of lines) {
      const amountValue = Number(l.amount);
      suTotals.set(
        l.serviceUserId,
        (suTotals.get(l.serviceUserId) ?? 0) + amountValue,
      );
      const funderKey = l.funderId ?? '__direct__';
      funderTotals.set(
        funderKey,
        (funderTotals.get(funderKey) ?? 0) + amountValue,
      );
      const suLines = linesBySu.get(l.serviceUserId) ?? [];
      suLines.push({ funderId: l.funderId, amountValue });
      linesBySu.set(l.serviceUserId, suLines);
    }

    const paidByServiceUserDirect = new Map<string, number>();
    const paidByFunderUnscoped = new Map<string, number>();
    for (const a of allocations) {
      const amount = Number(a.amount);
      const funderKey = a.payment?.funderId ?? '__direct__';
      const suId = a.payment?.serviceUserId ?? null;
      if (suId) {
        paidByServiceUserDirect.set(
          suId,
          (paidByServiceUserDirect.get(suId) ?? 0) + amount,
        );
      } else {
        paidByFunderUnscoped.set(
          funderKey,
          (paidByFunderUnscoped.get(funderKey) ?? 0) + amount,
        );
      }
    }

    let invoicesPaid = 0;
    let invoicesUnpaid = 0;
    let invoicesPartPaid = 0;

    for (const [serviceUserId, subtotalValue] of suTotals) {
      if (onlyServiceUserIds && !onlyServiceUserIds.has(serviceUserId)) continue;
      let paidRaw = paidByServiceUserDirect.get(serviceUserId) ?? 0;
      for (const line of linesBySu.get(serviceUserId) ?? []) {
        const key = line.funderId ?? '__direct__';
        const funderTotal = funderTotals.get(key) ?? 0;
        const funderPaid = paidByFunderUnscoped.get(key) ?? 0;
        if (funderTotal > 0.001 && funderPaid > 0) {
          paidRaw += (line.amountValue / funderTotal) * funderPaid;
        }
      }
      const paid = Math.min(Math.round(paidRaw * 100) / 100, subtotalValue);
      branchPaid += paid;
      const outstanding = Math.max(
        0,
        Math.round((subtotalValue - paid) * 100) / 100,
      );
      if (paid <= 0) invoicesUnpaid += 1;
      else if (outstanding <= 0.001) invoicesPaid += 1;
      else invoicesPartPaid += 1;
    }

    if (onlyServiceUserIds) paidAmountValue = Math.round(branchPaid * 100) / 100;
    return {
      invoicesPaid,
      invoicesUnpaid,
      invoicesPartPaid,
      paidAmountValue,
    };
  }

  /**
   * RP-40: a run row narrowed to one branch: people, payers, total and exceptions of that branch's
   * lines only (summed exactly), so a branch view never shows another branch's figures.
   */
  private branchShareOfRow(
    row: InvoiceRunRow,
    lines: Array<{
      serviceUserId: string;
      funderId: string | null;
      amount: Prisma.Decimal | number;
      exceptionMessage: string | null;
    }>,
    branch: RunListBranch,
  ): InvoiceRunRow {
    const mine = lines.filter((l) => branch.serviceUserIds.has(l.serviceUserId));
    const total = sumLineAmounts(mine);
    return {
      ...row,
      serviceUsers: new Set(mine.map((l) => l.serviceUserId)).size,
      funders: new Set(mine.map((l) => l.funderId ?? 'direct')).size,
      netTotal: formatMoney(total.toNumber()),
      exceptions: mine.filter((l) => l.exceptionMessage).length,
      branchLocationId: branch.locationId,
    };
  }

  private async loadUserNameMap(
    userIds: string[],
  ): Promise<Map<string, string>> {
    const ids = [...new Set(userIds.filter(Boolean))];
    const map = new Map<string, string>();
    if (!ids.length) return map;
    const users = await this.prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, firstName: true, lastName: true, email: true },
    });
    for (const user of users) {
      const name = formatInvoiceAuditActorName(user);
      if (name) map.set(user.id, name);
    }
    return map;
  }

  private buildAuditTrail(
    row: {
      id: string;
      periodLabel: string;
      createdAt: Date;
      createdById: string | null;
      approvedAt: Date | null;
      approvedById: string | null;
      lockedAt: Date | null;
      lockedById: string | null;
      sentAt: Date | null;
      sentById: string | null;
      auditEvents: Array<{
        id: string;
        action: InvoiceRunAuditAction;
        actorUserId: string | null;
        occurredAt: Date;
        detail: string | null;
        metadata: Prisma.JsonValue | null;
      }>;
    },
    actorMap: Map<string, string>,
  ): InvoiceRunAuditTrailItem[] {
    if (row.auditEvents.length > 0) {
      return row.auditEvents.map((event) => ({
        id: event.id,
        action: event.action,
        at: event.occurredAt.toISOString(),
        actorUserId: event.actorUserId,
        actorName: actorMap.get(event.actorUserId ?? '') ?? null,
        detail: event.detail,
        metadata:
          event.metadata &&
          typeof event.metadata === 'object' &&
          !Array.isArray(event.metadata)
            ? (event.metadata as Record<string, unknown>)
            : null,
      }));
    }

    // Legacy runs: synthesise milestones from columns so history is never empty.
    const legacy: InvoiceRunAuditTrailItem[] = [
      {
        id: `legacy-created-${row.id}`,
        action: InvoiceRunAuditAction.CREATED,
        at: row.createdAt.toISOString(),
        actorUserId: row.createdById,
        actorName: actorMap.get(row.createdById ?? '') ?? null,
        detail: row.periodLabel,
        metadata: null,
      },
    ];
    if (row.approvedAt) {
      legacy.push({
        id: `legacy-approved-${row.id}`,
        action: InvoiceRunAuditAction.APPROVED,
        at: row.approvedAt.toISOString(),
        actorUserId: row.approvedById,
        actorName: actorMap.get(row.approvedById ?? '') ?? null,
        detail: null,
        metadata: null,
      });
    }
    if (row.lockedAt) {
      legacy.push({
        id: `legacy-locked-${row.id}`,
        action: InvoiceRunAuditAction.LOCKED,
        at: row.lockedAt.toISOString(),
        actorUserId: row.lockedById,
        actorName: actorMap.get(row.lockedById ?? '') ?? null,
        detail: null,
        metadata: null,
      });
    }
    if (row.sentAt) {
      legacy.push({
        id: `legacy-sent-${row.id}`,
        action: InvoiceRunAuditAction.SENT,
        at: row.sentAt.toISOString(),
        actorUserId: row.sentById,
        actorName: actorMap.get(row.sentById ?? '') ?? null,
        detail: null,
        metadata: null,
      });
    }
    return legacy;
  }

  private mapRow(
    row: {
      id: string;
      periodLabel: string;
      periodStart: Date;
      periodEnd: Date;
      status: InvoiceRunStatus;
      serviceUserCount: number;
      funderCount: number;
      netTotal: Prisma.Decimal;
      exceptionCount: number;
      exportStatus: BillingRunExportStatus;
      createdAt?: Date;
      createdById?: string | null;
      approvedById?: string | null;
      lockedById?: string | null;
      sentById?: string | null;
      lastCalculationError?: string | null;
      lastCalculationErrorAt?: Date | null;
      calculationLeaseExpiresAt?: Date | null;
    },
    paymentStats?: {
      invoicesPaid: number;
      invoicesUnpaid: number;
      invoicesPartPaid: number;
      paidAmountValue: number;
    },
    actorMap?: Map<string, string>,
    invoiceNumbers?: string[],
  ): InvoiceRunRow {
    const paidAmountValue = paymentStats?.paidAmountValue ?? 0;
    return {
      id: row.id,
      period: row.periodLabel,
      periodStart: row.periodStart.toISOString().slice(0, 10),
      periodEnd: row.periodEnd.toISOString().slice(0, 10),
      status: row.status,
      serviceUsers: row.serviceUserCount,
      funders: row.funderCount,
      netTotal: formatMoney(Number(row.netTotal)),
      exceptions: row.exceptionCount,
      exportStatus: row.exportStatus,
      invoicesPaid: paymentStats?.invoicesPaid ?? 0,
      invoicesUnpaid: paymentStats?.invoicesUnpaid ?? 0,
      invoicesPartPaid: paymentStats?.invoicesPartPaid ?? 0,
      paidAmount: formatMoney(paidAmountValue),
      paidAmountValue,
      createdAt: row.createdAt?.toISOString() ?? null,
      createdById: row.createdById ?? null,
      createdByName: actorMap?.get(row.createdById ?? '') ?? null,
      approvedById: row.approvedById ?? null,
      approvedByName: actorMap?.get(row.approvedById ?? '') ?? null,
      lockedById: row.lockedById ?? null,
      lockedByName: actorMap?.get(row.lockedById ?? '') ?? null,
      sentById: row.sentById ?? null,
      sentByName: actorMap?.get(row.sentById ?? '') ?? null,
      invoiceNumbers: invoiceNumbers ?? [],
      lastCalculationError: row.lastCalculationError ?? null,
      lastCalculationErrorAt: row.lastCalculationErrorAt?.toISOString() ?? null,
      calculationLeaseExpiresAt: row.calculationLeaseExpiresAt?.toISOString() ?? null,
    };
  }
}
