import { BadRequestException } from '@nestjs/common';
import { ScheduledVisitStatus } from '@prisma/client';
import { EcmManualAttendanceService } from './ecm-manual-attendance.service';
import { recordOfficeAttendanceTime } from '../visit-attendance/visit-attendance-verification.store';

jest.mock('../visit-attendance/visit-attendance-verification.store', () => ({
  recordOfficeAttendanceTime: jest
    .fn()
    .mockResolvedValue({ record: { evidence: null } }),
}));

/** RT1 (run 23): an office check-out on an open visit finishes the carer's part, like their own clock-out. */
type Alloc = {
  id: string;
  employeeId: string;
  actualStartDateTime: Date | null;
  actualEndDateTime: Date | null;
};

function build(opts: { allocations: Alloc[]; rule?: string }) {
  const completeJob = jest
    .fn<Promise<unknown>, [string, string, Record<string, unknown>]>()
    .mockResolvedValue({ data: {} });
  const allocationUpdate = jest.fn().mockResolvedValue({});
  const mine = opts.allocations.find((a) => a.employeeId === 'e1') ?? null;
  const prisma = {
    scheduledJob: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'job-1',
        serviceUserId: 'su1',
        metadata: null,
        visits: [
          {
            id: 'v1',
            status: ScheduledVisitStatus.STARTED,
            actualStartDateTime: new Date('2026-12-09T18:00:00Z'),
            actualEndDateTime: null,
          },
        ],
        allocations: mine ? [mine] : [],
      }),
    },
    employee: { findFirst: jest.fn().mockResolvedValue({ id: 'e1' }) },
    jobAllocation: {
      findMany: jest.fn().mockResolvedValue(opts.allocations),
      update: allocationUpdate,
    },
    $transaction: jest.fn((fn: (tx: unknown) => unknown) =>
      fn({ jobAllocation: { update: allocationUpdate } }),
    ),
  };
  const svc = new EcmManualAttendanceService(
    prisma as never,
    { recordEvent: jest.fn().mockResolvedValue({ id: 'ev1' }) } as never,
    { evaluateJobSafe: jest.fn().mockResolvedValue(undefined) } as never,
    { append: jest.fn().mockResolvedValue(undefined) } as never,
    { ensureForVisitSafe: jest.fn().mockResolvedValue(undefined) } as never,
    { get: jest.fn().mockReturnValue({ completeJob }) } as never,
    { value: jest.fn().mockResolvedValue(opts.rule ?? 'FINISH') } as never,
  );
  return { svc, completeJob, allocationUpdate };
}

const checkOut = {
  scheduledJobId: 'job-1',
  employeeId: 'e1',
  eventType: 'CHECK_OUT' as const,
  occurredAt: '2026-12-09T20:30:00Z',
  reasonCode: 'CARER_FORGOT',
  approvedByUserId: 'office-1',
};
const on = (
  id: string,
  employeeId: string,
  end: Date | null = null,
): Alloc => ({
  id,
  employeeId,
  actualStartDateTime: new Date('2026-12-09T18:00:00Z'),
  actualEndDateTime: end,
});

beforeEach(() => jest.clearAllMocks());

describe('office check-out on an open visit (RT1)', () => {
  it('completes a one-carer visit through the clock-out path, with the carer’s end time', async () => {
    const { svc, completeJob } = build({ allocations: [on('a1', 'e1')] });
    const res = await svc.recordManual(checkOut);
    expect(completeJob).toHaveBeenCalledWith(
      'office-1',
      'job-1',
      expect.objectContaining({
        status: 'COMPLETED',
        actualEndDateTime: '2026-12-09T20:30:00.000Z',
        carerActuals: [
          {
            allocationId: 'a1',
            actualStartDateTime: '2026-12-09T18:00:00.000Z',
            actualEndDateTime: '2026-12-09T20:30:00.000Z',
          },
        ],
      }),
    );
    expect(res.data.pay?.[0]).toMatchObject({ outcome: 'VISIT_COMPLETED' });
    expect(recordOfficeAttendanceTime).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ verified: true }),
    );
  });

  it('ends only this carer when another carer is still on the visit', async () => {
    const { svc, completeJob, allocationUpdate } = build({
      allocations: [on('a1', 'e1'), on('a2', 'e2')],
    });
    const res = await svc.recordManual(checkOut);
    expect(allocationUpdate).toHaveBeenCalledWith({
      where: { id: 'a1' },
      data: { actualEndDateTime: new Date('2026-12-09T20:30:00Z') },
    });
    expect(completeJob).not.toHaveBeenCalled();
    expect(res.data.pay?.[0]).toMatchObject({ outcome: 'CARER_FINISHED' });
  });

  it('completes the visit when the other carer has already clocked out, keeping their times', async () => {
    const { svc, completeJob } = build({
      allocations: [
        on('a1', 'e1'),
        on('a2', 'e2', new Date('2026-12-09T19:00:00Z')),
      ],
    });
    await svc.recordManual(checkOut);
    const dto = completeJob.mock.calls[0][2] as unknown as {
      carerActuals: Array<{ allocationId: string; actualEndDateTime: string }>;
    };
    expect(dto.carerActuals).toContainEqual(
      expect.objectContaining({
        allocationId: 'a2',
        actualEndDateTime: '2026-12-09T19:00:00.000Z',
      }),
    );
  });

  it('"Record the time only" keeps the earlier behaviour: nothing is closed', async () => {
    const { svc, completeJob, allocationUpdate } = build({
      allocations: [on('a1', 'e1')],
      rule: 'RECORD_ONLY',
    });
    const res = await svc.recordManual(checkOut);
    expect(completeJob).not.toHaveBeenCalled();
    expect(allocationUpdate).not.toHaveBeenCalled();
    expect(res.data.pay?.[0]).toMatchObject({
      outcome: 'RECORDED_FOR_COMPLETION',
    });
  });

  it('a check-out before the check-in is refused', async () => {
    const { svc } = build({ allocations: [on('a1', 'e1')] });
    await expect(
      svc.recordManual({ ...checkOut, occurredAt: '2026-12-09T17:00:00Z' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
