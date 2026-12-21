import { ScheduledJobStatus } from '@prisma/client';
import { AllocationChecksService } from './allocation-checks.service';
import { evaluateAllocationRuleHits, type AssignWhileClockedIn } from './allocation-rule-hits.util';
import {
  DEFAULT_CARER_OCCUPANCY_POLICY,
  loadCarerOccupiedWindows,
  occupiedWindowFor,
  type OccupancyAllocationRow,
} from './carer-occupied-windows.util';
import { AllocationWarningType } from './enums/allocation-warning-type.enum';
import { findRotaConflictsByEmployee } from '../service-user-visit-plans/visit-carer-rota-conflict.util';
import { DEFAULT_DOM_CARE_ALLOCATION_RULES } from '../organisation-general-settings/dom-care-allocation-rules.util';

/**
 * 14–17 December 2026: a carer clocked in to a 07:00 visit on 14 December and never clocked out.
 * From then on they counted as busy for every visit that had started, and the daily rota job took
 * them off one visit after another. A missing clock-out must never do that.
 */
const NOW = new Date('2026-12-17T10:30:00Z');
const at = (iso: string) => new Date(`2026-12-${iso}:00Z`);

function row(over: Partial<OccupancyAllocationRow> = {}): OccupancyAllocationRow {
  return {
    employeeId: 'abiha',
    scheduledJobId: 'open-visit',
    scheduledStartDateTime: null,
    scheduledEndDateTime: null,
    durationMinutes: null,
    actualStartDateTime: at('14T07:41'),
    actualEndDateTime: null,
    scheduledVisit: null,
    scheduledJob: {
      jobName: 'Morning — Samuel',
      serviceUserId: 'samuel',
      status: ScheduledJobStatus.IN_PROGRESS,
      scheduledStartDateTime: at('14T07:00'),
      scheduledEndDateTime: at('14T08:00'),
      estimatedDurationMinutes: null,
    },
    ...over,
  };
}

const db = (rows: OccupancyAllocationRow[]) =>
  ({
    jobAllocation: { findMany: jest.fn().mockResolvedValue(rows) },
    employeeHoliday: { findMany: jest.fn().mockResolvedValue([]) },
    employeeNonCoreActivity: { findMany: jest.fn().mockResolvedValue([]) },
    employeeAbsenceRecord: { findMany: jest.fn().mockResolvedValue([]) },
    employeeSkill: { findMany: jest.fn().mockResolvedValue([]) },
  }) as never;

beforeEach(() => jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] }));
afterEach(() => jest.useRealTimers());

describe('busy time of a visit with no clock-out', () => {
  it('is its planned time only; the open time is given separately', () => {
    expect(occupiedWindowFor(row(), DEFAULT_CARER_OCCUPANCY_POLICY, NOW)).toMatchObject({
      start: at('14T07:00'),
      end: at('14T08:00'),
      basis: 'IN_PROGRESS',
      openClockIn: { since: at('14T07:41'), until: NOW },
    });
  });

  it('is the same when only the visit, not the carer’s row, has the clock-in', () => {
    const window = occupiedWindowFor(
      row({
        actualStartDateTime: null,
        scheduledVisit: { actualStartDateTime: at('14T07:41'), actualEndDateTime: null },
      }),
      DEFAULT_CARER_OCCUPANCY_POLICY,
      NOW,
    );
    expect(window?.end).toEqual(at('14T08:00'));
  });

  it.each([
    ['a visit later that day', '14T12:00', '14T12:30'],
    ['a started visit today', '17T09:00', '17T10:00'],
    ['a visit in progress now', '17T10:15', '17T11:00'],
    ['a visit tomorrow', '18T07:00', '18T08:00'],
  ])('does not clash with %s', async (_name, from, to) => {
    const params = { employeeIds: ['abiha'], from: at(from), to: at(to) };
    expect(await loadCarerOccupiedWindows(db([row()]), params)).toEqual([]);
    expect((await findRotaConflictsByEmployee(db([row()]), ['abiha'], at(from), at(to))).size).toBe(0);
  });

  it('still clashes with a visit planned at the same time', async () => {
    const clashes = await findRotaConflictsByEmployee(db([row()]), ['abiha'], at('14T07:30'), at('14T08:30'));
    expect(clashes.get('abiha')).toEqual(['Morning — Samuel']);
  });
});

