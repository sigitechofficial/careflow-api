import { movedVisitTimes } from './scheduled-job-visit-times.util';

/** RT4 (run 25): moving a job moves its visits. */
const at = (hm: string) => new Date(`2026-12-10T${hm}:00.000Z`);

describe('movedVisitTimes (RT4)', () => {
  const previousJob = { start: at('13:00'), end: at('14:00') };

  it('a visit on the old job window takes the new window (13:00–14:00 → 13:05–14:05)', () => {
    expect(
      movedVisitTimes({ previousJob, nextJob: { start: at('13:05'), end: at('14:05') }, visit: previousJob }),
    ).toEqual({ start: at('13:05'), end: at('14:05') });
  });

  it('a new length on the job is the visit’s new length', () => {
    expect(
      movedVisitTimes({ previousJob, nextJob: { start: at('13:00'), end: at('14:30') }, visit: previousJob }),
    ).toEqual({ start: at('13:00'), end: at('14:30') });
  });

  it('a part of a longer job moves by the same amount and keeps its length', () => {
    expect(
      movedVisitTimes({
        previousJob,
        nextJob: { start: at('13:30'), end: at('14:30') },
        visit: { start: at('13:15'), end: at('13:45') },
      }),
    ).toEqual({ start: at('13:45'), end: at('14:15') });
  });

  it('no change to the job: nothing to move', () => {
    expect(movedVisitTimes({ previousJob, nextJob: previousJob, visit: previousJob })).toBeNull();
  });
});
