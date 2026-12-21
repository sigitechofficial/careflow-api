import { EmployeeMinimumAgeService } from './employee-minimum-age.service';
import { carePolicyRule } from '../care-policies/care-policy.catalog';

describe('W-2: minimum employee age', () => {
  beforeEach(() =>
    jest.useFakeTimers({ now: new Date('2026-12-16T10:00:00Z') }),
  );
  afterEach(() => jest.useRealTimers());
  const service = (age: number) =>
    new EmployeeMinimumAgeService({ value: jest.fn(async () => age) } as any);
  const dob = (s: string) => new Date(`${s}T00:00:00.000Z`);

  it('refuses someone under the age set by the office, from their birthday on allows them', async () => {
    await expect(
      service(16).assertOldEnough(dob('2010-12-17')),
    ).rejects.toMatchObject({
      response: {
        code: 'EMPLOYEE_UNDER_MINIMUM_AGE',
        field: 'dateOfBirth',
        minimumAge: 16,
      },
    });
    await expect(
      service(16).assertOldEnough(dob('2010-12-16')),
    ).resolves.toBeUndefined();
    await expect(
      service(18).assertOldEnough(dob('2010-12-16')),
    ).rejects.toThrow(/at least 18/);
  });

  it('an existing record under the limit can be saved again with the same date of birth, not a younger one', async () => {
    await expect(
      service(18).assertOldEnough(dob('2009-05-01'), dob('2009-05-01')),
    ).resolves.toBeUndefined();
    await expect(
      service(18).assertOldEnough(dob('2009-06-01'), dob('2009-05-01')),
    ).rejects.toThrow(/at least 18/);
  });

  it('no date of birth is fine; one in the future is not', async () => {
    await expect(
      service(16).assertOldEnough(undefined),
    ).resolves.toBeUndefined();
    await expect(
      service(16).assertOldEnough(dob('2027-01-01')),
    ).rejects.toThrow(/future/);
  });

  it('the setting takes 16 to 30 and starts at 16', () => {
    const rule = carePolicyRule('EMPLOYEE_MIN_AGE')!;
    expect(rule.default).toBe(16);
    expect(rule.parse(18)).toBe(18);
    expect(() => rule.parse(15)).toThrow();
    expect(() => rule.parse('18')).toThrow();
  });
});
