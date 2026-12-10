import { detectInterVisitTravel } from './pay-inter-visit-travel.util';
import { resolveDefaultApprovedWindows, shortVisitToleranceMinutes } from './visit-reconciliation.util';
import {
  minimumWageFindingText,
  minimumWageRateOn,
  payRulesBelowMinimumWage,
  type MinimumWageRateRow,
} from './minimum-wage-rates.util';

const at = (hm: string) => new Date(`2026-12-08T${hm}:00.000Z`);
const day = (d: string) => new Date(`${d}T00:00:00.000Z`);

describe('run 22 — PAY3: no travel between two visits at the same home', () => {
  const visit = (id: string, start: string, end: string, serviceUserId: string, extra = {}) => ({
    reconciliationId: id,
    employeeId: 'e1',
    visitRef: id,
    payStart: at(start),
    payEnd: at(end),
    serviceUserId,
    ...extra,
  });

  it('same client, 45-minute gap: waiting (working time, flagged), not travel', () => {
    const [j] = detectInterVisitTravel([visit('a', '08:00', '08:30', 'su1'), visit('b', '09:15', '09:45', 'su1')]);
    expect(j.payableTravelMinutes).toBe(0);
    expect(j.payableWaitingMinutes).toBe(45);
    expect(j.nmwMinutes).toBe(45);
    expect(j.requiresManagerReview).toBe(true);
  });

  it('same client, gap at or over the break limit: the carer’s own time', () => {
    const [j] = detectInterVisitTravel([visit('a', '08:00', '08:30', 'su1'), visit('b', '09:30', '10:00', 'su1')]);
    expect(j.classification).toBe('UNPAID_PERSONAL');
    expect(j.nmwMinutes).toBe(0);
    expect(j.payableTravelMinutes).toBe(0);
  });

  it('two clients at the same address: no travel either', () => {
    const point = { latitude: 51.5, longitude: -0.1 };
    const [j] = detectInterVisitTravel([
      visit('a', '08:00', '08:30', 'su1', point),
      visit('b', '08:40', '09:10', 'su2', point),
    ]);
    expect(j.payableTravelMinutes).toBe(0);
    expect(j.classification).toBe('PAID_WAITING');
  });

  it('different homes still travel', () => {
    const [j] = detectInterVisitTravel([visit('a', '08:00', '08:30', 'su1'), visit('b', '09:00', '09:30', 'su2')]);
    expect(j.payableTravelMinutes).toBe(30);
  });

  it('travel entered by hand on the visit is kept', () => {
    const [j] = detectInterVisitTravel([
      visit('a', '08:00', '08:30', 'su1'),
      visit('b', '09:00', '09:30', 'su1', { manualTravelMinutes: 10 }),
    ]);
    expect(j.classification).toBe('PAID_TRAVEL');
  });
});

describe('run 22 — PAY2: separate pay and charge tolerance for a short visit', () => {
  it('the tolerance is the smaller of the minutes and the % of the visit; off is 0', () => {
    expect(shortVisitToleranceMinutes(30, 10, 25)).toBe(7);
    expect(shortVisitToleranceMinutes(120, 10, 25)).toBe(10);
    expect(shortVisitToleranceMinutes(30, 10, null)).toBe(10);
    expect(shortVisitToleranceMinutes(30, null, 25)).toBe(0);
  });

  const base = {
    plannedStartDateTime: at('08:00'),
    plannedEndDateTime: at('08:30'),
    actualStartDateTime: at('08:00'),
    exceptions: [],
  };

  it('16 minutes short of 30: paid and charged the time on site (was planned on both)', () => {
    const w = resolveDefaultApprovedWindows({ ...base, actualEndDateTime: at('08:14'), durationToleranceMinutes: { pay: 7, charge: 3 } });
    expect(w.approvedPayEnd).toEqual(at('08:14'));
    expect(w.approvedBillEnd).toEqual(at('08:14'));
  });

  it('5 minutes short: paid in full (pay tolerance 7), charged actual (charge tolerance 3)', () => {
    const w = resolveDefaultApprovedWindows({ ...base, actualEndDateTime: at('08:25'), durationToleranceMinutes: { pay: 7, charge: 3 } });
    expect(w.approvedPayEnd).toEqual(at('08:30'));
    expect(w.approvedBillEnd).toEqual(at('08:25'));
  });

  it('a single number still applies to both sides', () => {
    const w = resolveDefaultApprovedWindows({ ...base, actualEndDateTime: at('08:25'), durationToleranceMinutes: 10 });
    expect(w.approvedPayEnd).toEqual(at('08:30'));
    expect(w.approvedBillEnd).toEqual(at('08:30'));
  });
});

describe('run 22 — PAY1: minimum wage rates and pay card rates', () => {
  const rates: MinimumWageRateRow[] = [
    { category: 'AGE_21_AND_OVER', effectiveFrom: day('2025-04-01'), hourlyRate: 12.21 },
    { category: 'AGE_21_AND_OVER', effectiveFrom: day('2026-04-01'), hourlyRate: 12.71 },
    { category: 'AGE_18_TO_20', effectiveFrom: day('2026-04-01'), hourlyRate: 10.85 },
    { category: 'AGE_21_AND_OVER', effectiveFrom: day('2027-04-01'), hourlyRate: 13.2 },
  ];

  it('picks the rate in force on the date', () => {
    expect(minimumWageRateOn(rates, 'AGE_21_AND_OVER', day('2026-03-31'))).toBe(12.21);
    expect(minimumWageRateOn(rates, 'AGE_21_AND_OVER', day('2026-12-10'))).toBe(12.71);
    expect(minimumWageRateOn(rates, 'AGE_21_AND_OVER', day('2027-04-01'))).toBe(13.2);
  });

  it('falls back to the rates in code when the band has no row', () => {
    expect(minimumWageRateOn([], 'AGE_21_AND_OVER', day('2026-12-10'))).toBe(12.71);
  });

  it('flags £12.60/h on a shared card (21-and-over rate)', () => {
    const findings = payRulesBelowMinimumWage(
      [{ label: 'Standard hourly', rateType: 'HOURLY', amount: '12.6000', appliesToVisit: true }],
      rates.slice(0, 3),
      'AGE_21_AND_OVER',
      day('2026-12-10'),
    );
    expect(findings).toHaveLength(1);
    expect(minimumWageFindingText(findings[0])).toContain('£12.60/h is below the minimum wage');
    expect(findings[0].requiredHourly).toBe(12.71);
  });

  it('warns ahead of a published later rate', () => {
    const [f] = payRulesBelowMinimumWage([{ label: 'Std', amount: 13, rateType: 'HOURLY' }], rates, 'AGE_21_AND_OVER', day('2026-12-10'));
    expect(f.requiredHourly).toBe(13.2);
    expect(f.from).toBe('2027-04-01');
  });

  it('checks a carer of 19 against their own band; ignores fixed and non-working rates', () => {
    const rules = [
      { label: 'Hourly', amount: 11, rateType: 'HOURLY' },
      { label: 'Per visit', amount: 9, rateType: 'FIXED' },
      { label: 'Sleep-in allowance', amount: 5, rateType: 'HOURLY', appliesToVisit: false },
    ];
    expect(payRulesBelowMinimumWage(rules, rates.slice(0, 3), 'AGE_18_TO_20', day('2026-12-10'))).toHaveLength(0);
  });
});
