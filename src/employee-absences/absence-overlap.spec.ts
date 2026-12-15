import { ConflictException } from '@nestjs/common';
import { EmployeeAbsencesService } from './employee-absences.service';
import { absencesOverlap, planAbsenceReplacement } from './absence-overlap.util';

/** AB-1 (overlapping absences) and AB-2 (visits booked during an absence). */
const d = (s: string) => new Date(`2027-07-${s}Z`);

describe('planAbsenceReplacement', () => {
  const incoming = { fromDateTime: d('01T10:00:00'), toDateTime: d('01T12:00:00') };

  it('does not treat touching records as overlapping', () => {
    expect(absencesOverlap(incoming, { fromDateTime: d('01T12:00:00'), toDateTime: d('01T13:00:00') })).toBe(false);
  });

  it('splits a holiday around sickness in the middle of it', () => {
    const plan = planAbsenceReplacement(incoming, {
      id: 'h',
      fromDateTime: d('01T09:00:00'),
      toDateTime: d('01T17:00:00'),
    });
    expect(plan).toEqual({
      kind: 'SPLIT',
      id: 'h',
      toDateTime: d('01T10:00:00'),
      secondPart: { fromDateTime: d('01T12:00:00'), toDateTime: d('01T17:00:00') },
    });
  });

  it('trims, or removes a record wholly inside the new one', () => {
    expect(
      planAbsenceReplacement(incoming, { id: 'a', fromDateTime: d('01T08:00:00'), toDateTime: d('01T11:00:00') }),
    ).toEqual({ kind: 'TRIM_END', id: 'a', toDateTime: d('01T10:00:00') });
    expect(
      planAbsenceReplacement(incoming, { id: 'b', fromDateTime: d('01T11:00:00'), toDateTime: d('01T15:00:00') }),
    ).toEqual({ kind: 'TRIM_START', id: 'b', fromDateTime: d('01T12:00:00') });
    expect(
      planAbsenceReplacement(incoming, { id: 'c', fromDateTime: d('01T10:30:00'), toDateTime: d('01T11:30:00') }),
    ).toEqual({ kind: 'REMOVE', id: 'c' });
  });
});

