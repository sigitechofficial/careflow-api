import { ServiceUserLeftCareService } from './service-user-left-care.service';
import {
  hasLeftCare,
  leftCareFromDay,
  statusChangeLeftCare,
} from './service-user-left-care.util';

const actor = { id: 'u1' } as never;

function setup(opts: {
  statusCode: string;
  dateOfDeath?: Date | null;
  rule?: string;
  plans?: Array<{ id: string; effectiveFrom: Date }>;
}) {
  const prisma = {
    serviceUser: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'su1',
        firstName: 'Abeeha',
        lastName: 'Journey',
        dateOfDeath: opts.dateOfDeath ?? null,
        status: { code: opts.statusCode, name: opts.statusCode },
      }),
    },
    serviceUserVisitPlan: {
      count: jest.fn().mockResolvedValue((opts.plans ?? []).length),
      findMany: jest.fn().mockResolvedValue(opts.plans ?? []),
      update: jest.fn(),
    },
    visitPlanStatusEvent: { create: jest.fn() },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) =>
    cb(prisma),
  );
  const audit = { logAudit: jest.fn() };
  const scheduleImpact = {
    previewCancelServiceUserJobsInRange: jest.fn().mockResolvedValue({
      jobsCancelled: 4,
      jobsUnallocated: 0,
      jobIds: [],
      truncated: false,
    }),
    cancelServiceUserJobsInRange: jest.fn().mockResolvedValue({
      jobsCancelled: 4,
      jobsUnallocated: 0,
      jobIds: [],
    }),
  };
  const orgSettings = {
    getOperationalTimezone: jest.fn().mockResolvedValue('Europe/London'),
  };
  const carePolicies = {
    value: jest.fn().mockResolvedValue(opts.rule ?? 'ASK'),
  };
  const service = new ServiceUserLeftCareService(
    prisma as never,
    audit as never,
    scheduleImpact as never,
    orgSettings as never,
    carePolicies as never,
  );
  return { service, prisma, scheduleImpact };
}

describe('left care util (SU-1)', () => {
  it('Deceased, Discharged and Inactive have left care', () => {
    expect(hasLeftCare('DECEASED')).toBe(true);
    expect(hasLeftCare('DISCHARGED')).toBe(true);
    expect(hasLeftCare('INACTIVE')).toBe(true);
    expect(hasLeftCare('ACTIVE')).toBe(false);
    expect(hasLeftCare(null)).toBe(false);
    expect(statusChangeLeftCare('ACTIVE', 'DISCHARGED')).toBe(true);
    expect(statusChangeLeftCare('DISCHARGED', 'DISCHARGED')).toBe(false);
  });

  it('cancels from the chosen day, else the day of death, else today', () => {
    const base = { todayDay: '2027-01-20', dateOfDeathDay: '2027-01-15' };
    expect(leftCareFromDay({ ...base, statusCode: 'DECEASED' })).toBe(
      '2027-01-15',
    );
    expect(leftCareFromDay({ ...base, statusCode: 'DISCHARGED' })).toBe(
      '2027-01-20',
    );
    expect(
      leftCareFromDay({
        ...base,
        statusCode: 'DECEASED',
        requested: '2027-01-18',
      }),
    ).toBe('2027-01-18');
    expect(() =>
      leftCareFromDay({
        ...base,
        statusCode: 'DECEASED',
        requested: '18/01/2027',
      }),
    ).toThrow('Choose a valid date');
  });
});

describe('ServiceUserLeftCareService (SU-1)', () => {
  it('previews from the day of death', async () => {
    const { service, scheduleImpact } = setup({
      statusCode: 'DECEASED',
      dateOfDeath: new Date('2027-01-15T23:30:00Z'),
      plans: [{ id: 'p1', effectiveFrom: new Date('2026-01-01') }],
    });
    const impact = await service.impact('su1');
    // 23:30 UTC on 15 Jan is still 15 Jan in London (GMT).
    expect(impact).toEqual(
      expect.objectContaining({
        leftCare: true,
        fromDate: '2027-01-15',
        futureVisits: 4,
        openPlans: 1,
        rule: 'ASK',
      }),
    );
    expect(
      scheduleImpact.previewCancelServiceUserJobsInRange.mock.calls[0][0],
    ).toEqual(
      expect.objectContaining({
        fromDate: new Date('2027-01-15T00:00:00.000Z'),
        toDate: null,
      }),
    );
  });

  it('cancels visits and ends open plans from the chosen day', async () => {
    const { service, prisma, scheduleImpact } = setup({
      statusCode: 'DISCHARGED',
      plans: [
        { id: 'p1', effectiveFrom: new Date('2026-01-01T00:00:00Z') },
        { id: 'p2', effectiveFrom: new Date('2027-03-01T00:00:00Z') },
      ],
    });
    const res = await service.apply(actor, 'su1', '2027-02-01');
    expect(res).toEqual({
      fromDate: '2027-02-01',
      visitsCancelled: 4,
      plansEnded: 2,
    });
    expect(
      scheduleImpact.cancelServiceUserJobsInRange.mock.calls[0][1],
    ).toEqual(
      expect.objectContaining({
        source: 'service_user_left_care',
        fromDate: new Date('2027-02-01T00:00:00.000Z'),
      }),
    );
    const ends = prisma.serviceUserVisitPlan.update.mock.calls.map(
      (c: [{ data: { effectiveTo: Date; status: string } }]) => c[0].data,
    );
    expect(ends[0]).toEqual(
      expect.objectContaining({
        status: 'ENDED',
        effectiveTo: new Date('2027-02-01T00:00:00.000Z'),
      }),
    );
    // A plan that had not started ends on its start day.
    expect(ends[1].effectiveTo).toEqual(new Date('2027-03-01T00:00:00Z'));
  });

  it('refuses for someone still receiving care', async () => {
    const { service } = setup({ statusCode: 'ACTIVE' });
    await expect(service.apply(actor, 'su1')).rejects.toThrow(
      'This person still receives care',
    );
  });

  it('after a status change follows the setting', async () => {
    const auto = setup({ statusCode: 'DISCHARGED', rule: 'AUTO' });
    const a = await auto.service.afterStatusChange(actor, 'su1', 'ACTIVE');
    expect(a?.applied?.visitsCancelled).toBe(4);

    const ask = setup({ statusCode: 'DISCHARGED', rule: 'ASK' });
    const b = await ask.service.afterStatusChange(actor, 'su1', 'ACTIVE');
    expect(b?.applied).toBeNull();
    expect(b?.impact?.futureVisits).toBe(4);
    expect(
      ask.scheduleImpact.cancelServiceUserJobsInRange,
    ).not.toHaveBeenCalled();

    const leave = setup({ statusCode: 'DISCHARGED', rule: 'LEAVE' });
    expect(
      await leave.service.afterStatusChange(actor, 'su1', 'ACTIVE'),
    ).toBeNull();

    // No change of status: nothing to do.
    expect(
      await auto.service.afterStatusChange(actor, 'su1', 'DISCHARGED'),
    ).toBeNull();
  });
});
