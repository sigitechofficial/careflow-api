import { domCareChangesFromAnswers, domCareTargetForQuestion } from './initial-assessment-dom-care-sync.util';

const questions = new Map([
  ['care', { metadata: { fieldKey: 'careInstructions', prefillKey: 'careInstructions' }, questionText: 'Care instructions for staff' }],
  ['carers', { metadata: { prefillKey: 'plannedCarers' }, questionText: 'Planned number of carers' }],
  ['access', { metadata: { prefillKey: 'accessInstruction', syncKey: 'accessInstructions' }, questionText: 'Access instructions for staff' }],
  ['gender', { metadata: { specRef: '1.6' }, questionText: 'Staff gender preference for personal care' }],
  ['accom', { metadata: { fieldKey: 'accommodationType' }, questionText: 'Type of living accommodation' }],
  ['other', { metadata: { fieldKey: 'livesAlone' }, questionText: 'Does the client live alone?' }],
]);

const none = { textValue: null, numberValue: null, selectedOptions: null };

describe('initial assessment → DOM Care sync', () => {
  it('links the DOM Care questions', () => {
    expect([...questions.values()].map(domCareTargetForQuestion)).toEqual([
      'careInstructions',
      'numberOfCarers',
      'accessInstructions',
      'staffGenderPreference',
      'accommodationType',
      null,
    ]);
  });

  it('copies changed answers', () => {
    const changes = domCareChangesFromAnswers(
      questions,
      [
        { questionId: 'care', textValue: '<p>Use the hoist</p>' },
        { questionId: 'carers', numberValue: 2 },
        { questionId: 'access', textValue: 'Back door' },
        { questionId: 'gender', selectedOptions: ['female'] },
        { questionId: 'accom', selectedOptions: ['private_flat', 'other'] },
        { questionId: 'other', booleanValue: true } as never,
      ],
      new Map(),
    );
    expect(changes).toEqual({
      domCare: {
        careInstructions: 'Use the hoist',
        numberOfCarers: 2,
        staffGenderPreference: 'female',
        accommodationType: ['private_flat', 'other'],
      },
      accessInstructions: 'Back door',
    });
  });

  it('skips answers re-sent unchanged', () => {
    const stored = new Map([
      ['care', { ...none, textValue: '<p>Use the hoist</p>' }],
      ['carers', { ...none, numberValue: 2 }],
      ['gender', { ...none, selectedOptions: ['female'] }],
    ]);
    const changes = domCareChangesFromAnswers(
      questions,
      [
        { questionId: 'care', textValue: '<p>Use the hoist</p>' },
        { questionId: 'carers', numberValue: 2 },
        { questionId: 'gender', selectedOptions: ['female'] },
      ],
      stored,
    );
    expect(changes).toEqual({ domCare: {} });
  });

  it('stores "No preference" and an emptied accommodation as empty', () => {
    const stored = new Map([['accom', { ...none, selectedOptions: ['private_flat'] }]]);
    const changes = domCareChangesFromAnswers(
      questions,
      [
        { questionId: 'gender', selectedOptions: ['no_preference'] },
        { questionId: 'accom', selectedOptions: [] },
        { questionId: 'carers', numberValue: 0 },
      ],
      stored,
    );
    expect(changes.domCare).toEqual({ staffGenderPreference: null, accommodationType: null });
  });
});
