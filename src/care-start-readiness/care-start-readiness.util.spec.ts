import type { ChargeCard } from '@prisma/client';
import {
  DEFAULT_CARE_START_READINESS_POLICY,
  parseCareStartReadinessPolicy,
  validateCareStartReadinessPolicyInput,
  type CareStartReadinessPolicy,
} from './care-start-readiness.policy';
import {
  evaluateCareStartReadiness,
  fundingLinesInForce,
  notReadyMessage,
  resolveReadinessChargeCard,
  rosterRefusalMessage,
  type CareStartReadinessInput,
  type ReadinessFundingLine,
} from './care-start-readiness.util';

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const AT = day('2026-12-10');

function card(id: string, over: Partial<ChargeCard> = {}): ChargeCard {
  return {
    id,
    name: `Card ${id}`,
    status: 'ACTIVE',
    effectiveFrom: day('2026-01-01'),
    effectiveTo: null,
    assignmentLevel: 'SERVICE_USER',
    assignmentTargetId: 'su1',
    assignmentTargetKey: null,
    updatedAt: day('2026-01-01'),
    ...over,
  } as unknown as ChargeCard;
}

function line(over: Partial<ReadinessFundingLine> = {}): ReadinessFundingLine {
  return {
    id: 'f1',
    status: 'ACTIVE',
    isActive: true,
    isPrimary: true,
    startDate: day('2026-12-01'),
    endDate: null,
    funderId: 'funder1',
    defaultChargeCardId: 'c1',
    packageName: null,
    purchaseOrderNumber: null,
    purchaseOrderExpiresAt: null,
    billingContactName: 'Accounts',
    fundingTypeCode: 'LOCAL_AUTHORITY',
    funder: { name: 'Greenwich Council', defaultChargeCardId: null, contactName: 'AP', email: null, privateClientServiceUserId: null },
    ...over,
  };
}

function input(over: Partial<CareStartReadinessInput> = {}): CareStartReadinessInput {
  return {
    serviceUserId: 'su1',
    statusCode: 'PRE_ADMISSION',
    statusName: 'Pre-admission',
    locationId: 'loc-a',
    careLevel: null,
    serviceUserDefaultChargeCardId: null,
    serviceUserFundingTypeCode: null,
    assessment: { id: 'ia1', status: 'REVIEWED', metadata: { approvedForCareStart: true } },
    fundingLines: [line()],
    chargeCards: [card('c1')],
    carePlans: { current: 1, drafts: 0 },
    agreement: { quoteAgreementAt: null, recordedAt: null, reference: null },
    overrides: [],
    at: AT,
    ...over,
  };
}

const policy = DEFAULT_CARE_START_READINESS_POLICY;
const gate = (r: ReturnType<typeof evaluateCareStartReadiness>, code: string) => r.gates.find((g) => g.code === code)!;

