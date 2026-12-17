import type { ChargeCard, FundingStatus, InitialAssessmentStatus, Prisma } from '@prisma/client';
import { evaluateCareActivation } from '../initial-assessments/initial-assessment-care-activation.util';
import { assessFundingBillingReadiness } from '../billing/funding-contract.util';
import {
  describeChargeCardSource,
  isChargeCardEffective,
  resolveChargeCardForPayer,
  type ChargeCardResolution,
} from '../billing/charge-card-assignment.util';
import { THIRD_PARTY_FUNDING_TYPE_CODES } from '../billing/quote-billing-readiness.util';
import {
  CARE_START_GATE_LABELS,
  CARE_START_GATES,
  type CareStartGateCode,
  type CareStartPolicyGateCode,
  type CareStartGateMode,
  type CareStartReadinessPolicy,
} from './care-start-readiness.policy';
import type { RecordGateState } from './care-start-record-checks';

/** A person with one of these statuses is never made Active again by a care-start route (re-admission is separate). */
export const TERMINAL_SERVICE_USER_STATUS_CODES: ReadonlySet<string> = new Set(['DECEASED', 'DISCHARGED']);
/** Statuses that are never put on the rota (with the inactive ones in service-user-active-flag.util). */
export const NEVER_ROSTERED_STATUS_CODES: ReadonlySet<string> = new Set(['PRE_ADMISSION', 'DECEASED', 'DISCHARGED', 'INACTIVE']);

/** Funding statuses that count as "approved to bill" for care start (PENDING / UNKNOWN do not). */
const READY_FUNDING_STATUSES: ReadonlySet<FundingStatus> = new Set(['APPROVED', 'ACTIVE'] as FundingStatus[]);
const PRIVATE_FUNDING_CODES: ReadonlySet<string> = new Set(['PRIVATE', 'SELF_FUNDED', 'FAMILY_FUNDED']);

export type ReadinessFundingLine = {
  id: string;
  status: FundingStatus;
  isActive: boolean;
  isPrimary: boolean;
  startDate: Date | null;
  endDate: Date | null;
  funderId: string | null;
  defaultChargeCardId: string | null;
  packageName: string | null;
  purchaseOrderNumber: string | null;
  purchaseOrderExpiresAt: Date | null;
  billingContactName: string | null;
  fundingTypeCode: string | null;
  funder: {
    name: string;
    defaultChargeCardId: string | null;
    contactName: string | null;
    email: string | null;
    privateClientServiceUserId: string | null;
  } | null;
};

export type ReadinessOverride = {
  id: string;
  gates: string[];
  reason: string;
  createdById: string;
  createdAt: Date;
  expiresAt: Date | null;
};

export type CareStartReadinessInput = {
  serviceUserId: string;
  /** Preferred or full name, for messages ("Cannot make Aisha Mohammed active yet: …"). */
  personName?: string | null;
  statusCode: string | null;
  statusName: string | null;
  locationId: string | null;
  careLevel: string | null;
  serviceUserDefaultChargeCardId: string | null;
  /** The person's own funding type code (demographic lookup's billing type), used when they have no funding line. */
  serviceUserFundingTypeCode: string | null;
  /**
   * Who is expected to pay, when no funding line is in force: the person's funding type, else the
   * source enquiry's funding type, else who commissioned the referral (council / NHS). Billing funding
   * type code (LOCAL_AUTHORITY, NHS, SELF_FUNDED, …) and where it came from, for the gate detail.
   */
  expectedPayer?: { code: string; source: 'PERSON' | 'ENQUIRY_FUNDING' | 'REFERRAL_COMMISSIONER' } | null;
  assessment: { id: string; status: InitialAssessmentStatus; metadata: Prisma.JsonValue | null } | null;
  /** Every live funding line (the evaluator picks the ones in force on `at`). */
  fundingLines: ReadinessFundingLine[];
  /** Live charge cards (any status; the evaluator keeps ACTIVE ones effective on `at`). */
  chargeCards: ChargeCard[];
  carePlans: { current: number; drafts: number };
  agreement: { quoteAgreementAt: Date | null; recordedAt: Date | null; reference: string | null };
  overrides: ReadinessOverride[];
  /** SET-2: record checks switched on in General settings (`loadRecordGates`). */
  recordGates?: RecordGateState[];
  /** The day care starts (or today): funding and charge cards must be in force on it. */
  at: Date;
  /** Already Active with care started before the policy's start date (see CareStartReadinessPolicy.enforceFrom). */
  establishedBeforePolicy?: boolean;
};

