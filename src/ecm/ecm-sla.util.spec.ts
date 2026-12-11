import { resolveSlaTargets, slaTargetsForCriticality } from './ecm-sla.util';
import { CarePolicyService } from '../care-policies/care-policy.service';

describe('alert response targets are settings (A10 / D19)', () => {
  it('without settings the catalogue defaults apply (today’s values)', async () => {
    expect(await resolveSlaTargets(null, 'PRIORITY')).toEqual({
      responseTargetMinutes: 5,
      escalationMinutes: 10,
    });
    expect(slaTargetsForCriticality('nonsense')).toEqual(
      slaTargetsForCriticality('STANDARD'),
    );
  });

  it('reads the branch of the visit, never escalates before the response target', async () => {
    const svc = Object.create(
      CarePolicyService.prototype,
    ) as CarePolicyService & Record<string, unknown>;
    svc.prisma = {
      scheduledJob: {
        findFirst: jest.fn().mockResolvedValue({ serviceUserId: 'su-1' }),
      },
    };
    const value = jest.fn((key: string) =>
      Promise.resolve(key.startsWith('ALERT_RESPONSE') ? 30 : 15),
    );
    svc.value = value;
    const t = await resolveSlaTargets(svc, 'STANDARD', {
      scheduledJobId: 'job-1',
    });
    expect(t).toEqual({ responseTargetMinutes: 30, escalationMinutes: 30 });
    expect(value).toHaveBeenCalledWith('ALERT_RESPONSE_MINUTES_STANDARD', {
      serviceUserId: 'su-1',
      locationId: null,
    });
  });

  it('a settings failure falls back to the defaults instead of failing the alert', async () => {
    const broken = {
      alertSlaTargets: jest.fn().mockRejectedValue(new Error('db down')),
    };
    expect(await resolveSlaTargets(broken, 'TIME_CRITICAL')).toEqual({
      responseTargetMinutes: 0,
      escalationMinutes: 0,
    });
  });
});

describe('ecm-sla.util', () => {
  it('returns standard SLA', () => {
    expect(slaTargetsForCriticality('STANDARD')).toEqual({
      responseTargetMinutes: 10,
      escalationMinutes: 20,
    });
  });

  it('returns priority SLA', () => {
    expect(slaTargetsForCriticality('PRIORITY').responseTargetMinutes).toBe(5);
  });

  it('returns immediate for time-critical', () => {
    expect(slaTargetsForCriticality('TIME_CRITICAL')).toEqual({
      responseTargetMinutes: 0,
      escalationMinutes: 0,
    });
  });
});
