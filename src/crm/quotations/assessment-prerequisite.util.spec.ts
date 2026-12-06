import { assessmentPrerequisite } from './assessment-prerequisite.util';

const NOW = new Date('2026-12-06T12:00:00Z');
const past = new Date('2026-12-05T10:00:00Z');
const future = new Date('2026-12-08T10:00:00Z');

describe('RP-09 assessment counts as done only from the initial assessment status', () => {
  it('a booked visit whose time has passed is not done, and asks for the outcome', () => {
    expect(assessmentPrerequisite({ assessmentAt: past, assessmentOutcome: null }, null, NOW)).toEqual({
      done: false,
      detail: 'Assessment visit date passed · record the outcome',
    });
  });

  it('attended is still not done until the initial assessment is submitted; a no-show asks for a new booking', () => {
    expect(assessmentPrerequisite({ assessmentAt: past, assessmentOutcome: 'ATTENDED' }, null, NOW)).toEqual({
      done: false,
      detail: 'Assessment visit attended · submit the initial assessment',
    });
    expect(assessmentPrerequisite({ assessmentAt: past, assessmentOutcome: 'NO_SHOW' }, 'DRAFT', NOW).detail).toBe(
      'Assessment visit did not happen · book it again',
    );
    expect(assessmentPrerequisite({ assessmentAt: past, assessmentOutcome: 'ATTENDED' }, 'IN_PROGRESS', NOW)).toEqual({
      done: false,
      detail: 'Initial assessment in progress, not yet submitted',
    });
  });

  it('submitted or reviewed initial assessment is done, whatever the booking says', () => {
    expect(assessmentPrerequisite({ assessmentAt: null, assessmentOutcome: null }, 'SUBMITTED', NOW).done).toBe(true);
    expect(assessmentPrerequisite({ assessmentAt: past, assessmentOutcome: 'NO_SHOW' }, 'REVIEWED', NOW)).toEqual({
      done: true,
      detail: 'Initial assessment reviewed',
    });
  });

  it('booked in the future, or not booked', () => {
    expect(assessmentPrerequisite({ assessmentAt: future, assessmentOutcome: null }, null, NOW).detail).toBe('Assessment booked, not yet carried out');
    expect(assessmentPrerequisite({ assessmentAt: null, assessmentOutcome: null }, null, NOW).detail).toBe('No assessment booked');
  });
});
