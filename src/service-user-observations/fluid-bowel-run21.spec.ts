import {
  fluidAmounts,
  normaliseFluidRecord,
  readingNumber,
} from './observation-fluid.util';
import { bowelPayloadProblem, gradeBowel } from './observation-bowel.util';
import { formatAlignedCareValue } from './observation-align.catalog';
import { CareChartSummaryService } from './care-chart-summary.service';
import { CareChartChecksJob } from './care-chart-checks.job';
import { ObservationEscalationService } from './observation-escalation.service';

describe('fluid contract (FL1)', () => {
  it('the carer app single amount becomes fluidInMl', () => {
    const r = normaliseFluidRecord(
      { value: '200 ml', outcome: 'recorded' },
      200,
    );
    expect(r.payload).toMatchObject({ fluidInMl: 200 });
    expect(r.numericValue).toBe(200);
  });
  it('reads older shapes and output', () => {
    expect(fluidAmounts({ intakeMl: 150 })).toEqual({ inMl: 150, outMl: null });
    expect(fluidAmounts({ outputMl: '300' })).toEqual({
      inMl: null,
      outMl: 300,
    });
    expect(fluidAmounts({ value: '250 ml', direction: 'OUT' })).toEqual({
      inMl: null,
      outMl: 250,
    });
    expect(fluidAmounts({ fluidInMl: 100, fluidOutMl: 50 })).toEqual({
      inMl: 100,
      outMl: 50,
    });
  });
  it('reads the number out of a value with a unit (FL4)', () => {
    expect(readingNumber('20099999 ml')).toBe(20099999);
    expect(readingNumber('1,200 ml')).toBe(1200);
    expect(readingNumber('none')).toBeNull();
  });
});

describe('bowel records (BW1, BW2)', () => {
  it('Type 7 with incontinence is abnormal', () => {
    const g = gradeBowel({ bristol: 'TYPE_7', continence: 'INCONTINENT' });
    expect(g).toMatchObject({ severity: 'WARNING', loose: true, blood: false });
    expect(g.reasons[0]).toContain('Type 7 (liquid)');
  });
  it('Type 4 is normal; blood is abnormal; "no movement" is normal', () => {
    expect(gradeBowel({ bristol: 'TYPE_4' }).severity).toBe('NORMAL');
    expect(gradeBowel({ bristol: 'TYPE_4', blood: 'FRESH' })).toMatchObject({
      severity: 'WARNING',
      blood: true,
    });
    expect(gradeBowel({ opened: 'NO' }).severity).toBe('NORMAL');
  });
  it('"no bowel movement" saves without a Bristol type; otherwise one is required', () => {
    expect(bowelPayloadProblem({ opened: 'NO' })).toBeNull();
    expect(bowelPayloadProblem({ continence: 'CONTINENT' })).toBe(
      'bristol is required',
    );
    expect(bowelPayloadProblem({ bristol: 'TYPE_3', blood: 'PURPLE' })).toBe(
      'blood is not a valid option',
    );
  });
  it('the summary says what was recorded', () => {
    expect(formatAlignedCareValue('BOWEL_MOVEMENT', { opened: 'NO' })).toBe(
      'No bowel movement',
    );
    expect(
      formatAlignedCareValue('BOWEL_MOVEMENT', {
        bristol: 'TYPE_6',
        amount: 'SMALL',
        blood: 'FRESH',
      }),
    ).toContain('Fresh (red) blood');
  });
});

function summaryWith(
  rows: Array<{ numericValue: number | null; payload: unknown }>,
  target: number | null,
) {
  const prisma = {
    organisationGeneralSettings: {
      findFirst: jest.fn().mockResolvedValue({ timezone: 'Europe/London' }),
    },
    serviceUserObservation: { findMany: jest.fn().mockResolvedValue(rows) },
  };
  const policies = { value: jest.fn().mockResolvedValue(target) };
  return new CareChartSummaryService(prisma as never, policies as never);
}

describe('daily fluid total (FL1, FL3)', () => {
  it('adds every drink of the day and compares with the target', async () => {
    const s = summaryWith(
      [
        { numericValue: 200, payload: { value: '200 ml', fluidInMl: 200 } },
        { numericValue: 150, payload: { value: '150 ml' } },
        { numericValue: null, payload: { fluidOutMl: 300 } },
        { numericValue: null, payload: { outcome: 'unable' } },
      ],
      1500,
    );
    const d = await s.dailyFluid('su', new Date('2026-12-10T12:00:00Z'));
    expect(d).toMatchObject({
      day: '2026-12-10',
      inMl: 350,
      outMl: 300,
      netMl: 50,
      entries: 3,
      targetMl: 1500,
      againstTargetMl: -1150,
    });
  });
});

