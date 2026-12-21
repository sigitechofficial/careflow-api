import { ledgerBalance } from './medication-stock-ledger.util';
import { MedicationStockMovementType as M } from '@prisma/client';
import { parseDoseQuantity, stockBalance } from './medication-stock-ledger.util';

type Row = { movementType: M; quantity: number | null; administrationEventId: string | null };
const db = (rows: Row[]) =>
  ({ medicationStockRecord: { findMany: jest.fn().mockResolvedValue(rows) } }) as unknown as Parameters<typeof stockBalance>[0];

describe('stockBalance (JRY-81)', () => {
  it('has no balance until the register is opened', async () => {
    const r = await stockBalance(db([{ movementType: M.USED, quantity: 1, administrationEventId: 'e1' }]), 'm');
    expect(r).toMatchObject({ balance: null, used: 1 });
  });

  it('opens on a delivery and counts doses against it', async () => {
    const r = await stockBalance(
      db([
        { movementType: M.ADDED, quantity: 2, administrationEventId: null },
        { movementType: M.USED, quantity: 1, administrationEventId: 'e1' },
        { movementType: M.USED, quantity: 1, administrationEventId: 'e2' },
        { movementType: M.USED, quantity: 1, administrationEventId: 'e3' },
      ]),
      'm',
    );
    expect(r).toMatchObject({ balance: -1, received: 2, used: 3 });
  });

  it('opens on a physical count, but not on a reversed dose', async () => {
    const reversedOnly = await stockBalance(
      db([
        { movementType: M.USED, quantity: 1, administrationEventId: 'e1' },
        { movementType: M.ADJUSTED, quantity: 1, administrationEventId: 'e1' },
      ]),
      'm',
    );
    expect(reversedOnly).toMatchObject({ balance: null, used: 0 });

    const counted = await stockBalance(
      db([
        { movementType: M.ADJUSTED, quantity: 28, administrationEventId: null },
        { movementType: M.USED, quantity: 1, administrationEventId: 'e1' },
        { movementType: M.ADJUSTED, quantity: 1, administrationEventId: 'e1' },
        { movementType: M.WASTED, quantity: 2, administrationEventId: null },
      ]),
      'm',
    );
    expect(counted).toMatchObject({ balance: 26, used: 0 });
  });

  it('counts a dose that is not a plain amount as uncounted', async () => {
    const r = await stockBalance(db([{ movementType: M.USED, quantity: null, administrationEventId: 'e1' }]), 'm');
    expect(r).toMatchObject({ uncounted: 1, used: 0 });
  });
});

describe('parseDoseQuantity', () => {
  it.each([
    ['1', 1],
    ['2 tablets', 2],
    ['0.5', 0.5],
    ['1/2 tablet', 0.5],
    ['1-2 tablets', null],
    ['1 or 2', null],
    ['5ml', 5],
    ['as directed', null],
    [null, null],
  ])('%s → %s', (dose, expected) => {
    expect(parseDoseQuantity(dose)).toBe(expected);
  });
});

describe('opening the register with a count (M-2)', () => {
  const used = { movementType: 'USED' as const, quantity: 5, administrationEventId: 'e1' };
  it('has no balance until it is opened, but knows what has moved', () => {
    expect(ledgerBalance([used])).toMatchObject({ balance: null, net: -5 });
  });
  it('gives the number counted after the first count, whatever was given before it', () => {
    const counted = 26;
    const { net } = ledgerBalance([used]);
    expect(ledgerBalance([used, { movementType: 'ADJUSTED', quantity: counted - net, administrationEventId: null }]).balance).toBe(counted);
  });
});
