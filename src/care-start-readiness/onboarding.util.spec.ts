import { deriveOnboarding, type OnboardingInput } from './onboarding.util';
import type { CareStartReadinessResult } from './care-start-readiness.util';

const NOW = new Date('2026-12-07T12:00:00Z');
type Gate = CareStartReadinessResult['gates'][number];
const g = (code: Gate['code'], met: boolean, mode: Gate['mode'] = 'BLOCK', extra: Partial<Gate> = {}): Gate => ({
  code, label: code, mode, met, detail: met ? `${code} ok` : `${code} missing`, fix: met ? null : { tab: code.toLowerCase(), label: 'Fix' }, override: null, ...extra,
});
function readiness(gates: Gate[], over: Partial<CareStartReadinessResult> = {}): CareStartReadinessResult {
  return {
    serviceUserId: 'su1', personName: 'Ann Lee', status: { code: 'PRE_ADMISSION', name: 'Pre-admission' }, terminal: false, rosterableStatus: false, at: '2026-12-07',
    gates, blocking: gates.filter((x) => x.mode === 'BLOCK' && !x.met && !x.override).map((x) => x.code), warnings: [], ready: false, establishedBeforePolicy: false, ...over,
  };
}
function input(over: Partial<OnboardingInput> = {}): OnboardingInput {
  return {
    serviceUserId: 'su1', name: 'Ann Lee', statusCode: 'PRE_ADMISSION', statusName: 'Pre-admission', createdAt: new Date('2026-12-01T09:00:00Z'),
    enquiry: { id: 'e1', referenceNumber: 'ENQ-1', stage: 'WON', convertedAt: new Date('2026-12-02T09:00:00Z'), ownerId: 'u9', ownerName: 'Sam Owner' },
    readiness: readiness([g('ASSESSMENT', true), g('FUNDING', false), g('CHARGE_CARD', false), g('CARE_PLAN', false, 'WARN'), g('AGREEMENT', true, 'WARN')]),
    assessmentDoneAt: new Date('2026-12-04T09:00:00Z'), sideEffects: [], now: NOW, ...over,
  };
}

describe('RP-16 onboarding stage derived from real records', () => {
  it('the stage is the first required step not done; its detail is the blocker; days since the last step done; the enquiry owner owns it', () => {
    const s = deriveOnboarding(input());
    expect(s.stage).toBe('FUNDING');
    expect(s.steps.map((x) => [x.code, x.state])).toEqual([
      ['ENQUIRY', 'DONE'], ['CONVERTED', 'DONE'], ['ASSESSMENT', 'DONE'], ['FUNDING', 'CURRENT'], ['CHARGE_CARD', 'TODO'], ['CARE_PLAN', 'WARNING'], ['ACTIVE', 'TODO'],
    ]);
    expect(s.blockers).toEqual(['Funding: FUNDING missing']);
    expect(s.daysInStage).toBe(3);
    expect(s.owner).toEqual({ id: 'u9', name: 'Sam Owner' });
    expect(s.complete).toBe(false);
  });

  it('an overridden gate does not hold the person; all checks met but not active → Active is the step', () => {
    const r = readiness([g('ASSESSMENT', true), g('FUNDING', false, 'BLOCK', { override: { id: 'o1', reason: 'Council confirmed', createdById: 'm', createdAt: '', expiresAt: null } }), g('CHARGE_CARD', true), g('CARE_PLAN', true, 'WARN'), g('AGREEMENT', true, 'WARN')]);
    const s = deriveOnboarding(input({ readiness: r }));
    expect(s.steps.find((x) => x.code === 'FUNDING')).toEqual(expect.objectContaining({ state: 'OVERRIDDEN', detail: 'Overridden: Council confirmed' }));
    expect(s.stage).toBe('ACTIVE');
    expect(s.blockers[0]).toMatch(/^Active: Pre-admission/);
  });

  it('active with every required check met is complete; a conversion step not made is listed as a blocker', () => {
    const r = readiness([g('ASSESSMENT', true), g('FUNDING', true), g('CHARGE_CARD', true), g('CARE_PLAN', true, 'WARN'), g('AGREEMENT', true, 'WARN')]);
    expect(deriveOnboarding(input({ readiness: r, statusCode: 'ACTIVE', statusName: 'Active' })).complete).toBe(true);
    const s = deriveOnboarding(input({ sideEffects: [{ id: 'se', label: 'Draft care package from the accepted quote', status: 'FAILED', lastError: 'boom' }] }));
    expect(s.blockers).toContain('Draft care package from the accepted quote: not made (boom)');
  });

  it('a person added directly (no enquiry) starts at Converted; days count from their record', () => {
    const s = deriveOnboarding(input({ enquiry: null, assessmentDoneAt: null, readiness: readiness([g('ASSESSMENT', false), g('FUNDING', false), g('CHARGE_CARD', false), g('CARE_PLAN', false, 'WARN'), g('AGREEMENT', true, 'WARN')]) }));
    expect(s.steps[0]).toEqual(expect.objectContaining({ state: 'DONE', detail: 'Added directly (no enquiry)' }));
    expect(s.stage).toBe('ASSESSMENT');
    expect(s.daysInStage).toBe(6);
    expect(s.owner).toEqual({ id: null, name: null });
  });

  it('an Active person whose care started before the readiness policy is not onboarding (gaps stay on their record)', () => {
    const r = readiness([g('ASSESSMENT', false), g('FUNDING', false), g('CHARGE_CARD', true), g('CARE_PLAN', true, 'WARN'), g('AGREEMENT', true, 'WARN')], { establishedBeforePolicy: true });
    const s = deriveOnboarding(input({ readiness: r, statusCode: 'ACTIVE', statusName: 'Active' }));
    expect(s.complete).toBe(true);
    expect(s.steps.find((x) => x.code === 'ASSESSMENT')?.state).toBe('CURRENT');
  });
});
