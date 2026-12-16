import {
  carersText,
  clientDisplayName,
  ecmAlertBody,
  ecmAlertTitle,
  lateStartBody,
  safeguardingMissedBody,
  safeguardingMissedTitle,
  visitAlertHref,
} from './visit-alert-text.util';
import { ecmKindLabel, humaniseCode } from './notification-kinds';

const display = { timeZone: 'Europe/London', dateFormat: 'DD_MM_YYYY' } as const;

/** The visit from the reported case: Q2 — Margaret, Amina Yusuf, 7 Dec 17:00–18:00. */
const visit = {
  scheduledJobId: '8faf26bb-f9bc-4c08-96c8-658d0332b9c6',
  clientName: 'Margaret Okafor-Test',
  plannedStart: new Date('2026-12-07T17:00:00Z'),
  plannedEnd: new Date('2026-12-07T18:00:00Z'),
  carerNames: ['Amina Yusuf'],
  visitRef: 'VIS-L09-20261207-0002',
};

/** Words that must never reach staff in an alert. */
function expectClean(text: string) {
  expect(text).not.toMatch(/Q\d\s—/); // internal slot name
  expect(text).not.toMatch(/\b[A-Z]+_[A-Z_]+\b/); // enum codes
  expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/); // uuids
}

describe('visit alert text', () => {
  it('the reported missed-visit alert: event and client once in the title, specifics in the body', () => {
    const title = ecmAlertTitle('POTENTIAL_MISSED', visit);
    const body = ecmAlertBody({ kind: 'POTENTIAL_MISSED', visit, display });
    expect(title).toBe('Potential missed visit — Margaret Okafor-Test');
    expect(body).toBe('No check-in yet. Planned 07/12/2026, 17:00–18:00. Carer: Amina Yusuf. Visit VIS-L09-20261207-0002.');
    expect(body).not.toContain('Margaret');
    expect(body).not.toContain('Potential missed visit');
    expectClean(title);
    expectClean(body);
  });

  it('office-recorded attendance says who recorded it, not "Admin completed visit"', () => {
    const title = ecmAlertTitle('MANUAL_ATTENDANCE', visit);
    const body = ecmAlertBody({ kind: 'MANUAL_ATTENDANCE', visit, display, carerName: 'Amina Yusuf', recordedByName: 'Sam Office' });
    expect(title).toBe('Attendance recorded by the office — Margaret Okafor-Test');
    expect(body).toBe('Sam Office recorded the attendance for Amina Yusuf. Planned 07/12/2026, 17:00–18:00. Visit VIS-L09-20261207-0002.');
  });

  it('late arrival states the minutes and the plan', () => {
    expect(ecmAlertBody({ kind: 'LATE_ARRIVAL', visit, display, carerName: 'Amina Yusuf', startVarianceMinutes: 25 })).toBe(
      'Amina Yusuf checked in 25 min late. Planned 07/12/2026, 17:00–18:00. Visit VIS-L09-20261207-0002.',
    );
  });

  it('SOS names the carer in the body and the client in the title', () => {
    expect(ecmAlertTitle('CARER_SOS', visit)).toBe('Carer SOS — Margaret Okafor-Test');
    expect(ecmAlertBody({ kind: 'CARER_SOS', visit, display, carerName: 'Amina Yusuf', carerNote: 'Need help' })).toBe(
      'Raised by Amina Yusuf. Message: "Need help". Planned 07/12/2026, 17:00–18:00. Visit VIS-L09-20261207-0002.',
    );
  });

  it('says when nobody is allocated instead of leaving the carer out', () => {
    const body = ecmAlertBody({ kind: 'POTENTIAL_MISSED', visit: { ...visit, carerNames: [], visitRef: null }, display });
    expect(body).toBe('No check-in yet. Planned 07/12/2026, 17:00–18:00. No carer allocated.');
  });

  it('late start uses an absolute time, so it never goes stale', () => {
    const body = lateStartBody(visit, display, new Date('2026-12-07T17:20:00Z'));
    expect(body).toBe('No check-in by 17:20. Planned 07/12/2026, 17:00–18:00. Carer: Amina Yusuf. Visit VIS-L09-20261207-0002.');
    expectClean(body);
  });

  it('safeguarding says "missed" only when the visit is missed', () => {
    expect(safeguardingMissedTitle(visit, 'NOT_CHECKED_IN')).toBe(
      'Visit not checked in: safeguarding decision needed — Margaret Okafor-Test',
    );
    expect(safeguardingMissedTitle(visit, 'ECM_CONFIRMED')).toBe('Missed visit: safeguarding decision needed — Margaret Okafor-Test');
    const body = safeguardingMissedBody(visit, display, 'NOT_CHECKED_IN');
    expect(body).toContain('The planned time has passed with no check-in.');
    expect(body).not.toContain('Margaret');
    expectClean(body);
  });

  it('an unallocated visit is "not covered", with no carer to blame or ask (SG-4)', () => {
    expect(safeguardingMissedTitle(visit, 'NOT_ALLOCATED')).toBe('Visit not covered: safeguarding decision needed — Margaret Okafor-Test');
    const body = safeguardingMissedBody({ ...visit, carerNames: [] }, display, 'NOT_ALLOCATED');
    expect(body).toContain('No carer was allocated, so the visit was not covered.');
    expect(body).not.toContain('check-in');
    expectClean(body);
  });

  it('opens the visit on its own day, not "today"', () => {
    expect(visitAlertHref(visit, display)).toBe(
      '/ecm/live?tab=exceptions&period=custom&from=2026-12-07&to=2026-12-07&jobId=8faf26bb-f9bc-4c08-96c8-658d0332b9c6',
    );
  });

  it('shows the preferred name only when it differs from the first name', () => {
    expect(clientDisplayName({ firstName: 'Margaret', lastName: 'Okafor-Test', preferredName: 'Margaret' })).toBe('Margaret Okafor-Test');
    expect(clientDisplayName({ firstName: 'Winifred', lastName: 'AgentD-Test', preferredName: 'Winnie' })).toBe(
      'Winifred AgentD-Test (Winnie)',
    );
  });

  it('lists carers once each', () => {
    expect(carersText(['Amina Yusuf', 'Liam Walsh', 'Amina Yusuf'])).toBe('Carers: Amina Yusuf & Liam Walsh');
    expect(carersText([])).toBe('No carer allocated');
  });

  it('never shows a raw kind or code', () => {
    expect(ecmKindLabel('POTENTIAL_MISSED')).toBe('Potential missed visit');
    expect(ecmKindLabel('SOMETHING_NEW')).toBe('Something new');
    // A configured reason code reads as its label; an unknown code is turned into words.
    expect(humaniseCode('SOS_UNABLE_TO_CONTACT')).toBe('Unable to contact');
    expect(humaniseCode('SOS_NEW_OUTCOME')).toBe('SOS new outcome');
    expect(humaniseCode('Already words')).toBe('Already words');
  });
});