describe('daily chart checks (FL3, BW1)', () => {
  const build = (opts: { inMl: number; alreadyRaised?: boolean }) => {
    const prisma = {
      carePolicySetting: {
        findMany: jest.fn().mockResolvedValue([{ scopeKey: 'su' }]),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      serviceUserObservation: { findMany: jest.fn().mockResolvedValue([]) },
      notification: {
        count: jest.fn().mockResolvedValue(opts.alreadyRaised ? 1 : 0),
      },
    };
    const charts = {
      timeZone: jest.fn().mockResolvedValue('Europe/London'),
      dailyFluid: jest
        .fn()
        .mockResolvedValue({
          day: '2026-12-10',
          inMl: opts.inMl,
          entries: 2,
          targetMl: 1500,
        }),
      bowel: jest.fn(),
    };
    const policies = {
      value: jest.fn((key: string) =>
        Promise.resolve(key === 'FLUID_BELOW_TARGET_CHECK_HOUR' ? 18 : null),
      ),
    };
    const careAlerts = {
      raise: jest.fn().mockResolvedValue({ officeAlerted: true }),
    };
    const job = new CareChartChecksJob(
      prisma as never,
      charts as never,
      policies as never,
      careAlerts as never,
    );
    return { job, careAlerts };
  };
  it('below target after the check hour raises one alert for the day', async () => {
    const { job, careAlerts } = build({ inMl: 600 });
    await job.run(new Date('2026-12-10T18:10:00Z'));
    expect(careAlerts.raise).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'FLUID_BELOW_TARGET',
        title: 'Fluids: 600 of 1500 ml today',
      }),
    );
  });
  it('not before the check hour, not when met, not twice', async () => {
    for (const [inMl, at, raised] of [
      [600, '2026-12-10T15:10:00Z', false],
      [1600, '2026-12-10T19:10:00Z', false],
      [600, '2026-12-10T19:10:00Z', true],
    ] as const) {
      const { job, careAlerts } = build({ inMl, alreadyRaised: raised });
      await job.run(new Date(at));
      expect(careAlerts.raise).not.toHaveBeenCalled();
    }
  });
});

describe('loose stools reach the office per "Bowel alerts" (BW1)', () => {
  const run = async (
    recent: Array<{
      id: string;
      payload: unknown;
      escalationAlertId: string | null;
    }>,
    threshold: number | null,
  ) => {
    const prisma = {
      serviceUserObservation: {
        findMany: jest.fn().mockResolvedValue(recent),
        findFirst: jest.fn().mockResolvedValue({ payload: {} }),
        update: jest.fn().mockResolvedValue({}),
      },
      employeePersonalDetail: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const careAlerts = {
      raise: jest
        .fn()
        .mockResolvedValue({
          officeAlerted: true,
          alertId: 'a1',
          carerAction: 'NONE',
          tier: 'BELL',
          channels: [],
        }),
    };
    const policies = { value: jest.fn().mockResolvedValue(threshold) };
    const svc = new ObservationEscalationService(
      prisma as never,
      careAlerts as never,
      {} as never,
      policies as never,
    );
    const result = await svc.gradeAndEscalate({
      observationId: 'o2',
      observationTypeId: 't',
      typeCode: 'BOWEL_MOVEMENT',
      typeName: 'Bowel movement',
      serviceUserId: 'su',
      numericValue: 7,
      payload: { bristol: 'TYPE_7', continence: 'INCONTINENT' },
      recorded: true,
    });
    return { result, careAlerts, prisma };
  };
  const loose = { bristol: 'TYPE_6' };

  it('the first loose stool is marked abnormal but does not alert (default 2 in 24 hours)', async () => {
    const { result, careAlerts, prisma } = await run(
      [{ id: 'o2', payload: {}, escalationAlertId: null }],
      2,
    );
    expect(result.severity).toBe('WARNING');
    expect(careAlerts.raise).not.toHaveBeenCalled();
    expect(prisma.serviceUserObservation.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ severity: 'WARNING' }) as unknown,
      }),
    );
  });
  it('the second within 24 hours alerts once', async () => {
    const { careAlerts } = await run(
      [
        { id: 'o1', payload: loose, escalationAlertId: null },
        { id: 'o2', payload: {}, escalationAlertId: null },
      ],
      2,
    );
    expect(careAlerts.raise).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'BOWEL_LOOSE_STOOLS',
        title: 'Bowels: 2 loose stools in 24 hours',
      }),
    );
  });
  it('no repeat alert in the same 24 hours, and none when switched off', async () => {
    const again = await run(
      [
        { id: 'o1', payload: loose, escalationAlertId: 'earlier' },
        { id: 'o2', payload: {}, escalationAlertId: null },
      ],
      2,
    );
    expect(again.careAlerts.raise).not.toHaveBeenCalled();
    const off = await run(
      [{ id: 'o2', payload: {}, escalationAlertId: null }],
      null,
    );
    expect(off.careAlerts.raise).not.toHaveBeenCalled();
  });
});
