import { medicationSupportChangesFromAnswers, medicationSupportFlags } from './initial-assessment-medication-sync.util';

const questions = new Map([
  ['level', { metadata: { fieldKey: 'medicationSupportLevel' } }],
  ['by', { metadata: { fieldKey: 'medicationAdministeredBy' } }],
  ['storage', { metadata: { fieldKey: 'medicationStorageDetails' } }],
  ['notes', { metadata: { fieldKey: 'medicationSafetyNotes' } }],
  ['other', { metadata: { fieldKey: 'emarRequired' } }],
]);
const none = { textValue: null, selectedOptions: null };

describe('initial assessment → medication support profile', () => {
  it('maps the support level and who gives medicines to the Meds tab ticks', () => {
    expect(medicationSupportFlags('level_2b', 'care_staff')).toEqual({
      selfAdministersMedication: false,
      requiresPrompting: false,
      requiresSupervision: false,
      requiresCarerAdministration: true,
      familyMemberOrCarerSupportsMedication: false,
    });
    expect(medicationSupportFlags('level_1b', 'family')).toMatchObject({ requiresSupervision: true, familyMemberOrCarerSupportsMedication: true });
    expect(medicationSupportFlags('provided_by_others', null).familyMemberOrCarerSupportsMedication).toBe(true);
    expect(Object.values(medicationSupportFlags(null, null)).every(v => v === false)).toBe(true);
  });

  it('copies changed storage and safety notes', () => {
    const changes = medicationSupportChangesFromAnswers(
      questions,
      [
        { questionId: 'storage', textValue: '<p>Kitchen cupboard, locked</p>' },
        { questionId: 'notes', textValue: 'Same as before' },
        { questionId: 'other', selectedOptions: ['yes'] },
      ],
      new Map([['notes', { ...none, textValue: 'Same as before' }]]),
      () => null,
    );
    expect(changes).toEqual({ storageLocation: 'Kitchen cupboard, locked' });
  });

  it('recomputes the ticks from both answers when one changes', () => {
    const changes = medicationSupportChangesFromAnswers(
      questions,
      [{ questionId: 'by', selectedOptions: ['family'] }],
      new Map([['by', { ...none, selectedOptions: ['care_staff'] }]]),
      key => (key === 'medicationSupportLevel' ? 'level_1a' : null),
    );
    expect(changes.flags).toMatchObject({ requiresPrompting: true, familyMemberOrCarerSupportsMedication: true });
  });

  it('leaves the ticks alone when the answers are re-sent unchanged', () => {
    const changes = medicationSupportChangesFromAnswers(
      questions,
      [{ questionId: 'level', selectedOptions: ['level_2b'] }],
      new Map([['level', { ...none, selectedOptions: ['level_2b'] }]]),
      () => null,
    );
    expect(changes).toEqual({});
  });
});