export type CareStartGateResult = {
  code: CareStartGateCode;
  label: string;
  mode: CareStartGateMode;
  met: boolean;
  /** Plain-English state, e.g. "No funding line in force on 12 Dec 2026". */
  detail: string;
  /** Where the gap is fixed (admin route relative to the person). */
  fix: { tab: string; label: string } | null;
  /** In force manager override covering this gate. */
  override: { id: string; reason: string; createdById: string; createdAt: string; expiresAt: string | null } | null;
};

export type CareStartReadinessResult = {
  serviceUserId: string;
  personName: string | null;
  status: { code: string | null; name: string | null };
  /** DECEASED / DISCHARGED: cannot be made Active by any care-start route. */
  terminal: boolean;
  /** Can be put on the rota at all (status rule, before gates). */
  rosterableStatus: boolean;
  at: string;
  gates: CareStartGateResult[];
  /** Hard gates not met and not overridden. */
  blocking: CareStartGateCode[];
  /** Soft gates not met. */
  warnings: CareStartGateCode[];
  /** No blocking gate (status rules are separate: see `terminal` / `rosterableStatus`). */
  ready: boolean;
  /**
   * Active with care started before the policy took effect: the rota keeps their visits while the
   * gaps are worked through (activation and new care packages are still checked).
   */
  establishedBeforePolicy: boolean;
};

const fmtDay = (d: Date) =>
  d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

const startOfUtcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

/** Funding lines in force on `at` (dated: a line with no start date is not in force). */
export function fundingLinesInForce(lines: ReadinessFundingLine[], at: Date): ReadinessFundingLine[] {
  const day = startOfUtcDay(at).getTime();
  return lines.filter(
    (l) =>
      l.isActive &&
      l.startDate != null &&
      startOfUtcDay(l.startDate).getTime() <= day &&
      (l.endDate == null || startOfUtcDay(l.endDate).getTime() >= day),
  );
}

/**
 * The charge card that would price this person's visits on `at` for one funding line (or, with no
 * line, for the person): billing's own order (`resolveChargeCardForPayer`, shared with
 * ChargeCardsService.resolveForServiceUser) — the line's card, the person's card, the funder's card,
 * then the best matching assignment. Only ACTIVE cards in force on `at` count.
 */
export function resolveReadinessChargeCard(
  input: Pick<CareStartReadinessInput, 'serviceUserId' | 'locationId' | 'careLevel' | 'serviceUserDefaultChargeCardId' | 'chargeCards'>,
  line: ReadinessFundingLine | null,
  at: Date,
): ChargeCardResolution<ChargeCard> {
  const byId = (id: string | null | undefined) => (id ? (input.chargeCards.find((x) => x.id === id) ?? null) : null);
  return resolveChargeCardForPayer({
    serviceUser: {
      id: input.serviceUserId,
      locationId: input.locationId,
      careLevel: input.careLevel,
      defaultChargeCard: byId(input.serviceUserDefaultChargeCardId),
    },
    funding: line
      ? {
          id: line.id,
          funderId: line.funderId,
          packageName: line.packageName,
          defaultChargeCard: byId(line.defaultChargeCardId),
          funderDefaultChargeCard: byId(line.funder?.defaultChargeCardId),
        }
      : null,
    cards: input.chargeCards,
    at,
    explicitCardUsable: (c) => c.status === 'ACTIVE' && isChargeCardEffective(c, at),
  });
}

/**
 * CHARGE_CARD gate. Met only when, for every payer in force, the card billing would use was set up for
 * that payer: the funding line's, the person's or the funder's own card, or one attached to that line,
 * person, funder or package. A general card (organisation default, branch, service type, household)
 * matches everyone, so it does not show anyone priced this person's care for their funder — the review
 * found a council-funded person passing on "Private Client — Premium" (an organisation default).
 * With no funding line in force the person is the payer, unless their funding type says a council, the
 * NHS or a direct payment pays (the RP-19 FUNDING_TYPE_MISMATCH rule): then there is no payer to price for.
 */
