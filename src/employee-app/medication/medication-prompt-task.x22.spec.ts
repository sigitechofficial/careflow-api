import { MedicationAdministrationStatus as S } from '@prisma/client';
import {
  isMarAutoCompletion,
  medicationPromptOutcomeFromMar,
} from './medication-prompt-task.util';
import {
  carePolicyRule,
  MEDICATION_PROMPT_TASK_KEY,
} from '../../care-policies/care-policy.catalog';

/** X22: the Medication prompt task completes from the MAR (run 32, VIS-L09-20261210-0012). */
describe('Medication prompt task from the MAR (X22)', () => {
  const due = [
    { medicationId: 'a', name: 'Paracetamol 500mg' },
    { medicationId: 'b', name: 'Amlodipine 5mg' },
  ];

  it('every due dose given: Completed', () => {
    expect(
      medicationPromptOutcomeFromMar(
        due,
        new Map([
          ['a', S.GIVEN],
          ['b', S.GIVEN],
        ]),
      ),
    ).toEqual({
      outcome: 'COMPLETED',
      notes: 'Completed from the MAR: every dose due on this visit was given.',
    });
  });

  it('one refused, one given (the run 32 visit): Partial, naming the refusal', () => {
    expect(
      medicationPromptOutcomeFromMar(
        due,
        new Map([
          ['a', S.REFUSED],
          ['b', S.GIVEN],
        ]),
      ),
    ).toEqual({
      outcome: 'PARTIAL',
      notes:
        'Completed from the MAR: Paracetamol 500mg refused (reason on the MAR).',
    });
  });

  it('a dose not yet recorded, or only pending, leaves the task to the carer', () => {
    expect(
      medicationPromptOutcomeFromMar(due, new Map([['a', S.GIVEN]])),
    ).toBeNull();
    expect(
      medicationPromptOutcomeFromMar(
        due,
        new Map([
          ['a', S.GIVEN],
          ['b', S.PENDING],
        ]),
      ),
    ).toBeNull();
    expect(medicationPromptOutcomeFromMar([], new Map())).toBeNull();
  });

  it('is an admin setting, AUTO_FROM_MAR by default, per organisation or client', () => {
    const rule = carePolicyRule(MEDICATION_PROMPT_TASK_KEY);
    expect(rule).toBeDefined();
    expect(rule?.default).toBe('AUTO_FROM_MAR');
    expect(rule?.levels).toEqual(['ORGANISATION', 'SERVICE_USER']);
  });

  it('an auto-completed task is recognisable from its note; a carer note is not', () => {
    const auto = medicationPromptOutcomeFromMar(
      due,
      new Map([
        ['a', S.REFUSED],
        ['b', S.GIVEN],
      ]),
    );
    expect(isMarAutoCompletion(auto?.notes)).toBe(true);
    expect(isMarAutoCompletion('Abeeha gave the tablets with water')).toBe(
      false,
    );
    expect(isMarAutoCompletion(null)).toBe(false);
  });
});
