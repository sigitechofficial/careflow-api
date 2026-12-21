import { ConflictException } from '@nestjs/common';
import { EmployeeHolidaysService } from './employee-holidays.service';

/** A holiday booking is an absence too: the overlap (AB-1) and booked-visit (AB-2) settings apply to it. */
const d = (s: string) => new Date(`2027-07-${s}T12:00:00Z`);
const days = { startDate: d('05'), endDate: d('09') };

function build(opts: { overlap?: string; visits?: string; overlapping?: object[]; booked?: number } = {}) {
  const tx = {
    employeeHoliday: {
      create: jest.fn(async ({ data }: { data: object }) => ({ id: 'h1', notes: null, ...data })),
      update: jest.fn(async ({ data }: { data: object }) => ({ id: 'h1', employeeId: 'e1', notes: null, ...days, ...data })),
    },
    employeeAbsenceRecord: {
      findUnique: jest.fn(async () => null),
      create: jest.fn(async () => ({})),
      update: jest.fn(async () => ({})),
    },
  };
  const prisma = {
    employee: { findFirst: jest.fn(async () => ({ id: 'e1' })) },
    employeeHoliday: { findFirst: jest.fn(async () => ({ id: 'h1', employeeId: 'e1', notes: null, ...days })) },
    employeeAbsenceRecord: {
      findMany: jest.fn(async () => opts.overlapping ?? []),
      findUnique: jest.fn(async () => ({ id: 'linked' })),
    },
    $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const policies = {
    value: jest.fn(async (k: string) => (k === 'ABSENCE_OVERLAP' ? (opts.overlap ?? 'WARN') : (opts.visits ?? 'ASK'))),
  };
  const impact = {
    previewEmployeeVisitsInWindow: jest.fn(async () => ({ total: opts.booked ?? 0, visits: [] })),
    unallocateEmployeeJobsInRange: jest.fn(async () => ({ jobsCancelled: 0, jobsUnallocated: 2, jobIds: ['a', 'b'] })),
  };
  return { svc: new EmployeeHolidaysService(prisma as never, impact as never, policies as never), tx, prisma, impact };
}

const sickness = { id: 's1', recordNo: 4, absenceType: 'Sickness', fromDateTime: d('06'), toDateTime: d('07'), holidayId: null };

async function code(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(ConflictException);
  return ((e as ConflictException).getResponse() as { code: string }).code;
}

describe('holiday bookings and the absence settings', () => {
  it('asks about an overlap before anything is saved, then replaces it on request', async () => {
    const { svc, tx } = build({ overlapping: [sickness] });
    expect(await code(svc.create('u', 'e1', days))).toBe('ABSENCE_OVERLAP');
    expect(tx.employeeHoliday.create).not.toHaveBeenCalled();

    const res = await svc.create('u', 'e1', { ...days, overlapResolution: 'REPLACE' });
    expect(res.meta.overlapsReplaced).toBe(1);
    expect(tx.employeeAbsenceRecord.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 's1' } }));
  });

  it('refuse does not accept "keep both"; allow does not ask', async () => {
    const refuse = build({ overlapping: [sickness], overlap: 'REFUSE' });
    expect(await code(refuse.svc.create('u', 'e1', { ...days, overlapResolution: 'SAVE_ANYWAY' }))).toBe('ABSENCE_OVERLAP');
    const allow = build({ overlapping: [sickness], overlap: 'ALLOW' });
    await allow.svc.create('u', 'e1', days);
    expect(allow.tx.employeeHoliday.create).toHaveBeenCalledTimes(1);
  });

  it('asks about booked visits over whole days, then takes the carer off or keeps them', async () => {
    const { svc, impact } = build({ booked: 2 });
    expect(await code(svc.create('u', 'e1', days))).toBe('ABSENCE_HAS_BOOKED_VISITS');
    expect(impact.previewEmployeeVisitsInWindow).toHaveBeenCalledWith(expect.objectContaining({ wholeDays: true }));
    await svc.create('u', 'e1', { ...days, bookedVisits: 'KEEP' });
    expect(impact.unallocateEmployeeJobsInRange).not.toHaveBeenCalled();
    const res = await svc.create('u', 'e1', { ...days, bookedVisits: 'UNASSIGN' });
    expect(res.meta.scheduleImpact?.jobsUnallocated).toBe(2);
  });

  it('follows the setting when it is automatic or leave', async () => {
    const auto = build({ booked: 2, visits: 'UNASSIGN' });
    await auto.svc.create('u', 'e1', days);
    expect(auto.impact.unallocateEmployeeJobsInRange).toHaveBeenCalledTimes(1);
    const leave = build({ booked: 2, visits: 'LEAVE' });
    await leave.svc.create('u', 'e1', days);
    expect(leave.impact.unallocateEmployeeJobsInRange).not.toHaveBeenCalled();
  });

  it('an older admin tab: its tick box is the answer about visits', async () => {
    const { svc, impact } = build({ booked: 2 });
    await svc.create('u', 'e1', { ...days, applyToSchedule: false });
    expect(impact.unallocateEmployeeJobsInRange).not.toHaveBeenCalled();
    await svc.create('u', 'e1', { ...days, applyToSchedule: true });
    expect(impact.unallocateEmployeeJobsInRange).toHaveBeenCalledTimes(1);
  });

  it('a change of notes asks nothing; a change of dates does, leaving out its own absence record', async () => {
    const { svc, prisma } = build({ booked: 2 });
    await svc.update('u', 'e1', 'h1', { ...days, notes: 'Abeeha test' });
    expect(prisma.employeeAbsenceRecord.findMany).not.toHaveBeenCalled();
    expect(await code(svc.update('u', 'e1', 'h1', { endDate: d('10') }))).toBe('ABSENCE_HAS_BOOKED_VISITS');
    expect(prisma.employeeAbsenceRecord.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: { not: 'linked' } }) }),
    );
  });
});
