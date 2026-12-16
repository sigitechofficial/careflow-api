import { carePlanReadAgainFrom, carePlanReadDue } from './care-plan-read-rule';

const on = { required: true, everyMonths: 1 };
const off = { required: false, everyMonths: 1 };

describe('care plan read cycle (SET-2)', () => {
  it('asks once per version when the setting is off, as before', () => {
    expect(carePlanReadDue(null, off)).toBe(true);
    expect(carePlanReadDue(new Date('2020-01-01'), off)).toBe(false);
  });
  it('asks again once the months have passed when on', () => {
    const read = new Date('2026-11-16T09:00:00Z');
    expect(carePlanReadDue(read, on, new Date('2026-12-16T08:59:00Z'))).toBe(false);
    expect(carePlanReadDue(read, on, new Date('2026-12-16T09:00:00Z'))).toBe(true);
  });
  it('ends on the last day of a shorter month', () => {
    expect(carePlanReadAgainFrom(new Date('2027-01-31T09:00:00Z'), on)?.toISOString()).toBe('2027-02-28T09:00:00.000Z');
  });
});