describe('RP-12 care-start readiness — evaluation', () => {
  it('a person assessed, approved, funded, priced and with a care plan is ready', () => {
    const r = evaluateCareStartReadiness(input(), policy);
    expect(r.ready).toBe(true);
    expect(r.blocking).toEqual([]);
    expect(r.gates.every((g) => g.met)).toBe(true);
  });

  it('assessment: only a REVIEWED assessment with care start approved counts (a submitted one does not)', () => {
    const none = evaluateCareStartReadiness(input({ assessment: null }), policy);
    expect(none.blocking).toContain('ASSESSMENT');
    expect(gate(none, 'ASSESSMENT').detail).toBe('No initial assessment');
    const submitted = evaluateCareStartReadiness(input({ assessment: { id: 'ia', status: 'SUBMITTED', metadata: { approvedForCareStart: true } } }), policy);
    expect(submitted.blocking).toContain('ASSESSMENT');
    const notApproved = evaluateCareStartReadiness(input({ assessment: { id: 'ia', status: 'REVIEWED', metadata: {} } }), policy);
    expect(gate(notApproved, 'ASSESSMENT').detail).toContain('Manager has not approved care start');
  });

  it('funding: needs a dated line in force on the care start day, approved, with a funder and billing contact', () => {
    expect(evaluateCareStartReadiness(input({ fundingLines: [] }), policy).blocking).toContain('FUNDING');
    const undated = evaluateCareStartReadiness(input({ fundingLines: [line({ startDate: null })] }), policy);
    expect(gate(undated, 'FUNDING').detail).toContain('a line has no start date');
    const future = evaluateCareStartReadiness(input({ fundingLines: [line({ startDate: day('2026-12-20') })] }), policy);
    expect(future.blocking).toContain('FUNDING');
    const ended = evaluateCareStartReadiness(input({ fundingLines: [line({ endDate: day('2026-12-09') })] }), policy);
    expect(ended.blocking).toContain('FUNDING');
    const pending = evaluateCareStartReadiness(input({ fundingLines: [line({ status: 'PENDING' })] }), policy);
    expect(gate(pending, 'FUNDING').detail).toBe('Greenwich Council: awaiting approval');
    const noContact = evaluateCareStartReadiness(
      input({ fundingLines: [line({ billingContactName: null, funder: { name: 'X', defaultChargeCardId: null, contactName: null, email: null, privateClientServiceUserId: null } })] }),
      policy,
    );
    expect(gate(noContact, 'FUNDING').detail).toContain('Billing contact missing');
    // The charge card is its own gate, not repeated under funding.
    const noCard = evaluateCareStartReadiness(input({ fundingLines: [line({ defaultChargeCardId: null })], chargeCards: [] }), policy);
    expect(gate(noCard, 'FUNDING').met).toBe(true);
    expect(noCard.blocking).toEqual(['CHARGE_CARD']);
  });

  it('funding lines in force are dated and inclusive of start and end days', () => {
    const lines = [line({ id: 'a', startDate: AT }), line({ id: 'b', startDate: day('2026-11-01'), endDate: AT }), line({ id: 'c', startDate: null })];
    expect(fundingLinesInForce(lines, AT).map((l) => l.id)).toEqual(['a', 'b']);
  });

  it('charge card: resolved in billing order (line, person, funder, best match), active and in force', () => {
    const base = input();
    expect(resolveReadinessChargeCard(base, line(), AT).source).toBe('EXPLICIT_FUNDING');
    expect(resolveReadinessChargeCard({ ...base, serviceUserDefaultChargeCardId: 'c1' }, line({ defaultChargeCardId: null }), AT).source).toBe('EXPLICIT_SERVICE_USER');
    expect(
      resolveReadinessChargeCard(base, line({ defaultChargeCardId: null, funder: { ...line().funder!, defaultChargeCardId: 'c1' } }), AT).source,
    ).toBe('EXPLICIT_FUNDER');
    expect(resolveReadinessChargeCard(base, line({ defaultChargeCardId: null }), AT).source).toBe('MATCHED');
    // A card that has not started yet, or is not active, does not count.
    const notYet = { ...base, chargeCards: [card('c1', { effectiveFrom: day('2027-01-01') })] };
    expect(resolveReadinessChargeCard(notYet, line(), AT).source).toBe('NONE');
    const r = evaluateCareStartReadiness(notYet, policy);
    expect(gate(r, 'CHARGE_CARD').detail).toContain('Greenwich Council');
  });

  it('care plan and agreement are soft by default: unmet ones are warnings, not blockers', () => {
    const r = evaluateCareStartReadiness(
      input({ carePlans: { current: 0, drafts: 1 }, fundingLines: [line({ fundingTypeCode: 'PRIVATE' })] }),
      policy,
    );
    expect(r.ready).toBe(true);
    expect(r.warnings.sort()).toEqual(['AGREEMENT', 'CARE_PLAN']);
    expect(gate(r, 'CARE_PLAN').detail).toBe('Care plan drafted but not published');
  });

  it('agreement: needed only for private clients; met by the person record or the accepted quote', () => {
    const council = evaluateCareStartReadiness(input(), { ...policy, gates: { ...policy.gates, AGREEMENT: 'BLOCK' } });
    expect(gate(council, 'AGREEMENT').met).toBe(true);
    const hard: CareStartReadinessPolicy = { ...policy, gates: { ...policy.gates, AGREEMENT: 'BLOCK' } };
    const payerAccount = line({ fundingTypeCode: 'LOCAL_AUTHORITY', funder: { ...line().funder!, privateClientServiceUserId: 'su1' } });
    expect(evaluateCareStartReadiness(input({ fundingLines: [payerAccount] }), hard).blocking).toEqual(['AGREEMENT']);
    expect(
      evaluateCareStartReadiness(input({ fundingLines: [payerAccount], agreement: { quoteAgreementAt: day('2026-12-01'), recordedAt: null, reference: null } }), hard).ready,
    ).toBe(true);
    expect(
      evaluateCareStartReadiness(input({ fundingLines: [], serviceUserFundingTypeCode: 'SELF_FUNDED', agreement: { quoteAgreementAt: null, recordedAt: day('2026-12-02'), reference: 'DOC-1' } }), hard).gates.find((g) => g.code === 'AGREEMENT')!.detail,
    ).toContain('DOC-1');
  });

  it('a gate set to OFF is not checked; WARN never blocks', () => {
    const off: CareStartReadinessPolicy = { ...policy, gates: { ASSESSMENT: 'OFF', FUNDING: 'WARN', CHARGE_CARD: 'BLOCK', CARE_PLAN: 'OFF', AGREEMENT: 'OFF' } };
    const r = evaluateCareStartReadiness(input({ assessment: null, fundingLines: [] , chargeCards: [card('c1')], serviceUserDefaultChargeCardId: 'c1' }), off);
    expect(gate(r, 'ASSESSMENT').met).toBe(true);
    expect(r.warnings).toEqual(['FUNDING']);
    expect(r.ready).toBe(true);
  });

  it('an override in force covers only the gates it names, until it expires', () => {
    const now = day('2026-12-06');
    const ov = { id: 'o1', gates: ['FUNDING'], reason: 'Council confirmed by phone', createdById: 'm1', createdAt: now, expiresAt: day('2027-01-03') };
    const r = evaluateCareStartReadiness(input({ fundingLines: [], chargeCards: [], overrides: [ov] }), policy, now);
    expect(gate(r, 'FUNDING').override?.id).toBe('o1');
    expect(r.blocking).toEqual(['CHARGE_CARD']);
    const expired = evaluateCareStartReadiness(input({ fundingLines: [], overrides: [ov] }), policy, day('2027-01-04'));
    expect(expired.blocking).toContain('FUNDING');
  });

  it('status rules: Deceased and Discharged are terminal; Pre-admission is never rostered', () => {
    expect(evaluateCareStartReadiness(input({ statusCode: 'DECEASED' }), policy).terminal).toBe(true);
    expect(evaluateCareStartReadiness(input({ statusCode: 'DISCHARGED' }), policy).terminal).toBe(true);
    expect(evaluateCareStartReadiness(input({ statusCode: 'PRE_ADMISSION' }), policy).rosterableStatus).toBe(false);
    expect(evaluateCareStartReadiness(input({ statusCode: 'ACTIVE' }), policy).rosterableStatus).toBe(true);
    expect(evaluateCareStartReadiness(input({ statusCode: 'ON_HOLD' }), policy).terminal).toBe(false);
  });
});

