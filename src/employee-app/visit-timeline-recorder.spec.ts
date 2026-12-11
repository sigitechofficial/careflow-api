import { EcmExceptionKind, EcmExceptionLifecycle } from '@prisma/client';
import { EmployeeAppSosService } from './employee-app-sos.service';
import { EcmExceptionLifecycleService } from '../ecm/ecm-exception-lifecycle.service';
import {
  consentTimelineEvent,
  sosOfficeTimelineEvent,
  sosSentTimelineEvent,
} from './visit-timeline-events.util';
import { VisitTimelineService } from './visit-timeline.service';

describe('visit-log events for SOS and consent (RC12, X20)', () => {
  it('wording', () => {
    const at = new Date('2026-12-10T10:00:00Z');
    expect(
      sosSentTimelineEvent({
        scheduledJobId: 'j',
        exceptionId: 's1',
        employeeId: 'e',
        occurredAt: at,
        message: null,
        locationUnavailable: true,
      }),
    ).toMatchObject({
      title: 'SOS sent',
      detail: 'No message\nLocation not available',
      tone: 'danger',
      sourceId: 's1',
    });
    expect(
      sosOfficeTimelineEvent({
        scheduledJobId: 'j',
        exceptionId: 's1',
        step: 'acknowledged',
        byName: 'Abeeha Office',
        byUserId: 'u1',
        occurredAt: at,
      }),
    ).toMatchObject({
      title: 'SOS acknowledged by the office',
      sourceId: 's1:acknowledged',
      actorKind: 'office',
    });
    expect(
      consentTimelineEvent({
        scheduledJobId: 'j',
        scheduledVisitId: 'v',
        consentId: 'c1',
        employeeId: 'e',
        granted: false,
        reason: 'Asleep',
        occurredAt: at,
      }),
    ).toMatchObject({
      title: 'Consent to care declined',
      detail: 'Reason: Asleep',
      tone: 'danger',
    });
  });
});

describe('the recorder writes inside the caller transaction', () => {
  it('uses the transaction client and lets a failure reach the caller', async () => {
    const tx = {
      visitTimelineEvent: {
        findFirst: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockRejectedValue(new Error('db down')),
      },
    };
    const svc = new VisitTimelineService(
      {} as never,
      {
        getOperationalTimezone: () => Promise.resolve('Europe/London'),
      } as never,
    );
    const ev = sosSentTimelineEvent({
      scheduledJobId: 'j',
      exceptionId: 's1',
      employeeId: 'e',
      occurredAt: new Date(),
      message: 'help',
      locationUnavailable: false,
    });
    await expect(svc.record(ev, tx as never)).rejects.toThrow('db down');
    expect(tx.visitTimelineEvent.findFirst).toHaveBeenCalled();
  });
});

describe('SOS sent (X20)', () => {
  function build(recordFails = false) {
    const tx = {
      ecmException: {
        create: jest
          .fn()
          .mockResolvedValue({ id: 's1', context: {}, createdAt: new Date() }),
      },
    };
    const prisma = {
      employee: {
        findUnique: jest.fn().mockResolvedValue({
          personalDetail: { firstName: 'Abeeha', lastName: 'Carer' },
        }),
      },
      scheduledJob: {
        findFirst: jest.fn().mockResolvedValue({ ecmEvaluation: null }),
      },
      $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const audit = { append: jest.fn().mockResolvedValue(undefined) };
    const alerts = { applySlaAndAlert: jest.fn().mockResolvedValue(undefined) };
    const timeline = {
      timeZone: jest.fn().mockResolvedValue('Europe/London'),
      record: recordFails
        ? jest.fn().mockRejectedValue(new Error('no log'))
        : jest.fn().mockResolvedValue({}),
    };
    const svc = new EmployeeAppSosService(
      prisma as never,
      audit as never,
      alerts as never,
      undefined,
      timeline as never,
    );
    return { svc, tx, alerts, timeline };
  }

  it('is written to the visit log in the same transaction as the alert', async () => {
    const { svc, tx, timeline, alerts } = build();
    await svc.send('e1', 'job1', {
      message: 'Fall',
      latitude: 51.5,
      longitude: -0.1,
    });
    const [[event, client]] = timeline.record.mock.calls as [
      [{ title: string; sourceId: string }, unknown],
    ];
    expect(client).toBe(tx);
    expect(event).toMatchObject({ title: 'SOS sent', sourceId: 's1' });
    expect(alerts.applySlaAndAlert).toHaveBeenCalled();
  });

  it('if the log entry cannot be written, the SOS is not saved and the app gets an error to retry', async () => {
    const { svc, alerts } = build(true);
    await expect(svc.send('e1', 'job1', { message: 'Fall' })).rejects.toThrow(
      'no log',
    );
    expect(alerts.applySlaAndAlert).not.toHaveBeenCalled();
  });
});

describe('SOS acknowledged by the office (X20)', () => {
  function build(kind: EcmExceptionKind) {
    const row = {
      id: 's1',
      scheduledJobId: 'job1',
      kind,
      resolutionNote: null,
    };
    const tx = {
      ecmException: {
        findUnique: jest.fn().mockResolvedValue({ kind }),
        update: jest.fn().mockResolvedValue(row),
      },
    };
    const prisma = {
      ecmException: {
        findUnique: jest.fn((args: { select: Record<string, boolean> }) =>
          Promise.resolve(
            args.select.kind
              ? { kind }
              : { acknowledgedAt: null, firstActionAt: null },
          ),
        ),
        update: jest.fn().mockResolvedValue(row),
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({
          firstName: 'Abeeha',
          lastName: 'Office',
          email: null,
        }),
      },
      $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const timeline = { record: jest.fn().mockResolvedValue({}) };
    const svc = new EcmExceptionLifecycleService(
      prisma as never,
      undefined,
      undefined,
      timeline as never,
    );
    return { svc, tx, timeline, prisma };
  }

  it('goes into the visit log with the state change, naming who acknowledged it', async () => {
    const { svc, tx, timeline } = build(EcmExceptionKind.CARER_SOS);
    await svc.transition('s1', EcmExceptionLifecycle.ACKNOWLEDGED, {
      userId: 'u1',
    });
    const [[event, client]] = timeline.record.mock.calls as [
      [{ title: string; detail: string }, unknown],
    ];
    expect(client).toBe(tx);
    expect(event).toMatchObject({
      title: 'SOS acknowledged by the office',
      detail: 'By Abeeha Office',
    });
  });

  it('other alerts are not put in the visit log', async () => {
    const { svc, timeline, prisma } = build(EcmExceptionKind.LATE_ARRIVAL);
    await svc.transition('s1', EcmExceptionLifecycle.ACKNOWLEDGED, {
      userId: 'u1',
    });
    expect(timeline.record).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
