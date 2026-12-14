import { buildIncidentReviewFlagNotification, incidentSnippet } from './incident-review-flag-notification.util';

const base = {
  referenceNumber: 'INC-2026-0042',
  categoryLabel: 'Fall',
  severityLabel: 'High',
  occurredAtLabel: '28/09/2026 at 14:00',
  personName: 'Harry Max',
  reviewerName: 'Sarah Khan',
};

describe('buildIncidentReviewFlagNotification', () => {
  it('names the person once (title) and notes when escalation is also required', () => {
    expect(
      buildIncidentReviewFlagNotification({ ...base, safeguardingConcern: true, escalationRequired: true }),
    ).toEqual({
      title: 'Safeguarding concern — Harry Max',
      message: 'INC-2026-0042 · Fall (High) on 28/09/2026 at 14:00. Flagged during review by Sarah Khan. Escalation also required.',
    });
  });

  it('uses the escalation title when only escalation is flagged', () => {
    const out = buildIncidentReviewFlagNotification({ ...base, safeguardingConcern: false, escalationRequired: true });
    expect(out.title).toBe('Escalation required — Harry Max');
    expect(out.message).not.toContain('also required');
  });

  it('never names the person on a confidential incident (same rule as the new-incident alert)', () => {
    const out = buildIncidentReviewFlagNotification({ ...base, confidential: true, safeguardingConcern: true, escalationRequired: false });
    expect(out.title).toBe('Safeguarding concern — INC-2026-0042');
    expect(out.message).not.toContain('Harry');
  });

  it('falls back to the reference number when no person is linked', () => {
    expect(
      buildIncidentReviewFlagNotification({ referenceNumber: 'INC-2026-0042', safeguardingConcern: true, escalationRequired: false }),
    ).toEqual({ title: 'Safeguarding concern — INC-2026-0042', message: 'INC-2026-0042 · Incident. Flagged during review.' });
  });
});

describe('incidentSnippet', () => {
  it('cuts at a word, with an ellipsis', () => {
    const long = 'The carer found the client on the floor of the kitchen and called the ambulance straight away';
    const out = incidentSnippet(long, 40);
    expect(out.endsWith('…')).toBe(true);
    expect(out.length).toBeLessThanOrEqual(40);
    expect(out).toBe('The carer found the client on the floor…');
  });
});