function chargeCardGate(input: CareStartReadinessInput, at: Date): { met: boolean; detail: string; fix: CareStartGateResult['fix'] } {
  const inForce = fundingLinesInForce(input.fundingLines, at);
  const fixCard = { tab: 'charge-card', label: 'Assign a charge card' };
  const expected = input.expectedPayer ?? (input.serviceUserFundingTypeCode ? { code: input.serviceUserFundingTypeCode, source: 'PERSON' as const } : null);
  if (!inForce.length && expected && THIRD_PARTY_FUNDING_TYPE_CODES.has(expected.code)) {
    const why =
      expected.source === 'PERSON'
        ? 'their funding type says'
        : expected.source === 'ENQUIRY_FUNDING'
          ? "the enquiry's funding type says"
          : 'the referral was commissioned by a council or the NHS, so';
    return {
      met: false,
      detail: `No funding line in force on ${fmtDay(at)}, and ${why} a third party pays: there is no funder to price visits for yet (add the funding line, then the card agreed with the funder)`,
      fix: { tab: 'funding', label: 'Add the funding line' },
    };
  }
  const payers: Array<{ line: ReadinessFundingLine | null; name: string }> = inForce.length
    ? inForce.map((l) => ({ line: l, name: l.funder?.name ?? l.packageName ?? 'Funding line' }))
    : [{ line: null, name: 'The person (no funding line in force)' }];
  const ok: string[] = [];
  const gaps: string[] = [];
  for (const p of payers) {
    const r = resolveReadinessChargeCard(input, p.line, at);
    const where = describeChargeCardSource(r);
    if (!r.chargeCard) {
      gaps.push(`${p.name}: no charge card in force on ${fmtDay(at)}`);
    } else if (!r.payerSpecific) {
      gaps.push(
        `${p.name}: only the general card "${r.chargeCard.name}" (${where}) would apply; it is not set for this ${p.line ? 'funder' : 'person'}, so assign the card agreed for ${p.line ? 'the funding line, the person or the funder' : 'the person'}`,
      );
    } else {
      ok.push(`${p.name}: ${r.chargeCard.name} (${where})`);
    }
  }
  return gaps.length
    ? { met: false, detail: gaps.join('; '), fix: fixCard }
    : { met: true, detail: `Priced for each payer: ${ok.join('; ')}`, fix: null };
}

/** Whether the person pays (in part) for their own care: a private payer line in force, else their funding type. */
export function isPrivateClient(input: CareStartReadinessInput, inForce: ReadinessFundingLine[]): boolean {
  if (inForce.length) {
    return inForce.some(
      (l) =>
        (l.fundingTypeCode != null && PRIVATE_FUNDING_CODES.has(l.fundingTypeCode)) ||
        l.funder?.privateClientServiceUserId === input.serviceUserId,
    );
  }
  return input.serviceUserFundingTypeCode != null && PRIVATE_FUNDING_CODES.has(input.serviceUserFundingTypeCode);
}

