import type { Prisma } from '@prisma/client';

/** FL4 (D41): the parts of a reading kept in its correction history. */
export function observationSnapshot(row: {
  numericValue: Prisma.Decimal | number | null;
  unit: string | null;
  notes: string | null;
  recordedAt: Date;
  severity?: string | null;
  payload: Prisma.JsonValue | null;
}): Prisma.InputJsonValue {
  return {
    numericValue: row.numericValue != null ? Number(row.numericValue) : null,
    unit: row.unit,
    notes: row.notes,
    recordedAt: row.recordedAt.toISOString(),
    severity: row.severity ?? null,
    payload: (row.payload ?? null) as Prisma.InputJsonValue,
  };
}
