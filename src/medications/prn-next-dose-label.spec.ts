import { prnNextDoseLabel } from './medication-prn-limits.util';

/** MD9 wording: the server's next-dose time reads like the carer app's. */
describe('prnNextDoseLabel', () => {
  const now = new Date('2026-12-10T13:00:00Z');
  it('today: the time only', () => {
    expect(prnNextDoseLabel(new Date('2026-12-10T16:35:00Z'), now, 'Europe/London')).toBe('16:35');
  });
  it('tomorrow: "tomorrow, 12:35"', () => {
    expect(prnNextDoseLabel(new Date('2026-12-11T12:35:00Z'), now, 'Europe/London')).toBe('tomorrow, 12:35');
  });
  it('later: "13 Dec, 12:35"', () => {
    expect(prnNextDoseLabel(new Date('2026-12-13T12:35:00Z'), now, 'Europe/London')).toBe('13 Dec, 12:35');
  });
});
