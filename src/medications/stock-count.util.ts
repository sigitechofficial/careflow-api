import { MedicationStockMovementType } from '@prisma/client';
import { addDaysToOperationalIso } from '../common/utils/operational-day.util';

/** What a stock count needs read from its ledger row. */
export type StockCountRow = {
  movementType: MedicationStockMovementType;
  administrationEventId: string | null;
  countedQuantity: unknown;
  quantity: unknown;
  reason: string | null;
  movementDate: Date;
};

/**
 * A physical count: it has the number counted. Counts saved before that column was added are known by the
 * note the API wrote on them ("Count (counted 12, ledger 14): …").
 */
export function isStockCount(r: StockCountRow): boolean {
  if (r.movementType !== MedicationStockMovementType.ADJUSTED || r.administrationEventId) return false;
  return r.countedQuantity != null || Boolean(r.reason?.startsWith('Count (counted '));
}

/** The latest count and how far it was from the ledger (0 = it agreed; null = it opened the register). */
export function latestStockCount(rows: StockCountRow[]): { at: Date; difference: number | null } | null {
  const last = rows.filter(isStockCount).reduce<StockCountRow | null>((a, b) => (!a || b.movementDate > a.movementDate ? b : a), null);
  if (!last) return null;
  const opened = rows.some(
    (r) =>
      r !== last &&
      r.movementDate <= last.movementDate &&
      (r.movementType === MedicationStockMovementType.ADDED ||
        (r.movementType === MedicationStockMovementType.ADJUSTED && !r.administrationEventId)),
  );
  return { at: last.movementDate, difference: opened ? Number(last.quantity ?? 0) : null };
}

/** The day the next count is due: `everyDays` after the last one; today when it was never counted; null when off. */
export function stockCountDueOn(lastCountDay: string | null, everyDays: number | null, today: string): string | null {
  if (!everyDays) return null;
  return lastCountDay ? addDaysToOperationalIso(lastCountDay, everyDays) : today;
}
