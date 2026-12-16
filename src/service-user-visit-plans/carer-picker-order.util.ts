import type { CarerPickerOrder } from '../organisation-general-settings/carer-picker-order';

export type OrderedCandidate = {
  employeeId: string;
  displayName: string;
  fit: 'good' | 'partial' | 'poor';
  isPreferred: boolean;
  allowedWeeklyHours?: number | null;
  assignedWeeklyHours?: number;
};

/** What the chosen order needs to know about each carer, by employee id. A carer without a figure goes last. */
export type CarerOrderFigures = { visitsToPerson?: Map<string, number>; kmFromHome?: Map<string, number> };

const FIT = { good: 0, partial: 1, poor: 2 };

/**
 * Preferred carers first, then the best fit, then the order chosen in General settings (SET-2), then by name.
 * The order never puts a worse fit above a better one.
 */
export function compareCarers(order: CarerPickerOrder, figures: CarerOrderFigures = {}) {
  const lowestFirst = (c: OrderedCandidate): number => {
    if (order === 'FREE_HOURS') {
      return c.allowedWeeklyHours == null ? Infinity : (c.assignedWeeklyHours ?? 0) - c.allowedWeeklyHours;
    }
    if (order === 'CONTINUITY') return -(figures.visitsToPerson?.get(c.employeeId) ?? 0);
    if (order === 'DISTANCE') return figures.kmFromHome?.get(c.employeeId) ?? Infinity;
    return 0;
  };
  return (a: OrderedCandidate, b: OrderedCandidate): number => {
    if (a.isPreferred !== b.isPreferred) return a.isPreferred ? -1 : 1;
    if (a.fit !== b.fit) return FIT[a.fit] - FIT[b.fit];
    const [x, y] = [lowestFirst(a), lowestFirst(b)];
    if (x !== y) return x < y ? -1 : 1;
    return a.displayName.localeCompare(b.displayName);
  };
}
