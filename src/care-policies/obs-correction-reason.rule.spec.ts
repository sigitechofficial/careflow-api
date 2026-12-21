import { carePolicyRule, OBS_CORRECTION_REASON_KEY } from './care-policy.catalog';

describe('OBS_CORRECTION_REASON (OB-C1)', () => {
  const rule = carePolicyRule(OBS_CORRECTION_REASON_KEY)!;

  it('is a Care records setting for the organisation, Required by default', () => {
    expect(rule).toBeDefined();
    expect(rule.group).toBe('CARE_RECORDS');
    expect(rule.levels).toEqual(['ORGANISATION']);
    expect(rule.default).toBe('REQUIRED');
  });

  it('accepts only Required or Optional', () => {
    expect(rule.parse('OPTIONAL')).toBe('OPTIONAL');
    expect(rule.parse('REQUIRED')).toBe('REQUIRED');
    expect(() => rule.parse('SOMETIMES')).toThrow();
  });
});
