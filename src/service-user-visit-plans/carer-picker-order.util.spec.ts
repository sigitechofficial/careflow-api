import { compareCarers, type OrderedCandidate } from './carer-picker-order.util';

const c = (employeeId: string, over: Partial<OrderedCandidate> = {}): OrderedCandidate => ({
  employeeId,
  displayName: employeeId,
  fit: 'good',
  isPreferred: false,
  ...over,
});
const ids = (list: OrderedCandidate[]) => list.map((x) => x.employeeId).join('');

describe('carer list order (SET-2)', () => {
  const list = [
    c('D', { fit: 'partial', allowedWeeklyHours: 40, assignedWeeklyHours: 0 }),
    c('C', { allowedWeeklyHours: 30, assignedWeeklyHours: 5 }),
    c('B', { allowedWeeklyHours: 30, assignedWeeklyHours: 28 }),
    c('A'),
    c('Z', { isPreferred: true, fit: 'poor' }),
  ];
  it('by name keeps the original order: preferred, then fit, then name', () => {
    expect(ids([...list].sort(compareCarers('NAME')))).toBe('ZABCD');
  });
  it('by free hours puts the most free hours first, and no hours on record last, within the same fit', () => {
    expect(ids([...list].sort(compareCarers('FREE_HOURS')))).toBe('ZCBAD');
  });
  it('by continuity and distance uses the figures, unknown last', () => {
    expect(ids([...list].sort(compareCarers('CONTINUITY', { visitsToPerson: new Map([['C', 9], ['B', 2]]) })))).toBe('ZCBAD');
    expect(ids([...list].sort(compareCarers('DISTANCE', { kmFromHome: new Map([['B', 1], ['A', 4]]) })))).toBe('ZBACD');
  });
});
