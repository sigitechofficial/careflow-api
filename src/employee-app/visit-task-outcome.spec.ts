import {
  inferVisitTaskOutcome,
  isVisitTaskAddressed,
  taskOutcomeColumns,
} from './visit-task-progress.util';

describe('visit task outcome is a typed column (TK4)', () => {
  it('partial care is stored as PARTIAL, not as delivered', () => {
    expect(
      taskOutcomeColumns({
        isCompleted: true,
        outcomeCode: 'PARTIAL',
        outcomeReasonCode: 'REFUSED',
      }),
    ).toEqual({
      outcome: 'PARTIAL',
      outcomeReasonCode: 'REFUSED',
    });
  });

  it('a completed task carries no reason code', () => {
    expect(
      taskOutcomeColumns({
        isCompleted: true,
        outcomeCode: 'COMPLETED',
        outcomeReasonCode: 'X',
      }),
    ).toEqual({
      outcome: 'COMPLETED',
      outcomeReasonCode: null,
    });
  });

  it('an office unmark clears the outcome', () => {
    expect(
      taskOutcomeColumns({ isCompleted: false, outcomeCode: 'COMPLETED' }),
    ).toEqual({
      outcome: null,
      outcomeReasonCode: null,
    });
  });

  it('the column decides over the old text markers', () => {
    expect(
      inferVisitTaskOutcome({
        outcome: 'DECLINED',
        isCompleted: true,
        notes: 'all fine',
      }),
    ).toBe('declined');
    expect(
      inferVisitTaskOutcome({
        outcome: 'COMPLETED',
        isCompleted: true,
        recordedValue: 'PARTIAL',
      }),
    ).toBe('completed');
  });

  it('rows written before the column still read from the text', () => {
    expect(
      inferVisitTaskOutcome({
        isCompleted: true,
        notes: 'Outcome: PARTIAL · ran out of time',
      }),
    ).toBe('partial');
  });

  it('any recorded outcome counts as addressed', () => {
    expect(
      isVisitTaskAddressed({ outcome: 'DECLINED', isCompleted: false }),
    ).toBe(true);
    expect(isVisitTaskAddressed({ isCompleted: false })).toBe(false);
  });
});
