import { MedicationOrdersService } from './medication-orders.service';

const order = { id: 'o1', serviceUserId: 'su-1', orderedOn: new Date('2026-01-05T00:00:00Z'), receivedOn: null, cancelledAt: null };

function build(existing: object | null, changed = 1, found = 1) {
  const table = {
    findFirst: jest.fn().mockResolvedValue(existing),
    create: jest.fn().mockImplementation(({ data }: { data: object }) => Promise.resolve({ id: 'o1', ...data })),
    updateMany: jest.fn().mockResolvedValue({ count: changed }),
    findUniqueOrThrow: jest.fn().mockResolvedValue({ ...existing }),
  };
  const prisma = {
    organisationGeneralSettings: { findFirst: jest.fn().mockResolvedValue(null) },
    serviceUserMedication: { count: jest.fn().mockResolvedValue(found) },
    medicationOrder: table,
    $transaction: (fn: (tx: unknown) => unknown) => fn({ medicationOrder: table }),
  };
  const audit = { logAudit: jest.fn() };
  return { service: new MedicationOrdersService(prisma as never, audit as never), table, audit };
}
const meta = {} as never;
const dto = { medicationIds: ['m1'], pharmacyName: 'Boots', orderedOn: '2026-01-05', dueOn: '2026-01-09' };

describe('pharmacy orders (M-2)', () => {
  it('records an order and audits it', async () => {
    const { service, audit } = build(null);
    await service.create('u1', 'su-1', dto, meta);
    expect(audit.logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'medication_order_placed' }));
  });

  it.each([
    [{ ...dto, orderedOn: '2999-01-01', dueOn: '2999-01-02' }, 'cannot be in the future'],
    [{ ...dto, dueOn: '2026-01-04' }, 'cannot be before the order date'],
  ])('refuses bad dates', async (bad, message) => {
    await expect(build(null).service.create('u1', 'su-1', bad, meta)).rejects.toThrow(message);
  });

  it('refuses a medicine that is not this person’s', async () => {
    await expect(build(null, 1, 0).service.create('u1', 'su-1', dto, meta)).rejects.toThrow('not on this person');
  });

  it('receives once only', async () => {
    const { service, table } = build(order);
    await service.receive('u1', 'su-1', 'o1', { receivedOn: '2026-01-08' }, meta);
    expect(table.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'o1', receivedOn: null, cancelledAt: null } }));
    await expect(build(order, 0).service.receive('u1', 'su-1', 'o1', { receivedOn: '2026-01-08' }, meta)).rejects.toThrow('already');
    await expect(build({ ...order, receivedOn: new Date() }).service.cancel('u1', 'su-1', 'o1', { reason: 'Not needed' }, meta)).rejects.toThrow(
      'already been received',
    );
  });

  it('refuses a received date before the order', async () => {
    await expect(build(order).service.receive('u1', 'su-1', 'o1', { receivedOn: '2026-01-04' }, meta)).rejects.toThrow('before the order date');
  });
});
