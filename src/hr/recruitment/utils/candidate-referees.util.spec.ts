import { parseReferees, parseRefereesInput, refereeSummary } from './candidate-referees.util';

const ref = (over: Record<string, unknown> = {}) => ({
  name: 'Jane Smith',
  relationship: 'Line manager',
  organisation: 'Acme Care',
  email: 'jane@acme.test',
  phone: '07700 900000',
  ...over,
});

describe('parseRefereesInput', () => {
  it('accepts two complete referees and tidies them', () => {
    const { referees, problems } = parseRefereesInput(
      JSON.stringify([ref({ email: ' Jane@Acme.test ' }), ref({ name: 'Bob', email: 'bob@x.test', organisation: '', phone: '' })]),
    );
    expect(problems).toEqual([]);
    expect(referees[0].email).toBe('jane@acme.test');
    expect(referees[1]).toEqual({ name: 'Bob', relationship: 'Line manager', organisation: null, email: 'bob@x.test', phone: null });
  });

  it('needs two referees with name, relationship and email', () => {
    const { problems } = parseRefereesInput(JSON.stringify([ref({ relationship: ' ', email: 'nope' })]));
    expect(problems).toEqual([
      'Referee 1: tell us how they know you.',
      'Referee 1: enter a valid email address.',
      'Referee 2: enter their name.',
      'Referee 2: tell us how they know you.',
      'Referee 2: enter a valid email address.',
    ]);
  });

  it('rejects missing or unreadable input and the same referee twice', () => {
    expect(parseRefereesInput(undefined).problems.length).toBeGreaterThan(0);
    expect(parseRefereesInput('{bad').problems).toEqual(['Your referees could not be read. Please try again.']);
    expect(parseRefereesInput(JSON.stringify([ref(), ref({ email: 'JANE@acme.test' })])).problems).toEqual([
      'Please give two different referees.',
    ]);
  });
});

describe('parseReferees / refereeSummary', () => {
  it('reads saved referees and ignores junk', () => {
    expect(parseReferees(null)).toEqual([]);
    expect(parseReferees([ref(), 'x', { name: '' }])).toHaveLength(1);
  });

  it('summarises a referee for the reference check', () => {
    expect(refereeSummary(parseReferees([ref()])[0])).toBe(
      'Jane Smith (Line manager, Acme Care) · jane@acme.test · 07700 900000',
    );
  });
});
