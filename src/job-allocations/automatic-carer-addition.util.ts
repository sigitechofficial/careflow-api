import type { AutomaticCarerRemoval } from './automatic-carer-removal.util';

/**
 * A carer put on a visit without a person choosing that visit (the visit plan being copied to the
 * rota). Callers tell the carers once the transaction is saved:
 * `CarerVisitPushHook.notifyPutOnVisits(additions)`.
 */
export type AutomaticCarerAddition = {
  scheduledJobId: string;
  employeeId: string;
};

/**
 * What one update changed for each carer, start to finish. One update can touch a visit more than
 * once, so a carer taken off and put back, or put on and taken off again, changed nothing and is
 * told nothing. Each carer and visit is listed once.
 */
export function netCarerChanges<
  R extends Pick<AutomaticCarerRemoval, 'employeeId' | 'scheduledJobId'>,
>(
  added: AutomaticCarerAddition[],
  removed: R[],
): { added: AutomaticCarerAddition[]; removed: R[] } {
  const keyOf = (row: AutomaticCarerAddition) =>
    `${row.employeeId}|${row.scheduledJobId}`;
  const net = new Map<string, number>();
  for (const row of added) net.set(keyOf(row), (net.get(keyOf(row)) ?? 0) + 1);
  for (const row of removed)
    net.set(keyOf(row), (net.get(keyOf(row)) ?? 0) - 1);
  const pick = <T extends AutomaticCarerAddition>(
    rows: T[],
    wanted: (n: number) => boolean,
  ): T[] => [
    ...new Map(
      rows
        .filter((row) => wanted(net.get(keyOf(row)) ?? 0))
        .map((row) => [keyOf(row), row]),
    ).values(),
  ];
  return {
    added: pick(added, (n) => n > 0),
    removed: pick(removed, (n) => n < 0),
  };
}
