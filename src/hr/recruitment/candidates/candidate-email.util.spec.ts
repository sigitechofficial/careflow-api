import { buildChecksEmail, buildOfferEmail, buildRefereeRequestEmail, buildRejectionEmail, buildWelcomeEmail, formatOfferDate } from './candidate-email.util';

const base = {
  candidateFirstName: 'Sana',
  jobTitle: 'Care Assistant',
  organisation: 'Bright Care',
  organisationEmail: 'jobs@bright.example.com',
  organisationPhone: '01632 960000',
};

describe('candidate emails', () => {
  it('formats the offer start date as a plain date', () => {
    expect(formatOfferDate(new Date('2027-01-04T00:00:00.000Z'))).toBe('Monday 4 January 2027');
  });

  it('builds the conditional offer with its terms and conditions', () => {
    const m = buildOfferEmail({
      ...base,
      kind: 'OFFER',
      startDate: new Date('2027-01-04T00:00:00.000Z'),
      hoursPerWeek: '30',
      payRate: '£12.60 / hour',
    });
    expect(m.subject).toBe('Conditional job offer — Care Assistant');
    expect(m.text).toContain('Proposed start date: Monday 4 January 2027');
    expect(m.text).toContain('Hours per week: 30');
    expect(m.text).toContain('Pay: £12.60 / hour');
    expect(m.text).toContain('enhanced DBS check');
    expect(m.text).toContain('call 01632 960000 or email jobs@bright.example.com');
    expect(m.html).toContain('£12.60 / hour');
  });

  it('leaves out empty terms and says when the offer changed', () => {
    const m = buildOfferEmail({ ...base, kind: 'UPDATE', startDate: null, hoursPerWeek: ' ', payRate: null });
    expect(m.subject).toBe('Your job offer has been updated — Care Assistant');
    expect(m.text).not.toContain('Hours per week');
    expect(m.text).not.toContain('Pay:');
    expect(m.text).toContain('Role: Care Assistant');
  });

  it('words the rejection by how far the candidate got', () => {
    expect(buildRejectionEmail({ ...base, point: 'APPLICATION' }).text).toContain('not be taking your application further');
    expect(buildRejectionEmail({ ...base, point: 'INTERVIEW' }).text).toContain('attend an interview');
    const offer = buildRejectionEmail({ ...base, point: 'OFFER' });
    expect(offer.text).toContain('unable to continue with the offer');
    expect(offer.text).toContain('please call 01632 960000');
    expect(offer.subject).toBe('Your application for Care Assistant');
  });

  it('escapes HTML in names', () => {
    const m = buildRejectionEmail({ ...base, candidateFirstName: '<b>Al</b>', point: 'APPLICATION' });
    expect(m.html).toContain('&lt;b&gt;Al&lt;/b&gt;');
  });

  it('lists the checks the candidate needs after accepting, naming their referees', () => {
    const m = buildChecksEmail({
      ...base,
      startDate: new Date('2027-01-04T00:00:00.000Z'),
      items: ['PROOF_OF_ID', 'RIGHT_TO_WORK', 'DBS', 'REFERENCES', 'HEALTH_DECLARATION', 'DRIVING'],
      refereeNames: ['Jane Smith', 'Bob Lee'],
    });
    expect(m.subject).toBe('Next steps: your pre-employment checks — Care Assistant');
    expect(m.text).toContain('Thank you for accepting our offer for the role of Care Assistant with Bright Care.');
    expect(m.text).toContain('1. Proof of identity');
    expect(m.text).toContain('4. References: we will now contact the referees you gave us (Jane Smith and Bob Lee).');
    expect(m.text).toContain('6. Driving:');
    expect(m.text).not.toContain('Overseas police check');
    expect(m.text).toContain('Your proposed start date is Monday 4 January 2027.');
    expect(m.text).toContain('call 01632 960000 or email jobs@bright.example.com');
  });

  it('asks for two referees when none were given, and works without a start date', () => {
    const m = buildChecksEmail({ ...base, startDate: null, items: ['REFERENCES'], refereeNames: [] });
    expect(m.text).toContain('1. References: the names, email addresses and phone numbers of two referees');
    expect(m.text).toContain('We will confirm your start date once all the checks are complete.');
  });

  it('asks a referee for a reference about the candidate', () => {
    const m = buildRefereeRequestEmail({ ...base, refereeName: 'Jane Smith', candidateFullName: 'Sana Khan', relationship: 'Line manager' });
    expect(m.subject).toBe('Reference request for Sana Khan — Bright Care');
    expect(m.text).toContain('Hello Jane Smith,');
    expect(m.text).toContain('Sana Khan has been offered the role of Care Assistant with Bright Care');
    expect(m.text).toContain('They told us you are their: Line manager');
    expect(m.text).toContain('safeguarding concerns');
    expect(m.text).toContain('reply to this email or send it to jobs@bright.example.com');
    expect(m.text).toContain('please call 01632 960000');
  });

  it('leaves out what it does not know in a reference request', () => {
    const m = buildRefereeRequestEmail({ ...base, organisationEmail: null, organisationPhone: null, refereeName: 'Bob', candidateFullName: 'Sana Khan', relationship: null });
    expect(m.text).not.toContain('They told us you are their');
    expect(m.text).toContain('Please reply to this email with your answers');
    expect(m.text).not.toContain('please call');
  });

  it('welcomes a candidate cleared to start, with the staff message', () => {
    const m = buildWelcomeEmail({
      ...base,
      startDate: new Date('2027-01-04T00:00:00.000Z'),
      hoursPerWeek: '30',
      message: 'Come to the office at 9:30am.\n\nBring your bank details.',
    });
    expect(m.subject).toBe('Welcome to Bright Care — you are cleared to start');
    expect(m.text).toContain('you are cleared to start as Care Assistant with Bright Care');
    expect(m.text).toContain('Start date: Monday 4 January 2027');
    expect(m.text).toContain('Hours per week: 30');
    expect(m.text).toContain('Come to the office at 9:30am.\nBring your bank details.');
    expect(m.text).not.toContain('We will be in touch before your first day');
  });

  it('says we will be in touch when there is no message or start date', () => {
    const m = buildWelcomeEmail({ ...base, startDate: null, hoursPerWeek: null, message: '  ' });
    expect(m.text).toContain('We will be in touch before your first day');
    expect(m.text).toContain('We will be in touch to confirm your start date.');
    expect(m.text).not.toContain('Start date:');
  });
});