describe('allocation rules', () => {
  const hits = async (jobStart: string, jobEnd: string, assignWhileClockedIn?: AssignWhileClockedIn) =>
    (
      await evaluateAllocationRuleHits(db([row()]), {
        employeeIds: ['abiha'],
        jobStart: at(jobStart),
        jobEnd: at(jobEnd),
        rules: DEFAULT_DOM_CARE_ALLOCATION_RULES.map((r) =>
          r.key === 'time_between_jobs' ? { ...r, behavior: 'DONT_ALLOW' as const, minutes: 30 } : r,
        ),
        timeZone: 'Europe/London',
        assignWhileClockedIn,
      })
    ).get('abiha') ?? [];

  it('automatic checks find nothing, not even a short gap after the open visit', async () => {
    expect(await hits('17T09:00', '17T10:00')).toEqual([]);
    expect(await hits('17T10:35', '17T11:00')).toEqual([]);
  });

  it('by hand: warns by default and names the visit to clock out of', async () => {
    const [hit, ...rest] = await hits('17T09:00', '17T10:00', 'WARN');
    expect(rest).toEqual([]);
    expect(hit).toMatchObject({
      key: 'carer_still_clocked_in',
      block: false,
      message:
        'This carer is still clocked in to Morning — Samuel (since 14 Dec, 07:41). You can assign them, but record the clock-out on that visit.',
      conflict: { scheduledJobId: 'open-visit', stillClockedIn: true },
    });
  });

  it('by hand: blocks or stays quiet when the office chose that', async () => {
    expect(await hits('17T09:00', '17T10:00', 'BLOCK')).toEqual([
      expect.objectContaining({
        key: 'carer_still_clocked_in',
        block: true,
        message: expect.stringContaining('Clock them out of that visit first') as unknown,
      }),
    ]);
    expect(await hits('17T09:00', '17T10:00', 'ALLOW')).toEqual([]);
  });

  it('by hand: a visit that has not started yet is not affected', async () => {
    expect(await hits('17T12:00', '17T12:30', 'BLOCK')).toEqual([]);
  });

  it('a real clash in planned time is still refused, whatever the setting', async () => {
    expect(await hits('14T07:30', '14T08:30', 'ALLOW')).toEqual([
      expect.objectContaining({ key: 'allow_overlap', block: true }),
    ]);
  });
});

describe('AllocationChecksService: assigning by hand follows the setting', () => {
  async function run(setting: AssignWhileClockedIn) {
    const assignWhileClockedIn = jest.fn().mockResolvedValue(setting);
    const prisma = {
      ...(db([row()]) as object),
      scheduledVisit: { findFirst: jest.fn().mockResolvedValue(null) },
      organisationGeneralSettings: { findUnique: jest.fn().mockResolvedValue({ timezone: 'Europe/London' }) },
    };
    const service = new AllocationChecksService(
      prisma as never,
      {} as never,
      {} as never,
      { assignWhileClockedIn } as never,
    );
    const out: Parameters<Parameters<typeof service.checkAllocationRules>[1]>[0][] = [];
    await service.checkAllocationRules(
      {
        scheduledJobId: 'job',
        employeeId: 'abiha',
        serviceUserId: 'henry',
        jobStart: at('17T09:00'),
        jobEnd: at('17T10:00'),
      },
      (w) => out.push(w),
      DEFAULT_DOM_CARE_ALLOCATION_RULES,
    );
    expect(assignWhileClockedIn).toHaveBeenCalledWith({ serviceUserId: 'henry' });
    return { out, service };
  }

  it('WARN can go ahead', async () => {
    const { out, service } = await run('WARN');
    expect(out).toEqual([
      expect.objectContaining({ type: AllocationWarningType.CARER_STILL_CLOCKED_IN, severity: 'warning' }),
    ]);
    expect(service.hasBlockingWarnings(out)).toBe(false);
  });

  it('BLOCK cannot be forced', async () => {
    const { out, service } = await run('BLOCK');
    expect(service.hasNonOverridableBlockingWarnings(out)).toBe(true);
  });

  it('ALLOW says nothing', async () => {
    expect((await run('ALLOW')).out).toEqual([]);
  });
});
