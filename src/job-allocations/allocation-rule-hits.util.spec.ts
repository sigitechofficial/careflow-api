import { evaluateAllocationRuleHits } from './allocation-rule-hits.util';
import {
  DEFAULT_DOM_CARE_ALLOCATION_RULES,
  type DomAllocationRuleBehavior,
  type DomCareAllocationRule,
} from '../organisation-general-settings/dom-care-allocation-rules.util';

const at = (hm: string) => new Date(`2026-11-02T${hm}:00.000Z`);

function rulesWith(overrides: Record<string, { behavior?: DomAllocationRuleBehavior; minutes?: number }>) {
  return DEFAULT_DOM_CARE_ALLOCATION_RULES.map(
    (r): DomCareAllocationRule => ({ ...r, ...(overrides[r.key] ?? {}) }),
  );
}

function db(opts: {
  allocations?: Array<{
    employeeId: string;
    start: string;
    end: string;
    status?: string;
    actualStart?: string;
    actualEnd?: string;
  }>;
  absences?: Array<{ employeeId: string; absenceType: string }>;
  skills?: Array<{ employeeId: string; name: string }>;
}) {
  return {
    employeeHoliday: { findMany: jest.fn().mockResolvedValue([]) },
    employeeNonCoreActivity: { findMany: jest.fn().mockResolvedValue([]) },
    employeeAbsenceRecord: { findMany: jest.fn().mockResolvedValue(opts.absences ?? []) },
    jobAllocation: {
      findMany: jest.fn().mockResolvedValue(
        (opts.allocations ?? []).map((a) => ({
          employeeId: a.employeeId,
          scheduledJobId: `job-${a.start}`,
          scheduledStartDateTime: null,
          scheduledEndDateTime: null,
          durationMinutes: null,
          actualStartDateTime: a.actualStart ? at(a.actualStart) : null,
          actualEndDateTime: a.actualEnd ? at(a.actualEnd) : null,
          scheduledVisit: null,
          scheduledJob: {
            jobName: `Visit ${a.start}`,
            serviceUserId: 'su-1',
            status: a.status ?? 'ALLOCATED',
            scheduledStartDateTime: at(a.start),
            scheduledEndDateTime: at(a.end),
            estimatedDurationMinutes: null,
          },
        })),
      ),
    },
    employeeSkill: {
      findMany: jest.fn().mockResolvedValue(
        (opts.skills ?? []).map((s) => ({
          employeeId: s.employeeId,
          skillTypeId: null,
          expiryDate: null,
          skillType: { name: s.name },
        })),
      ),
    },
  } as never;
}

const base = { employeeIds: ['e1'], jobStart: at('09:00'), jobEnd: at('10:00') };

