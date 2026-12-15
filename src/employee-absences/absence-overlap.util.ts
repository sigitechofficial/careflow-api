/**
 * AB-1: overlapping absences for the same person.
 *
 * Two records overlap when one starts before the other ends (touching end-to-start does not count).
 * "Replace the overlapping part" keeps the new record whole and changes each earlier record:
 * - wholly inside the new one: removed;
 * - starts before and ends inside: ends when the new one starts;
 * - starts inside and ends after: starts when the new one ends;
 * - covers the new one with time on both sides: split in two around it.
 */
export type AbsenceSpan = { fromDateTime: Date; toDateTime: Date };

export type AbsenceReplacement =
  | { kind: 'REMOVE'; id: string }
  | { kind: 'TRIM_END'; id: string; toDateTime: Date }
  | { kind: 'TRIM_START'; id: string; fromDateTime: Date }
  | { kind: 'SPLIT'; id: string; toDateTime: Date; secondPart: AbsenceSpan };

export function absencesOverlap(a: AbsenceSpan, b: AbsenceSpan): boolean {
  return a.fromDateTime.getTime() < b.toDateTime.getTime() && b.fromDateTime.getTime() < a.toDateTime.getTime();
}

export function planAbsenceReplacement(
  incoming: AbsenceSpan,
  existing: AbsenceSpan & { id: string },
): AbsenceReplacement | null {
  if (!absencesOverlap(incoming, existing)) return null;
  const startsBefore = existing.fromDateTime.getTime() < incoming.fromDateTime.getTime();
  const endsAfter = existing.toDateTime.getTime() > incoming.toDateTime.getTime();
  if (startsBefore && endsAfter) {
    return {
      kind: 'SPLIT',
      id: existing.id,
      toDateTime: incoming.fromDateTime,
      secondPart: { fromDateTime: incoming.toDateTime, toDateTime: existing.toDateTime },
    };
  }
  if (startsBefore) return { kind: 'TRIM_END', id: existing.id, toDateTime: incoming.fromDateTime };
  if (endsAfter) return { kind: 'TRIM_START', id: existing.id, fromDateTime: incoming.toDateTime };
  return { kind: 'REMOVE', id: existing.id };
}

/** Office wording for what replacing does to one record. */
export function describeAbsenceReplacement(change: AbsenceReplacement): string {
  switch (change.kind) {
    case 'REMOVE':
      return 'removed (it is wholly inside the new absence)';
    case 'TRIM_END':
      return 'shortened to end when the new absence starts';
    case 'TRIM_START':
      return 'shortened to start when the new absence ends';
    case 'SPLIT':
      return 'split in two around the new absence';
  }
}