describe('RP-12 care-start readiness — policy start date', () => {
  it('marks only Active people whose care started before the policy as established', () => {
    expect(evaluateCareStartReadiness(input({ statusCode: 'ACTIVE', establishedBeforePolicy: true }), policy).establishedBeforePolicy).toBe(true);
    expect(evaluateCareStartReadiness(input({ statusCode: 'PRE_ADMISSION', establishedBeforePolicy: true }), policy).establishedBeforePolicy).toBe(false);
    expect(evaluateCareStartReadiness(input({ statusCode: 'ACTIVE' }), policy).establishedBeforePolicy).toBe(false);
  });

  it('parses and validates the start date', () => {
    expect(parseCareStartReadinessPolicy({ enforceFrom: '2026-12-06' }).enforceFrom).toBe('2026-12-06');
    expect(parseCareStartReadinessPolicy({ enforceFrom: 'soon' }).enforceFrom).toBeNull();
    expect(validateCareStartReadinessPolicyInput({ enforceFrom: '06/12/2026' })).toHaveLength(1);
    expect(validateCareStartReadinessPolicyInput({ enforceFrom: null })).toEqual([]);
  });
});

describe('RP-12 care-start readiness — policy', () => {
  it('defaults: assessment, funding and charge card hard; care plan and agreement soft', () => {
    expect(parseCareStartReadinessPolicy({})).toEqual(DEFAULT_CARE_START_READINESS_POLICY);
    expect(DEFAULT_CARE_START_READINESS_POLICY.gates).toEqual({
      ASSESSMENT: 'BLOCK',
      FUNDING: 'BLOCK',
      CHARGE_CARD: 'BLOCK',
      CARE_PLAN: 'WARN',
      AGREEMENT: 'WARN',
    });
  });

  it('keeps saved values and ignores unknown or invalid ones', () => {
    const p = parseCareStartReadinessPolicy({ gates: { CARE_PLAN: 'BLOCK', FUNDING: 'NOPE', OTHER: 'OFF' }, overrideReasonMinLength: 5, overrideValidDays: 7 });
    expect(p.gates.CARE_PLAN).toBe('BLOCK');
    expect(p.gates.FUNDING).toBe('BLOCK');
    expect(p.overrideReasonMinLength).toBe(20);
    expect(p.overrideValidDays).toBe(7);
  });

  it('validates input from the settings screen', () => {
    expect(validateCareStartReadinessPolicyInput({ gates: { CARE_PLAN: 'BLOCK' }, overrideReasonMinLength: 10, overrideValidDays: 90 })).toEqual([]);
    expect(validateCareStartReadinessPolicyInput({ gates: { X: 'BLOCK', FUNDING: 'maybe' }, overrideReasonMinLength: 3, overrideValidDays: 91 })).toHaveLength(4);
  });
});

