import { ScheduledJobStatus } from '@prisma/client';
import { suVisitBucketWhere } from './su-visit-buckets.util';

const NOW = new Date('2026-12-02T12:00:00Z');

describe('suVisitBucketWhere', () => {
  it('all has no extra filter', () => {
    expect(suVisitBucketWhere('all', NOW)).toEqual({});
  });

  it('upcoming leaves out cancelled, called off, missed and done visits', () => {
    const w = suVisitBucketWhere('upcoming', NOW);
    expect(w.scheduledStartDateTime).toEqual({ gt: NOW });
    const notIn = (w.status as { notIn: ScheduledJobStatus[] }).notIn;
    expect(notIn).toEqual(
      expect.arrayContaining([
        ScheduledJobStatus.CANCELLED,
        ScheduledJobStatus.CALLED_OFF,
        ScheduledJobStatus.MISSED,
        ScheduledJobStatus.COMPLETED,
        ScheduledJobStatus.IN_PROGRESS,
      ]),
    );
  });

  it('past = time passed and not completed or in progress (cancelled and missed count)', () => {
    const w = suVisitBucketWhere('past', NOW);
    expect(w.scheduledStartDateTime).toEqual({ lte: NOW });
    const notIn = (w.status as { notIn: ScheduledJobStatus[] }).notIn;
    expect(notIn).toContain(ScheduledJobStatus.COMPLETED);
    expect(notIn).toContain(ScheduledJobStatus.IN_PROGRESS);
    expect(notIn).not.toContain(ScheduledJobStatus.CANCELLED);
    expect(notIn).not.toContain(ScheduledJobStatus.MISSED);
  });

  it('completed and in progress by job status', () => {
    expect(suVisitBucketWhere('completed', NOW)).toEqual({
      status: { in: [ScheduledJobStatus.COMPLETED, ScheduledJobStatus.PARTIALLY_COMPLETED] },
    });
    expect(suVisitBucketWhere('inProgress', NOW)).toEqual({ status: ScheduledJobStatus.IN_PROGRESS });
  });
});