describe('EmployeeAbsencesService overlaps and booked visits', () => {
  type Row = { id: string; recordNo: number; absenceType: string; fromDateTime: Date; toDateTime: Date; holidayId: string | null };

  function build(opts: {
    overlapMode?: string;
    visitsMode?: string;
    existing?: Row[];
    bookedTotal?: number;
  }) {
    const holiday: Row = {
      id: 'h1',
      recordNo: 1,
      absenceType: 'Holiday',
      fromDateTime: d('01T09:00:00'),
      toDateTime: d('01T17:00:00'),
      holidayId: null,
    };
    const tx = {
      employeeAbsenceRecord: {
        update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => ({
          ...holiday,
          id: where.id,
          ...data,
          createdAt: new Date(),
          updatedAt: new Date(),
        })),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'new',
          recordNo: 9,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
          employee: { id: 'e1', isActive: true, personalDetail: null, employment: null, complianceRecords: [] },
        })),
      },
    };
    const prisma = {
      employee: { findFirst: jest.fn(async () => ({ id: 'e1', personalDetail: null })) },
      employeeAbsenceRecord: { findMany: jest.fn(async () => opts.existing ?? [holiday]) },
      $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const carePolicies = {
      value: jest.fn(async (key: string) =>
        key === 'ABSENCE_OVERLAP' ? (opts.overlapMode ?? 'WARN') : (opts.visitsMode ?? 'ASK'),
      ),
    };
    const scheduleImpact = {
      previewEmployeeVisitsInWindow: jest.fn(async () => ({
        total: opts.bookedTotal ?? 0,
        visits: opts.bookedTotal
          ? [{ scheduledJobId: 'j1', jobName: 'Morning call', serviceUserName: 'Abeeha Test', start: d('01T10:00:00'), end: d('01T11:00:00') }]
          : [],
      })),
      unallocateEmployeeJobsInRange: jest.fn(async () => ({ jobsCancelled: 0, jobsUnallocated: 1, jobIds: ['j1'] })),
    };
    const svc = new EmployeeAbsencesService(prisma as never, carePolicies as never, scheduleImpact as never);
    return { svc, tx, scheduleImpact };
  }

  const sickness = {
    employeeId: 'e1',
    absenceType: 'Sickness',
    fromDateTime: '2027-07-01T10:00:00Z',
    toDateTime: '2027-07-01T12:00:00Z',
  } as never;

  async function conflictOf(p: Promise<unknown>): Promise<Record<string, unknown>> {
    try {
      await p;
    } catch (e) {
      expect(e).toBeInstanceOf(ConflictException);
      return (e as ConflictException).getResponse() as Record<string, unknown>;
    }
    throw new Error('expected a conflict');
  }

  it('warns about an overlap and lets the office save anyway', async () => {
    const { svc, tx } = build({});
    const body = await conflictOf(svc.create('u1', sickness));
    expect(body).toMatchObject({ code: 'ABSENCE_OVERLAP', canSaveAnyway: true, canReplace: true });
    expect((body.overlaps as Array<{ recordId: string }>)[0].recordId).toBe('ABS-0001');
    await svc.create('u1', { ...(sickness as object), overlapResolution: 'SAVE_ANYWAY' } as never);
    expect(tx.employeeAbsenceRecord.create).toHaveBeenCalledTimes(1);
    expect(tx.employeeAbsenceRecord.update).not.toHaveBeenCalled();
  });

  it('refuses "save anyway" when the setting is refuse, but allows replacing the overlap', async () => {
    const { svc, tx } = build({ overlapMode: 'REFUSE' });
    const body = await conflictOf(
      svc.create('u1', { ...(sickness as object), overlapResolution: 'SAVE_ANYWAY' } as never),
    );
    expect(body).toMatchObject({ code: 'ABSENCE_OVERLAP', canSaveAnyway: false });

    const res = await svc.create('u1', { ...(sickness as object), overlapResolution: 'REPLACE' } as never);
    expect(res.meta.overlapsReplaced).toBe(1);
    // The holiday is split around the sickness: shortened, plus a second part after it.
    expect(tx.employeeAbsenceRecord.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'h1' }, data: expect.objectContaining({ toDateTime: d('01T10:00:00') }) }),
    );
    const createdSpans = tx.employeeAbsenceRecord.create.mock.calls.map(([a]) => [
      (a.data as { fromDateTime: Date }).fromDateTime,
      (a.data as { toDateTime: Date }).toDateTime,
    ]);
    expect(createdSpans).toContainEqual([d('01T12:00:00'), d('01T17:00:00')]);
  });

  it('allows overlaps without asking when the setting is allow', async () => {
    const { svc, tx } = build({ overlapMode: 'ALLOW' });
    await svc.create('u1', sickness);
    expect(tx.employeeAbsenceRecord.create).toHaveBeenCalledTimes(1);
  });

  it('cannot replace part of a record that comes from a holiday booking', async () => {
    const { svc } = build({
      existing: [{ id: 'h2', recordNo: 2, absenceType: 'Holiday', fromDateTime: d('01T09:00:00'), toDateTime: d('01T17:00:00'), holidayId: 'hol' }],
    });
    const body = await conflictOf(svc.create('u1', { ...(sickness as object), overlapResolution: 'REPLACE' } as never));
    expect(body.code).toBe('ABSENCE_OVERLAP_HOLIDAY');
  });

  it('asks about booked visits, then takes the carer off them or keeps them', async () => {
    const { svc, scheduleImpact } = build({ existing: [], bookedTotal: 1 });
    const body = await conflictOf(svc.create('u1', sickness));
    expect(body).toMatchObject({ code: 'ABSENCE_HAS_BOOKED_VISITS', total: 1 });

    await svc.create('u1', { ...(sickness as object), bookedVisits: 'KEEP' } as never);
    expect(scheduleImpact.unallocateEmployeeJobsInRange).not.toHaveBeenCalled();

    const res = await svc.create('u1', { ...(sickness as object), bookedVisits: 'UNASSIGN' } as never);
    expect(res.meta.scheduleImpact?.jobsUnallocated).toBe(1);
    expect(scheduleImpact.unallocateEmployeeJobsInRange).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({ employeeId: 'e1', source: 'employee_absence', exactWindow: true }),
      undefined,
      expect.anything(),
    );
  });

  it('takes the carer off automatically, or leaves visits, by setting', async () => {
    const auto = build({ existing: [], bookedTotal: 1, visitsMode: 'UNASSIGN' });
    await auto.svc.create('u1', sickness);
    expect(auto.scheduleImpact.unallocateEmployeeJobsInRange).toHaveBeenCalledTimes(1);

    const leave = build({ existing: [], bookedTotal: 1, visitsMode: 'LEAVE' });
    await leave.svc.create('u1', sickness);
    expect(leave.scheduleImpact.previewEmployeeVisitsInWindow).not.toHaveBeenCalled();
    expect(leave.scheduleImpact.unallocateEmployeeJobsInRange).not.toHaveBeenCalled();
  });
});
