import { MedicationStockMovementType, Prisma } from '@prisma/client';

/**
 * Medication stock ledger and controlled-drug register (JRY-81). Every movement is a row in
 * MedicationStockRecord; the balance is derived from the rows, never stored.
 *
 * - ADDED   (+quantity): a delivery received (deliveryId set).
 * - USED    (−quantity): a dose given on the MAR (administrationEventId set).
 * - ADJUSTED (±quantity, signed): a correction that reversed a dose (administrationEventId set),
 *   or a count correction with a reason.
 * - WASTED  (−quantity): returned to the pharmacy or destroyed, with a reason.
 */

type Db = Prisma.TransactionClient | { medicationStockRecord: Prisma.TransactionClient['medicationStockRecord'] };

/** The number of units in a dose ("2", "2 tablets", "1.5 ml", "1/2"); null when it is not a plain amount. */
export function parseDoseQuantity(dose: string | null | undefined): number | null {
  const s = dose?.trim().toLowerCase() ?? '';
  if (!s) return null;
  const frac = /^(\d+)\s*\/\s*(\d+)\b/.exec(s);
  if (frac) {
    const d = Number(frac[2]);
    return d > 0 ? Number(frac[1]) / d : null;
  }
  // "1-2 tablets" or "1 or 2" is a range the carer chooses from: not a single amount.
  if (/^\d+(\.\d+)?\s*(-|–|to|or)\s*\d/.test(s)) return null;
  const n = /^(\d+(?:\.\d+)?)/.exec(s);
  return n ? Number(n[1]) : null;
}

/** Records the stock a given dose used; a replay of the same event never adds a second row. */
export async function recordDoseUsed(
  tx: Prisma.TransactionClient,
  input: { eventId: string; medicationId: string; dose: string | null; at: Date; employeeId?: string | null; userId?: string | null },
): Promise<void> {
  const quantity = parseDoseQuantity(input.dose);
  await tx.medicationStockRecord.upsert({
    where: {
      administrationEventId_movementType: {
        administrationEventId: input.eventId,
        movementType: MedicationStockMovementType.USED,
      },
    },
    update: {},
    create: {
      serviceUserMedicationId: input.medicationId,
      administrationEventId: input.eventId,
      movementType: MedicationStockMovementType.USED,
      quantity: quantity ?? undefined,
      movementDate: input.at,
      notes: quantity == null ? `Dose "${input.dose ?? ''}" is not a plain amount; quantity not counted` : null,
      recordedById: input.employeeId ?? null,
      recordedByUserId: input.userId ?? null,
    },
  });
}

/** A correction superseded a given dose: put back the stock that dose used, once. */
export async function reverseDoseUsed(
  tx: Prisma.TransactionClient,
  input: { supersededEventId: string; at: Date; reason: string; employeeId?: string | null; userId?: string | null },
): Promise<void> {
  const used = await tx.medicationStockRecord.findUnique({
    where: {
      administrationEventId_movementType: {
        administrationEventId: input.supersededEventId,
        movementType: MedicationStockMovementType.USED,
      },
    },
  });
  if (!used || used.deletedAt) return;
  await tx.medicationStockRecord.upsert({
    where: {
      administrationEventId_movementType: {
        administrationEventId: input.supersededEventId,
        movementType: MedicationStockMovementType.ADJUSTED,
      },
    },
    update: {},
    create: {
      serviceUserMedicationId: used.serviceUserMedicationId,
      administrationEventId: input.supersededEventId,
      movementType: MedicationStockMovementType.ADJUSTED,
      quantity: used.quantity ?? undefined,
      movementDate: input.at,
      reason: `MAR correction: ${input.reason}`.slice(0, 500),
      recordedById: input.employeeId ?? null,
      recordedByUserId: input.userId ?? null,
    },
  });
}

/** Records stock received from a pharmacy delivery. */
export async function recordDeliveryReceived(
  tx: Prisma.TransactionClient,
  input: { deliveryId: string; medicationId: string; quantity: number | null; at: Date; userId?: string | null },
): Promise<void> {
  if (input.quantity == null || input.quantity <= 0) return;
  await tx.medicationStockRecord.upsert({
    where: { deliveryId: input.deliveryId },
    update: {},
    create: {
      serviceUserMedicationId: input.medicationId,
      deliveryId: input.deliveryId,
      movementType: MedicationStockMovementType.ADDED,
      quantity: input.quantity,
      movementDate: input.at,
      recordedByUserId: input.userId ?? null,
    },
  });
}

export type StockBalance = {
  /** Units in stock by the ledger; null until a receipt opens the register. */
  balance: number | null;
  /** The movements added up, whether or not the register is open: what a count is compared with. */
  net: number;
  received: number;
  used: number;
  /** Dose rows whose amount could not be counted. */
  uncounted: number;
};

export type StockLedgerRow = {
  movementType: MedicationStockMovementType;
  quantity: unknown;
  administrationEventId: string | null;
};

/** Ledger balance for one medicine: received + adjustments − used − wasted. */
export async function stockBalance(db: Db, medicationId: string): Promise<StockBalance> {
  const rows = await db.medicationStockRecord.findMany({
    where: { serviceUserMedicationId: medicationId, deletedAt: null, isActive: true },
    select: { movementType: true, quantity: true, administrationEventId: true },
  });
  return ledgerBalance(rows);
}

/** The balance of one medicine's ledger rows (shared by the register and the medication dashboard). */
export function ledgerBalance(rows: StockLedgerRow[]): StockBalance {
  let received = 0;
  let used = 0;
  let adjusted = 0;
  let wasted = 0;
  let uncounted = 0;
  let opened = false;
  for (const r of rows) {
    const q = r.quantity == null ? null : Number(r.quantity);
    if (q == null) {
      if (r.movementType === MedicationStockMovementType.USED) uncounted++;
      continue;
    }
    if (r.movementType === MedicationStockMovementType.ADDED) {
      received += q;
      opened = true;
    } else if (r.movementType === MedicationStockMovementType.USED) used += q;
    else if (r.movementType === MedicationStockMovementType.WASTED) wasted += q;
    else if (r.administrationEventId) {
      // A corrected dose put back: net it off the doses used. It does not open the register.
      used -= q;
    } else {
      // A physical count opens the register.
      adjusted += q;
      opened = true;
    }
  }
  const net = Math.round((received + adjusted - used - wasted) * 100) / 100;
  return {
    balance: opened ? net : null,
    net,
    received,
    used,
    uncounted,
  };
}
