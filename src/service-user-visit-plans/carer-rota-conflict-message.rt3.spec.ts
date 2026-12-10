import {
  CARER_ROTA_CONFLICT_MESSAGE,
  carerRotaConflictMessage,
  carerRotaConflictOf,
} from './visit-carer-rota-conflict.util';

/** RT3 (run 23): the refusal names the visit in the way, when, and why. */
describe('carer rota conflict message (RT3)', () => {
  const visit = {
    scheduledJobId: 'e6e4453d-0000-4000-8000-000000000001',
    jobName: 'Evening — Harry',
    start: new Date('2026-12-09T18:00:00Z'),
    end: new Date('2026-12-09T18:30:00Z'),
  };

  it('a visit still clocked in says so and how to fix it', () => {
    expect(carerRotaConflictMessage({ ...visit, basis: 'IN_PROGRESS' }, 'Europe/London')).toBe(
      'This carer is still clocked in to Evening — Harry (since 9 Dec, 18:00). Clock them out of that visit first, or choose another carer.',
    );
  });

  it('a booked visit gives its day and times in the organisation zone', () => {
    const summer = { ...visit, start: new Date('2026-07-09T07:00:00Z'), end: new Date('2026-07-09T07:30:00Z') };
    expect(carerRotaConflictMessage({ ...summer, basis: 'PLANNED' }, 'Europe/London')).toBe(
      'This carer already has Evening — Harry at 9 Jul, 08:00–08:30. Choose another time or carer.',
    );
  });

  it('the structured conflict carries the job id for a link', () => {
    expect(carerRotaConflictOf({ ...visit, basis: 'IN_PROGRESS' })).toEqual({
      scheduledJobId: visit.scheduledJobId,
      jobName: 'Evening — Harry',
      start: '2026-12-09T18:00:00.000Z',
      end: '2026-12-09T18:30:00.000Z',
      basis: 'IN_PROGRESS',
      stillClockedIn: true,
    });
  });

  it('the generic message is good English', () => {
    expect(CARER_ROTA_CONFLICT_MESSAGE).toBe('This carer already has a visit at that time. Choose another time or carer.');
  });
});
