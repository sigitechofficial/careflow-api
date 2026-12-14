import {
  OTHER_VISITS_SLOT_CODE,
  nextVisitSlotCode,
  roundForStartTime,
  visitPlanSlotName,
} from './visit-plan-slot-defaults';

const rounds = [
  { code: 'MORNING', windowStart: '07:00', windowEnd: '10:00' },
  { code: 'MIDDAY', windowStart: '11:00', windowEnd: '14:00' },
  { code: 'TEA', windowStart: '15:00', windowEnd: '18:00' },
  { code: 'NIGHT', windowStart: '20:00', windowEnd: '23:59' },
  { code: 'NOWINDOW', windowStart: null, windowEnd: null },
];

describe('A2 quote visits go into their time slot', () => {
  it('finds the time slot whose window holds the start time', () => {
    expect(roundForStartTime(rounds, '08:00')?.code).toBe('MORNING');
    expect(roundForStartTime(rounds, '11:00')?.code).toBe('MIDDAY');
    expect(roundForStartTime(rounds, '23:59')?.code).toBe('NIGHT');
    expect(roundForStartTime(rounds, '10:30')).toBeNull();
  });

  it('handles a window that runs past midnight', () => {
    expect(
      roundForStartTime(
        [{ code: 'NIGHT', windowStart: '20:00', windowEnd: '07:00' }],
        '02:00',
      )?.code,
    ).toBe('NIGHT');
  });

  it('codes visits like the editor: MORNING, then MORNING__2, …', () => {
    const taken = new Set<string>();
    const a = nextVisitSlotCode('MORNING', taken);
    taken.add(a);
    const b = nextVisitSlotCode('MORNING', taken);
    expect([a, b]).toEqual(['MORNING', 'MORNING__2']);
    expect(OTHER_VISITS_SLOT_CODE).toBe('OTHER');
  });

  it("a visit keeps its own name, or else takes the time slot's", () => {
    const names = new Map([['MORNING', 'Morning']]);
    expect(
      visitPlanSlotName(
        {
          slotCode: 'MORNING__2',
          medicationRoundCode: 'MORNING',
          visitName: 'Morning call',
        },
        names,
      ),
    ).toBe('Morning call');
    expect(
      visitPlanSlotName(
        {
          slotCode: 'MORNING',
          medicationRoundCode: 'MORNING',
          visitName: null,
        },
        names,
      ),
    ).toBe('Morning');
    expect(
      visitPlanSlotName(
        {
          slotCode: 'MORNING',
          medicationRoundCode: 'MORNING',
          visitName: '  ',
        },
        names,
      ),
    ).toBe('Morning');
  });
});
