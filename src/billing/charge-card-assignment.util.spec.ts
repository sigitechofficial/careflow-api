import type { ChargeCard } from '@prisma/client';
import { describeChargeCardSource, resolveChargeCardForPayer } from './charge-card-assignment.util';

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

function card(id: string, over: Partial<ChargeCard> = {}): ChargeCard {
  return {
    id,
    name: `Card ${id}`,
    status: 'ACTIVE',
    effectiveFrom: day('2026-01-01'),
    effectiveTo: null,
    assignmentLevel: 'ORGANISATION_DEFAULT',
    assignmentTargetId: null,
    assignmentTargetKey: null,
    updatedAt: day('2026-01-01'),
    ...over,
  } as unknown as ChargeCard;
}

const su = { id: 'su1', locationId: 'loc1', careLevel: null, defaultChargeCard: null };
const funding = { id: 'f1', funderId: 'fun1', packageName: null, defaultChargeCard: null, funderDefaultChargeCard: null };

describe('resolveChargeCardForPayer (one card-choice order for billing and care-start readiness)', () => {
  it('explicit cards in order: funding line, person, funder', () => {
    const line = card('line');
    const person = card('person');
    const funder = card('funder');
    const all = { serviceUser: { ...su, defaultChargeCard: person }, funding: { ...funding, defaultChargeCard: line, funderDefaultChargeCard: funder }, cards: [] };
    expect(resolveChargeCardForPayer(all)).toEqual(expect.objectContaining({ source: 'EXPLICIT_FUNDING', payerSpecific: true }));
    expect(resolveChargeCardForPayer({ ...all, funding: { ...all.funding, defaultChargeCard: null } }).source).toBe('EXPLICIT_SERVICE_USER');
    expect(
      resolveChargeCardForPayer({ ...all, serviceUser: su, funding: { ...all.funding, defaultChargeCard: null } }).source,
    ).toBe('EXPLICIT_FUNDER');
  });

  it('then the best match by level: a funder-attached card beats the organisation default and is payer-specific', () => {
    const org = card('org');
    const att = card('att', { assignmentLevel: 'FUNDER', assignmentTargetId: 'fun1' });
    const r = resolveChargeCardForPayer({ serviceUser: su, funding, cards: [org, att] });
    expect(r).toEqual(expect.objectContaining({ source: 'MATCHED', matchedLevel: 'FUNDER', payerSpecific: true }));
    expect(r.chargeCard?.id).toBe('att');
    expect(describeChargeCardSource(r)).toBe('attached to this funder');
  });

  it('a general card (organisation default, branch, service type) is found but not payer-specific', () => {
    const r = resolveChargeCardForPayer({ serviceUser: su, funding, cards: [card('org')] });
    expect(r).toEqual(expect.objectContaining({ source: 'MATCHED', matchedLevel: 'ORGANISATION_DEFAULT', payerSpecific: false }));
    expect(describeChargeCardSource(r)).toBe('organisation default');
    const branch = resolveChargeCardForPayer({ serviceUser: su, funding, cards: [card('b', { assignmentLevel: 'BRANCH_REGION', assignmentTargetId: 'loc1' })] });
    expect(branch.payerSpecific).toBe(false);
    const complex = resolveChargeCardForPayer({
      serviceUser: { ...su, careLevel: 'COMPLEX' },
      funding: null,
      cards: [card('st', { assignmentLevel: 'SERVICE_TYPE', assignmentTargetKey: 'Complex care' })],
    });
    expect(complex.matchedLevel).toBe('SERVICE_TYPE');
  });

  it('an explicit card the caller cannot use falls through to the next one; nothing at all is NONE', () => {
    const expired = card('old', { effectiveTo: day('2026-02-01') });
    const r = resolveChargeCardForPayer({
      serviceUser: { ...su, defaultChargeCard: card('person') },
      funding: { ...funding, defaultChargeCard: expired },
      cards: [],
      explicitCardUsable: (c) => c.effectiveTo == null,
    });
    expect(r.source).toBe('EXPLICIT_SERVICE_USER');
    expect(resolveChargeCardForPayer({ serviceUser: su, funding: null, cards: [] })).toEqual({ source: 'NONE', chargeCard: null, matchedLevel: null, payerSpecific: false });
  });
});