describe('RP-61 care-start refusal message', () => {
  it('is one readable sentence naming the person, the count and each gate separated', () => {
    const r = evaluateCareStartReadiness(
      input({ personName: 'Aisha Mohammed', assessment: null, fundingLines: [], chargeCards: [card('c1')] }),
      { ...policy, gates: { ...policy.gates, CHARGE_CARD: 'OFF' } },
    );
    expect(notReadyMessage(r, 'ACTIVATION')).toBe(
      'Cannot make Aisha Mohammed active yet: 2 required checks are not met ' +
        '(Initial assessment reviewed and care start approved: No initial assessment; ' +
        'Funding line in force and ready to bill: No funding line in force on 10 Dec 2026).',
    );
  });

  it('words each place care starts, and falls back to "this person" with no name', () => {
    const r = evaluateCareStartReadiness(input({ assessment: null }), policy);
    expect(notReadyMessage(r, 'VISIT_PLAN_ACTIVATION')).toMatch(/^Cannot activate this person's care package yet: 1 required check is not met \(/);
    expect(notReadyMessage({ ...r, personName: 'Ann Lee' }, 'SCHEDULING')).toMatch(/^Cannot put Ann Lee's visits on the rota yet/);
    expect(notReadyMessage({ ...r, personName: 'Ann Lee' }, 'CONVERSION')).toMatch(/^Cannot convert this enquiry and make Ann Lee active yet/);
  });

  it('separates rota reasons and does not double full stops', () => {
    expect(rosterRefusalMessage(['Pre-admission people are not put on the rota', 'Funding: none.'])).toBe(
      'Visits cannot be put on the rota for this person yet: Pre-admission people are not put on the rota; Funding: none.',
    );
  });
});

describe('RP-62 charge card gate: met only by a card set up for the payer in force', () => {
  const orgDefault = card('org', { name: 'Private Client — Premium', assignmentLevel: 'ORGANISATION_DEFAULT', assignmentTargetId: null });

  it('a council line priced only by an organisation default card is not met, and says why', () => {
    const r = evaluateCareStartReadiness(input({ fundingLines: [line({ defaultChargeCardId: null })], chargeCards: [orgDefault] }), policy);
    const g = gate(r, 'CHARGE_CARD');
    expect(g.met).toBe(false);
    expect(g.detail).toBe(
      'Greenwich Council: only the general card "Private Client — Premium" (organisation default) would apply; it is not set for this funder, so assign the card agreed for the funding line, the person or the funder',
    );
    expect(r.blocking).toEqual(['CHARGE_CARD']);
  });

  it('a card attached to the funder (or the line, person or package) is met and names where it came from', () => {
    const funderCard = card('fc', { name: 'Greenwich LA rates', assignmentLevel: 'FUNDER', assignmentTargetId: 'funder1' });
    const r = evaluateCareStartReadiness(input({ fundingLines: [line({ defaultChargeCardId: null })], chargeCards: [orgDefault, funderCard] }), policy);
    expect(gate(r, 'CHARGE_CARD')).toEqual(expect.objectContaining({ met: true, detail: 'Priced for each payer: Greenwich Council: Greenwich LA rates (attached to this funder)' }));
    const explicit = evaluateCareStartReadiness(input(), policy);
    expect(gate(explicit, 'CHARGE_CARD').detail).toBe("Priced for each payer: Greenwich Council: Card c1 (the funding line's card)");
  });

  it('every payer in force needs its own card: a council share priced, a private share not, is not met', () => {
    const council = line();
    const privateShare = line({ id: 'f2', defaultChargeCardId: null, funderId: 'payer2', fundingTypeCode: 'PRIVATE', funder: { name: 'Jo Smith (paying for Ann)', defaultChargeCardId: null, contactName: 'Jo', email: null, privateClientServiceUserId: 'su1' } });
    const r = evaluateCareStartReadiness(input({ fundingLines: [council, privateShare], chargeCards: [card('c1', { assignmentLevel: 'FUNDING_CONTRACT', assignmentTargetId: 'f1' }), orgDefault] }), policy);
    expect(gate(r, 'CHARGE_CARD').met).toBe(false);
    expect(gate(r, 'CHARGE_CARD').detail).toMatch(/^Jo Smith \(paying for Ann\): only the general card/);
  });

  it('no funding line and a council-commissioned referral: no funder to price for (the coordinator case)', () => {
    const r = evaluateCareStartReadiness(
      input({ fundingLines: [], expectedPayer: { code: 'LOCAL_AUTHORITY', source: 'REFERRAL_COMMISSIONER' }, chargeCards: [orgDefault] }),
      policy,
    );
    expect(gate(r, 'CHARGE_CARD').met).toBe(false);
    expect(gate(r, 'CHARGE_CARD').detail).toContain('the referral was commissioned by a council or the NHS, so a third party pays');
  });

  it('no funding line and a council funding type: no funder to price for, even with a general card', () => {
    const r = evaluateCareStartReadiness(
      input({ fundingLines: [], serviceUserFundingTypeCode: 'LOCAL_AUTHORITY', chargeCards: [orgDefault] }),
      policy,
    );
    expect(gate(r, 'CHARGE_CARD').met).toBe(false);
    expect(gate(r, 'CHARGE_CARD').detail).toMatch(/^No funding line in force on 10 Dec 2026, and their funding type says a third party pays/);
    expect(gate(r, 'CHARGE_CARD').fix?.tab).toBe('funding');
  });

  it('no funding line and a private person: their own card is met, a general card is not', () => {
    const own = evaluateCareStartReadiness(
      input({ fundingLines: [], serviceUserFundingTypeCode: 'SELF_FUNDED', serviceUserDefaultChargeCardId: 'c1', chargeCards: [card('c1'), orgDefault] }),
      policy,
    );
    expect(gate(own, 'CHARGE_CARD').met).toBe(true);
    const general = evaluateCareStartReadiness(input({ fundingLines: [], serviceUserFundingTypeCode: 'SELF_FUNDED', chargeCards: [orgDefault] }), policy);
    expect(gate(general, 'CHARGE_CARD').met).toBe(false);
  });
});

describe('record checks switched on in General settings (SET-2)', () => {
  const recordGates = [{ code: 'MEDICINE_LIST' as const, met: false, detail: 'No medicines recorded', fix: null }];

  it('adds nothing when none is on', () => {
    expect(evaluateCareStartReadiness(input(), DEFAULT_CARE_START_READINESS_POLICY).gates).toHaveLength(5);
  });

  it('stops care from starting, and only warns for someone already receiving care', () => {
    const start = evaluateCareStartReadiness(input({ recordGates }), DEFAULT_CARE_START_READINESS_POLICY);
    expect(start.blocking).toContain('MEDICINE_LIST');
    const active = evaluateCareStartReadiness(input({ recordGates, statusCode: 'ACTIVE' }), DEFAULT_CARE_START_READINESS_POLICY);
    expect(active.blocking).not.toContain('MEDICINE_LIST');
    expect(active.warnings).toContain('MEDICINE_LIST');
  });
});