describe('evaluateAllocationRuleHits', () => {
  it('hard-blocks an overlap longer than the allowed overlap minutes', async () => {
    const hits = await evaluateAllocationRuleHits(db({ allocations: [{ employeeId: 'e1', start: '09:30', end: '10:30' }] }), {
      ...base,
      rules: rulesWith({ allow_overlap: { behavior: 'REQUEST_CONFIRMATION', minutes: 0 } }),
    });
    expect(hits.get('e1')).toEqual([expect.objectContaining({ key: 'allow_overlap', block: true })]);
    // RT3: the refusal names the visit in the way and carries its job id.
    expect(hits.get('e1')?.[0]).toMatchObject({
      message: expect.stringContaining('Visit 09:30') as unknown,
      conflict: { scheduledJobId: 'job-09:30', jobName: 'Visit 09:30', stillClockedIn: false },
    });
  });

  it('applies the overlap rule behaviour within the allowed minutes', async () => {
    const hits = await evaluateAllocationRuleHits(db({ allocations: [{ employeeId: 'e1', start: '09:50', end: '10:30' }] }), {
      ...base,
      rules: rulesWith({ allow_overlap: { behavior: 'REQUEST_CONFIRMATION', minutes: 15 } }),
    });
    expect(hits.get('e1')).toEqual([expect.objectContaining({ key: 'allow_overlap', block: false })]);
  });

  it('flags a gap shorter than time between jobs, blocking only when Don’t allow', async () => {
    const data = { allocations: [{ employeeId: 'e1', start: '10:05', end: '11:00' }] };
    const warn = await evaluateAllocationRuleHits(db(data), {
      ...base,
      rules: rulesWith({ time_between_jobs: { behavior: 'REQUEST_CONFIRMATION', minutes: 15 } }),
    });
    expect(warn.get('e1')).toEqual([expect.objectContaining({ key: 'time_between_jobs', block: false })]);
    const block = await evaluateAllocationRuleHits(db(data), {
      ...base,
      rules: rulesWith({ time_between_jobs: { behavior: 'DONT_ALLOW', minutes: 15 } }),
    });
    expect(block.get('e1')).toEqual([expect.objectContaining({ key: 'time_between_jobs', block: true })]);
    const allow = await evaluateAllocationRuleHits(db(data), {
      ...base,
      rules: rulesWith({ time_between_jobs: { behavior: 'ALWAYS_ALLOW', minutes: 15 } }),
    });
    expect(allow.get('e1')).toBeUndefined();
  });

  it('skips leave when the rule is Always allow', async () => {
    const data = { absences: [{ employeeId: 'e1', absenceType: 'Sickness' }] };
    const blocked = await evaluateAllocationRuleHits(db(data), { ...base, rules: rulesWith({}) });
    expect(blocked.get('e1')).toEqual([
      { key: 'carer_on_leave', message: 'Employee is off sick for this visit date', block: true },
    ]);
    const allowed = await evaluateAllocationRuleHits(db(data), {
      ...base,
      rules: rulesWith({ carer_on_leave: { behavior: 'ALWAYS_ALLOW' } }),
    });
    expect(allowed.get('e1')).toBeUndefined();
  });

  it('flags a medication visit when the carer has no medication skill', async () => {
    const rules = rulesWith({ medication_not_trained: { behavior: 'DONT_ALLOW' } });
    const untrained = await evaluateAllocationRuleHits(db({}), { ...base, rules, medicationRequired: true });
    expect(untrained.get('e1')).toEqual([expect.objectContaining({ key: 'medication_not_trained', block: true })]);
    const trained = await evaluateAllocationRuleHits(db({ skills: [{ employeeId: 'e1', name: 'Medication Level 2' }] }), {
      ...base,
      rules,
      medicationRequired: true,
    });
    expect(trained.get('e1')).toBeUndefined();
  });

  describe('finished and cancelled visits (W3, D8)', () => {
    const strictOverlap = rulesWith({ allow_overlap: { behavior: 'REQUEST_CONFIRMATION', minutes: 0 } });

    it('a completed visit blocks only the time the carer was actually there', async () => {
      // Planned 08:30–09:30 but finished at 08:55: a 09:00 visit is free.
      const hits = await evaluateAllocationRuleHits(
        db({
          allocations: [
            { employeeId: 'e1', start: '08:30', end: '09:30', status: 'COMPLETED', actualStart: '08:30', actualEnd: '08:55' },
          ],
        }),
        { ...base, rules: strictOverlap },
      );
      expect(hits.get('e1')?.find((h) => h.key === 'allow_overlap')).toBeUndefined();
    });

    it('a completed visit that overran still blocks its real end time', async () => {
      // Planned 08:00–08:30 but the carer stayed until 09:20.
      const hits = await evaluateAllocationRuleHits(
        db({
          allocations: [
            { employeeId: 'e1', start: '08:00', end: '08:30', status: 'COMPLETED', actualStart: '08:00', actualEnd: '09:20' },
          ],
        }),
        { ...base, rules: strictOverlap },
      );
      expect(hits.get('e1')).toEqual(
        expect.arrayContaining([expect.objectContaining({ key: 'allow_overlap', block: true })]),
      );
    });

    it('a completed visit with no clock times falls back to its planned slot', async () => {
      const hits = await evaluateAllocationRuleHits(
        db({ allocations: [{ employeeId: 'e1', start: '09:00', end: '10:00', status: 'COMPLETED' }] }),
        { ...base, rules: strictOverlap },
      );
      expect(hits.get('e1')?.some((h) => h.key === 'allow_overlap' && h.block)).toBe(true);
    });

    it('cancelled, called-off and missed visits do not block by default', async () => {
      for (const status of ['CANCELLED', 'CALLED_OFF', 'MISSED']) {
        const hits = await evaluateAllocationRuleHits(
          db({ allocations: [{ employeeId: 'e1', start: '09:00', end: '10:00', status }] }),
          { ...base, rules: strictOverlap },
        );
        expect(hits.get('e1')?.find((h) => h.key === 'allow_overlap')).toBeUndefined();
      }
    });

    it('the office can choose the planned slot, or to block cancelled visits (D19 settings)', async () => {
      const finishedEarly = db({
        allocations: [
          { employeeId: 'e1', start: '08:30', end: '09:30', status: 'COMPLETED', actualStart: '08:30', actualEnd: '08:55' },
        ],
      });
      const planned = await evaluateAllocationRuleHits(finishedEarly, {
        ...base,
        rules: strictOverlap,
        occupancyPolicy: { finishedVisitBlocks: 'PLANNED_SLOT', cancelledOrMissedBlocks: false },
      });
      expect(planned.get('e1')?.some((h) => h.key === 'allow_overlap' && h.block)).toBe(true);

      const cancelled = await evaluateAllocationRuleHits(
        db({ allocations: [{ employeeId: 'e1', start: '09:00', end: '10:00', status: 'CANCELLED' }] }),
        {
          ...base,
          rules: strictOverlap,
          occupancyPolicy: { finishedVisitBlocks: 'ACTUAL_TIMES', cancelledOrMissedBlocks: true },
        },
      );
      expect(cancelled.get('e1')?.some((h) => h.key === 'allow_overlap' && h.block)).toBe(true);
    });
  });
});