function gateState(input: CareStartReadinessInput, code: CareStartPolicyGateCode): { met: boolean; detail: string; fix: CareStartGateResult['fix'] } {
  const at = input.at;
  switch (code) {
    case 'ASSESSMENT': {
      if (!input.assessment) {
        return { met: false, detail: 'No initial assessment', fix: { tab: 'initial-assessment', label: 'Start the initial assessment' } };
      }
      const ev = evaluateCareActivation({ status: input.assessment.status, metadata: input.assessment.metadata });
      return ev.eligible
        ? { met: true, detail: 'Initial assessment reviewed; manager approved care start', fix: null }
        : { met: false, detail: ev.blockers.join('; '), fix: { tab: 'initial-assessment', label: 'Open the initial assessment' } };
    }
    case 'FUNDING': {
      const inForce = fundingLinesInForce(input.fundingLines, at);
      if (!inForce.length) {
        const undated = input.fundingLines.some((l) => l.isActive && !l.startDate);
        return {
          met: false,
          detail: undated
            ? `No dated funding line in force on ${fmtDay(at)} (a line has no start date)`
            : `No funding line in force on ${fmtDay(at)}`,
          fix: { tab: 'funding', label: 'Add or date the funding line' },
        };
      }
      const problems: string[] = [];
      for (const l of inForce) {
        const name = l.funder?.name ?? 'Funding line';
        if (!READY_FUNDING_STATUSES.has(l.status)) {
          problems.push(`${name}: ${l.status === 'PENDING' ? 'awaiting approval' : `status ${l.status.toLowerCase()}`}`);
          continue;
        }
        const r = assessFundingBillingReadiness({
          status: l.status,
          isActive: l.isActive,
          funderId: l.funderId,
          defaultChargeCardId: l.defaultChargeCardId,
          funderDefaultChargeCardId: l.funder?.defaultChargeCardId ?? null,
          purchaseOrderNumber: l.purchaseOrderNumber,
          purchaseOrderExpiresAt: l.purchaseOrderExpiresAt,
          billingContactName: l.billingContactName,
          funderBillingContact: l.funder?.contactName ?? l.funder?.email ?? null,
        });
        // The charge card is its own gate (it can also come from the person or a matching assignment).
        const issues = r.issues.filter((i) => !i.startsWith('No charge card'));
        if (issues.length) problems.push(`${name}: ${issues.join(', ')}`);
      }
      return problems.length
        ? { met: false, detail: problems.join('; '), fix: { tab: 'funding', label: 'Complete the funding line' } }
        : { met: true, detail: `${inForce.length} funding line${inForce.length === 1 ? '' : 's'} in force and ready to bill`, fix: null };
    }
    case 'CHARGE_CARD':
      return chargeCardGate(input, at);
    case 'CARE_PLAN':
      return input.carePlans.current > 0
        ? { met: true, detail: `${input.carePlans.current} current care plan${input.carePlans.current === 1 ? '' : 's'}`, fix: null }
        : {
            met: false,
            detail: input.carePlans.drafts ? 'Care plan drafted but not published' : 'No published care plan',
            fix: { tab: 'care-plans', label: 'Publish the care plan' },
          };
    case 'AGREEMENT': {
      const inForce = fundingLinesInForce(input.fundingLines, at);
      if (!isPrivateClient(input, inForce)) {
        return { met: true, detail: 'Not a private client (no client agreement needed)', fix: null };
      }
      if (input.agreement.recordedAt) {
        return {
          met: true,
          detail: `Care agreement recorded ${fmtDay(input.agreement.recordedAt)}${input.agreement.reference ? ` (${input.agreement.reference})` : ''}`,
          fix: null,
        };
      }
      if (input.agreement.quoteAgreementAt) {
        return { met: true, detail: `Agreement recorded on the accepted quote ${fmtDay(input.agreement.quoteAgreementAt)}`, fix: null };
      }
      return { met: false, detail: 'Private client: no signed care agreement recorded', fix: { tab: 'onboarding', label: 'Record the signed agreement' } };
    }
  }
}

