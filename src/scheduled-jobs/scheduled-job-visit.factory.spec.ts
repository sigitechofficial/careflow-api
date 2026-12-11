import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, sep } from 'path';
import { createScheduledJobWithVisits } from './scheduled-job-visit.factory';

const SRC_ROOT = join(__dirname, '..');

/**
 * Files allowed to call `scheduledJob.create` directly. Each one writes the job's
 * visit rows in the same transaction (checked by hand when the file was added here):
 * - the factory itself;
 * - the visit-plan generator and date changes, whose visits carry plan-slot fields.
 * Any other job creation goes through `createScheduledJobWithVisits` (W1).
 */
const DIRECT_JOB_CREATE_ALLOWED = new Set([
  'scheduled-jobs/scheduled-job-visit.factory.ts',
  'service-user-visit-plans/service-user-visit-plans.service.ts',
  'service-user-visit-plans/visit-plan-date-changes.service.ts',
]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return name.endsWith('.ts') && !name.endsWith('.spec.ts') ? [full] : [];
  });
}

describe('scheduled job ↔ visit invariant (W1)', () => {
  it('only allowed files create scheduled jobs directly', () => {
    const offenders = sourceFiles(SRC_ROOT)
      .filter((file) =>
        /\.scheduledJob\s*\.\s*create(Many)?\s*\(/.test(
          readFileSync(file, 'utf8'),
        ),
      )
      .map((file) => relative(SRC_ROOT, file).split(sep).join('/'))
      .filter((file) => !DIRECT_JOB_CREATE_ALLOWED.has(file));
    expect(offenders).toEqual([]);
  });
});

describe('createScheduledJobWithVisits', () => {
  function tx() {
    return {
      scheduledJob: {
        create: jest.fn().mockResolvedValue({
          id: 'job-1',
          jobName: 'Morning call',
          serviceUserId: 'su-1',
          scheduledStartDateTime: new Date('2026-12-10T08:00:00Z'),
          scheduledEndDateTime: new Date('2026-12-10T08:30:00Z'),
          requiredCarers: 2,
        }),
      },
      scheduledVisit: {
        create: jest
          .fn()
          .mockImplementation(({ data }: { data: Record<string, unknown> }) =>
            Promise.resolve({ id: `visit-${String(data.visitName)}`, ...data }),
          ),
      },
    };
  }

  it('writes one primary visit that mirrors the job when no visits are given', async () => {
    const t = tx();
    const audit = { logAudit: jest.fn() };
    const { visits } = await createScheduledJobWithVisits(t as never, {
      data: {} as never,
      auditContext: { audit, userId: 'user-1' },
    });
    expect(visits).toHaveLength(1);
    expect(t.scheduledVisit.create.mock.calls[0][0].data).toEqual({
      scheduledJobId: 'job-1',
      serviceUserId: 'su-1',
      visitName: 'Morning call',
      scheduledStartDateTime: new Date('2026-12-10T08:00:00Z'),
      scheduledEndDateTime: new Date('2026-12-10T08:30:00Z'),
      status: 'PLANNED',
      requiredCarers: 2,
      notes: null,
      createdById: 'user-1',
    });
    // One audit row for the job and one for the visit.
    expect(audit.logAudit).toHaveBeenCalledTimes(2);
  });

  it('writes every given visit, in order, with the audit source', async () => {
    const t = tx();
    const audit = { logAudit: jest.fn() };
    const { visits } = await createScheduledJobWithVisits(t as never, {
      data: {} as never,
      visits: [
        {
          visitName: 'A',
          scheduledStartDateTime: new Date('2026-12-10T08:00:00Z'),
          scheduledEndDateTime: null,
        },
        {
          visitName: 'B',
          scheduledStartDateTime: new Date('2026-12-10T09:00:00Z'),
          scheduledEndDateTime: null,
          requiredCarers: 1,
        },
      ],
      auditContext: { audit, userId: 'user-1', source: 'schedule_build' },
    });
    expect(visits.map((v) => v.id)).toEqual(['visit-A', 'visit-B']);
    expect(t.scheduledVisit.create.mock.calls[1][0].data.requiredCarers).toBe(
      1,
    );
    expect(
      audit.logAudit.mock.calls.every(
        ([arg]) => arg.metadata?.source === 'schedule_build',
      ),
    ).toBe(true);
  });
});
