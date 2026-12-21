import { TomorrowScheduleEmailJob } from './tomorrow-schedule-email.job';

describe('tomorrow’s visits by email (SET-2)', () => {
  const visit = (employeeId: string, email: string | null, start: string, end: string) => ({
    employeeId,
    scheduledStartDateTime: null,
    scheduledEndDateTime: null,
    durationMinutes: null,
    employee: { personalDetail: { firstName: 'Abeeha', email } },
    scheduledJob: {
      scheduledStartDateTime: new Date(start),
      scheduledEndDateTime: new Date(end),
      estimatedDurationMinutes: null,
      serviceUser: { firstName: 'Mary', lastName: 'Jones', preferredName: null },
    },
  });
  const build = (on: boolean, rows: object[]) => {
    const send = jest.fn().mockResolvedValue(undefined);
    const findMany = jest.fn().mockResolvedValue(rows);
    const prisma = {
      organisationGeneralSettings: { findFirst: async () => ({ domEmailTomorrowsSchedule: on, timezone: 'Europe/London' }) },
      jobAllocation: { findMany },
    };
    return { job: new TomorrowScheduleEmailJob(prisma as never, { send } as never), send, findMany };
  };
  const at18InSummer = new Date('2026-07-14T17:55:00Z');

  it('sends nothing when off, or outside the 18:00 hour', async () => {
    const off = build(false, []);
    await off.job.run(at18InSummer);
    const early = build(true, []);
    await early.job.run(new Date('2026-07-14T18:55:00Z'));
    expect(off.findMany).not.toHaveBeenCalled();
    expect(early.findMany).not.toHaveBeenCalled();
  });

  it('sends each carer one email in time order, in local time, without full names', async () => {
    const { job, send } = build(true, [
      visit('e1', 'a@test.local', '2026-07-15T16:00:00Z', '2026-07-15T17:00:00Z'),
      visit('e1', 'a@test.local', '2026-07-15T07:00:00Z', '2026-07-15T07:30:00Z'),
      visit('e2', null, '2026-07-15T07:00:00Z', '2026-07-15T07:30:00Z'),
    ]);
    const result = await job.run(at18InSummer);
    expect(send).toHaveBeenCalledTimes(1);
    const mail = send.mock.calls[0][0];
    expect(mail.to).toBe('a@test.local');
    expect(mail.subject).toContain('2 visits');
    expect(mail.text.indexOf('08:00 to 08:30  Mary J.')).toBeLessThan(mail.text.indexOf('17:00 to 18:00  Mary J.'));
    expect(mail.text).not.toContain('Jones');
    expect(JSON.stringify(result)).toContain('"noEmail":1');
  });
});
