import { applyMarDueFix, planMarDueFix } from './m7-mar-due-times';

const row = (over: object) => ({
  id: 'r1',
  serviceUserMedicationId: 'm1',
  medicationNameSnapshot: 'Abeeha tablet',
  medication: { medicationName: 'Abeeha tablet' },
  serviceUser: { firstName: 'Abeeha', lastName: 'Test' },
  scheduledDateTime: new Date('2026-07-14T08:00:00.000Z'),
  dueDate: null,
  dueTime: null,
  createdById: 'u1',
  timeGiven: null,
  schedule: { dueTime: '08:00' },
  ...over,
});

const db = (rows: object[], count = 1) => {
  const tx = {
    organisationGeneralSettings: {
      findFirst: jest.fn().mockResolvedValue({ timezone: 'Europe/London' }),
    },
    medicationAdministrationEvent: {
      findMany: jest.fn().mockResolvedValue(rows),
      findFirst: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn().mockResolvedValue({ count }),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  return {
    ...tx,
    $transaction: (fn: (t: typeof tx) => unknown) => fn(tx),
  } as any;
};

describe('M-7 data correction', () => {
  it('lists summer office doses only, and planning changes nothing', async () => {
    const d = db([
      row({}),
      row({
        id: 'winter',
        scheduledDateTime: new Date('2026-12-14T08:00:00.000Z'),
      }),
      row({
        id: 'carer',
        scheduledDateTime: new Date('2026-07-14T07:00:00.000Z'),
      }),
      row({ id: 'pack', schedule: null }),
    ]);
    const items = await planMarDueFix(d);
    expect(items.map((i) => [i.id, i.newAt.toISOString(), i.evidence])).toEqual(
      [
        ['r1', '2026-07-14T07:00:00.000Z', 'MEDICINE_SLOT'],
        ['pack', '2026-07-14T07:00:00.000Z', 'RECORDED_BY_OFFICE'],
      ],
    );
    expect(d.medicationAdministrationEvent.updateMany).not.toHaveBeenCalled();
  });

  it('writes one audit entry per change, and none for a record that changed meanwhile', async () => {
    const d = db([row({})]);
    const items = await planMarDueFix(d);
    await applyMarDueFix(d, items, 'run1');
    expect(
      d.medicationAdministrationEvent.updateMany.mock.calls[0][0].data,
    ).toEqual({
      scheduledDateTime: new Date('2026-07-14T07:00:00.000Z'),
      dueDate: new Date('2026-07-14T00:00:00.000Z'),
      dueTime: '08:00',
    });
    expect(d.auditLog.create).toHaveBeenCalledTimes(1);

    const moved = db([row({})], 0);
    const r = await applyMarDueFix(moved, items, 'run2');
    expect(r.unchanged).toHaveLength(1);
    expect(moved.auditLog.create).not.toHaveBeenCalled();
  });
});
