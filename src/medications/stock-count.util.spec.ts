import { latestStockCount, stockCountDueOn, type StockCountRow } from './stock-count.util';

const row = (over: object) =>
  ({
    movementType: 'ADJUSTED',
    administrationEventId: null,
    countedQuantity: null,
    quantity: 0,
    reason: null,
    movementDate: new Date('2026-12-01T10:00:00Z'),
    ...over,
  }) as StockCountRow;

describe('controlled-drug stock counts (M-2)', () => {
  it('finds the latest count, old or new, and ignores other movements', () => {
    const rows = [
      row({ reason: 'Count (counted 12, ledger 14): weekly', quantity: -2 }),
      row({ countedQuantity: 10, quantity: 0, movementDate: new Date('2026-12-08T10:00:00Z') }),
      row({ administrationEventId: 'e1', reason: 'MAR correction: x', movementDate: new Date('2026-12-09T10:00:00Z') }),
      row({ movementType: 'ADDED', quantity: 28, movementDate: new Date('2026-12-10T10:00:00Z') }),
    ];
    expect(latestStockCount(rows)).toEqual({ at: new Date('2026-12-08T10:00:00Z'), difference: 0 });
    const received = row({ movementType: 'ADDED', quantity: 14, movementDate: new Date('2026-11-30T10:00:00Z') });
    expect(latestStockCount([received, rows[0]])?.difference).toBe(-2);
    expect(latestStockCount(rows.slice(0, 1))?.difference).toBeNull();
    expect(latestStockCount(rows.slice(2))).toBeNull();
  });

  it('is due N days after the last count, today if never counted, and never when off', () => {
    expect(stockCountDueOn('2026-12-08', 7, '2026-12-16')).toBe('2026-12-15');
    expect(stockCountDueOn(null, 7, '2026-12-16')).toBe('2026-12-16');
    expect(stockCountDueOn(null, null, '2026-12-16')).toBeNull();
  });
});