/** Evaluates the policy for one person. Pure: everything it needs is in `input`. */
export function evaluateCareStartReadiness(
  input: CareStartReadinessInput,
  policy: CareStartReadinessPolicy,
  now: Date = new Date(),
): CareStartReadinessResult {
  const liveOverrides = input.overrides.filter((o) => !o.expiresAt || o.expiresAt.getTime() > now.getTime());
  // A record check stops care from starting; it never takes visits away from someone already receiving care.
  const receivingCare = input.statusCode != null && !NEVER_ROSTERED_STATUS_CODES.has(input.statusCode);
  const checks: Array<{ code: CareStartGateCode; mode: CareStartGateMode; state: Pick<CareStartGateResult, 'met' | 'detail' | 'fix'> }> = [
    ...CARE_START_GATES.map((code) => ({
      code,
      mode: policy.gates[code],
      state:
        policy.gates[code] === 'OFF'
          ? { met: true, detail: 'Not checked (Settings → Care start readiness)', fix: null }
          : gateState(input, code),
    })),
    ...(input.recordGates ?? []).map((state) => ({
      code: state.code,
      mode: (receivingCare ? 'WARN' : 'BLOCK') as CareStartGateMode,
      state,
    })),
  ];
  const gates: CareStartGateResult[] = checks.map(({ code, mode, state }) => {
    const ov = !state.met ? liveOverrides.find((o) => o.gates.includes(code)) : undefined;
    return {
      code,
      label: CARE_START_GATE_LABELS[code],
      mode,
      met: state.met,
      detail: state.detail,
      fix: state.fix,
      override: ov
        ? {
            id: ov.id,
            reason: ov.reason,
            createdById: ov.createdById,
            createdAt: ov.createdAt.toISOString(),
            expiresAt: ov.expiresAt?.toISOString() ?? null,
          }
        : null,
    };
  });
  const blocking = gates.filter((g) => g.mode === 'BLOCK' && !g.met && !g.override).map((g) => g.code);
  const warnings = gates.filter((g) => g.mode === 'WARN' && !g.met).map((g) => g.code);
  const code = input.statusCode;
  return {
    serviceUserId: input.serviceUserId,
    personName: input.personName?.trim() || null,
    status: { code, name: input.statusName },
    terminal: code != null && TERMINAL_SERVICE_USER_STATUS_CODES.has(code),
    rosterableStatus: !(code != null && NEVER_ROSTERED_STATUS_CODES.has(code)),
    at: startOfUtcDay(input.at).toISOString().slice(0, 10),
    gates,
    blocking,
    warnings,
    ready: blocking.length === 0,
    establishedBeforePolicy: input.establishedBeforePolicy === true && code === 'ACTIVE',
  };
}

const trimStop = (s: string) => s.trim().replace(/[.\s]+$/, '');

/** One entry per blocking gate ("Label: detail", no trailing full stop), for messages and bulk rota reasons. */
export function blockingSummary(result: CareStartReadinessResult): string[] {
  return result.gates
    .filter((g) => result.blocking.includes(g.code))
    .map((g) => `${g.label}: ${trimStop(g.detail)}`);
}

/** Where care is being started, for the refusal sentence. */
export type CareStartAction = 'ACTIVATION' | 'VISIT_PLAN_ACTIVATION' | 'SCHEDULING' | 'CONVERSION';

function actionPhrase(action: CareStartAction, name: string | null): string {
  const who = name ?? 'this person';
  const whose = name ? `${name}'s` : "this person's";
  switch (action) {
    case 'ACTIVATION':
      return `make ${who} active`;
    case 'VISIT_PLAN_ACTIVATION':
      return `activate ${whose} care package`;
    case 'SCHEDULING':
      return `put ${whose} visits on the rota`;
    case 'CONVERSION':
      return `convert this enquiry and make ${who} active`;
  }
}

/** "N required checks are not met" (the short summary the blocked dialog shows above its gate list). */
export function blockingCountPhrase(n: number): string {
  return `${n} required check${n === 1 ? ' is' : 's are'} not met`;
}

/**
 * The refusal as one readable sentence, e.g. "Cannot make Aisha Mohammed active yet: 2 required
 * checks are not met (Initial assessment …: No initial assessment; Funding line …: No funding line in
 * force on 6 Dec 2026)." Each gate is separated, so the message reads properly wherever it is shown
 * on its own (toasts, logs, API clients); the admin dialog shows the short summary and lists the gates.
 */
export function notReadyMessage(result: CareStartReadinessResult, action: CareStartAction): string {
  const gaps = blockingSummary(result);
  return `Cannot ${actionPhrase(action, result.personName)} yet: ${blockingCountPhrase(gaps.length)} (${gaps.join('; ')}).`;
}

/** The rota refusal as one sentence; `reasons` are the per-person reasons from the roster check. */
export function rosterRefusalMessage(reasons: string[], who: string | null = null): string {
  const cleaned = reasons.map(trimStop).filter(Boolean);
  return `Visits cannot be put on the rota for ${who ?? 'this person'} yet: ${cleaned.join('; ')}.`;
}
