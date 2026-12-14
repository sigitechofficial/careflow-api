import { ApprovalKind, Prisma } from '@prisma/client';

/**
 * RP-37: the organisation's financial approval policy (Settings → Financial approvals). One line per
 * approval kind: whether a second person must approve, and from what threshold.
 *
 * The threshold is compared with the request's measure, in the kind's unit (APPROVAL_KIND_INFO.unit):
 *  - money (£) for invoice runs (net total), funding (weekly budget), billable overrides (the size of the
 *    change), credit notes (the credit);
 *  - percent (%) for quotes (discount below the standard rates) and rate changes (largest change of
 *    any rate).
 * A null threshold means "always" (any amount). A request at or above the threshold needs a second
 * person; below it, the maker's own action is enough and is recorded as such.
 */
export type ApprovalKindPolicy = {
  requireSecondPerson: boolean;
  /** Decimal string in the kind's unit, or null = any amount. */
  threshold: string | null;
};

export type FinancialApprovalPolicy = Record<ApprovalKind, ApprovalKindPolicy>;

export type ApprovalKindInfo = {
  label: string;
  /** Permission a checker needs to approve or reject a request of this kind. */
  approvePermission: string;
  /** Who may see organisation-wide requests of this kind (besides company-wide users). */
  organisationPermission: string | null;
  unit: 'GBP' | 'PERCENT';
  /** What the threshold is compared with, in plain words for the settings page. */
  measureLabel: string;
};

export const APPROVAL_KIND_INFO: Record<ApprovalKind, ApprovalKindInfo> = {
  INVOICE_RUN: {
    label: 'Invoice run approval',
    approvePermission: 'billing.invoice_runs.approve',
    organisationPermission: 'billing.scope.organisation',
    unit: 'GBP',
    measureLabel: 'Net total of the run',
  },
  FUNDING: {
    label: 'Funding approval',
    approvePermission: 'service_users.funding.approve',
    organisationPermission: null,
    unit: 'GBP',
    measureLabel: 'Weekly budget of the funding line',
  },
  BILLABLE_OVERRIDE: {
    label: 'Visit charge change',
    approvePermission: 'billing.visit_reconciliations.override_approve',
    organisationPermission: null,
    unit: 'GBP',
    measureLabel: 'Size of the change to the visit charge',
  },
  QUOTE: {
    label: 'Quote approval',
    approvePermission: 'crm.quotes.approve',
    organisationPermission: null,
    unit: 'PERCENT',
    measureLabel: 'Discount below the standard rates',
  },
  RATE_CHANGE: {
    label: 'Rate change',
    approvePermission: 'billing.rates.approve',
    organisationPermission: 'billing.scope.organisation',
    unit: 'PERCENT',
    measureLabel: 'Largest change to any rate',
  },
  CREDIT_NOTE: {
    label: 'Credit note',
    approvePermission: 'billing.invoices.credit_approve',
    organisationPermission: 'billing.scope.organisation',
    unit: 'GBP',
    measureLabel: 'Amount credited',
  },
};

export const APPROVAL_KINDS = Object.keys(APPROVAL_KIND_INFO) as ApprovalKind[];

export const APPROVE_PERMISSIONS = [...new Set(APPROVAL_KINDS.map((k) => APPROVAL_KIND_INFO[k].approvePermission))];

/** Defaults (an organisation that never saved the policy): every kind needs a second person, any amount. */
export const DEFAULT_FINANCIAL_APPROVAL_POLICY: FinancialApprovalPolicy = Object.fromEntries(
  APPROVAL_KINDS.map((k) => [k, { requireSecondPerson: true, threshold: null }]),
) as FinancialApprovalPolicy;

const THRESHOLD_PATTERN = /^\d{1,10}(\.\d{1,2})?$/;

function parseLine(raw: unknown, fallback: ApprovalKindPolicy): ApprovalKindPolicy {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...fallback };
  const r = raw as Record<string, unknown>;
  const requireSecondPerson = typeof r.requireSecondPerson === 'boolean' ? r.requireSecondPerson : fallback.requireSecondPerson;
  let threshold = fallback.threshold;
  if (r.threshold === null) threshold = null;
  else if (typeof r.threshold === 'string' && THRESHOLD_PATTERN.test(r.threshold)) threshold = new Prisma.Decimal(r.threshold).toFixed(2);
  return { requireSecondPerson, threshold };
}

/** Stored JSON → full policy (unknown keys dropped, bad values fall back to the defaults). */
export function parseFinancialApprovalPolicy(raw: unknown): FinancialApprovalPolicy {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return Object.fromEntries(
    APPROVAL_KINDS.map((k) => [k, parseLine(obj[k], DEFAULT_FINANCIAL_APPROVAL_POLICY[k])]),
  ) as FinancialApprovalPolicy;
}

/** Errors in a policy change (empty = valid). Percent thresholds are at most 100. */
export function validateFinancialApprovalPolicyInput(input: Record<string, unknown>): string[] {
  const errors: string[] = [];
  for (const [key, value] of Object.entries(input)) {
    if (!APPROVAL_KINDS.includes(key as ApprovalKind)) {
      errors.push(`Unknown approval kind "${key}"`);
      continue;
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      errors.push(`${key}: expected { requireSecondPerson, threshold }`);
      continue;
    }
    const v = value as Record<string, unknown>;
    if (v.requireSecondPerson !== undefined && typeof v.requireSecondPerson !== 'boolean') {
      errors.push(`${key}.requireSecondPerson must be true or false`);
    }
    if (v.threshold !== undefined && v.threshold !== null) {
      if (typeof v.threshold !== 'string' || !THRESHOLD_PATTERN.test(v.threshold)) {
        errors.push(`${key}.threshold must be a number with at most 2 decimal places, or empty for "any amount"`);
      } else if (APPROVAL_KIND_INFO[key as ApprovalKind].unit === 'PERCENT' && new Prisma.Decimal(v.threshold).gt(100)) {
        errors.push(`${key}.threshold is a percentage (at most 100)`);
      }
    }
  }
  return errors;
}

/**
 * Whether a request of this kind and measure needs a second person under the policy line. A request
 * with no measure (unknown amount) always needs one when the kind requires a second person.
 */
export function needsSecondPerson(line: ApprovalKindPolicy, measure: Prisma.Decimal | null | undefined): boolean {
  if (!line.requireSecondPerson) return false;
  if (line.threshold === null) return true;
  if (measure === null || measure === undefined) return true;
  return measure.abs().gte(new Prisma.Decimal(line.threshold));
}
