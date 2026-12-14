import { VisitTimelineService } from './visit-timeline.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { OrganisationGeneralSettingsService } from '../organisation-general-settings/organisation-general-settings.service';

describe('VisitTimelineService', () => {
  const upsert = jest.fn();
  const findMany = jest.fn();
  const findFirst = jest.fn();
  const findObservations = jest.fn();
  const prisma = {
    visitTimelineEvent: { upsert, findMany, findFirst },
    serviceUserObservation: { findMany: findObservations },
  } as unknown as PrismaService;
  const orgSettings = {
    getOperationalTimezone: jest.fn().mockResolvedValue('UTC'),
  } as unknown as OrganisationGeneralSettingsService;

  const service = new VisitTimelineService(prisma, orgSettings);

  beforeEach(() => {
    upsert.mockReset();
    findMany.mockReset();
    findFirst.mockReset();
    findFirst.mockResolvedValue(null);
    findObservations.mockReset();
    findObservations.mockResolvedValue([]);
    (orgSettings.getOperationalTimezone as jest.Mock).mockResolvedValue('UTC');
  });

  it('upserts on write and returns API item', async () => {
    upsert.mockResolvedValue({
      id: 'tl-clock',
      eventType: 'clock_in',
      occurredAt: new Date('2026-08-06T05:02:00.000Z'),
      timeLabel: '05:02',
      title: 'Clocked in',
      detail: 'GPS confirmed',
      tone: 'primary',
      sourceType: 'check_in',
      sourceId: 'check_in',
      logEntryId: null,
      isDraft: false,
    });

    const item = await service.upsertEvent({
      scheduledJobId: 'job-1',
      eventType: 'clock_in',
      sourceType: 'check_in',
      sourceId: 'check_in',
      title: 'Clocked in',
      detail: 'GPS confirmed',
      tone: 'primary',
      occurredAt: new Date('2026-08-06T05:02:00.000Z'),
    });

    expect(upsert).toHaveBeenCalledTimes(1);
    // JRY-183: keyed among the current delivery only (rows superseded by a reset are never overwritten)
    expect(findFirst.mock.calls[0][0].where).toEqual({
      scheduledJobId: 'job-1',
      sourceType: 'check_in',
      sourceId: 'check_in',
      eventType: 'clock_in',
      supersededByResetId: null,
    });
    expect(item?.title).toBe('Clocked in');
    expect(item?.time).toBe('05:02');
  });

  it('idempotent retry updates the current row (no duplicate insert path)', async () => {
    findFirst.mockResolvedValue({ id: 'tl-note' });
    upsert.mockResolvedValue({
      id: 'tl-note',
      eventType: 'visit_note',
      occurredAt: new Date('2026-08-06T10:00:00.000Z'),
      timeLabel: '10:00',
      title: 'Visit note',
      detail: 'Updated body',
      tone: 'ink',
      sourceType: 'log_note',
      sourceId: 'visit_note',
      logEntryId: 'n2',
      isDraft: false,
    });

    await service.upsertEvent({
      scheduledJobId: 'job-1',
      eventType: 'visit_note',
      sourceType: 'log_note',
      sourceId: 'visit_note',
      title: 'Visit note',
      detail: 'First',
      tone: 'ink',
      occurredAt: new Date('2026-08-06T09:00:00.000Z'),
      logEntryId: 'n1',
    });
    await service.upsertEvent({
      scheduledJobId: 'job-1',
      eventType: 'visit_note',
      sourceType: 'log_note',
      sourceId: 'visit_note',
      title: 'Visit note',
      detail: 'Updated body',
      tone: 'ink',
      occurredAt: new Date('2026-08-06T10:00:00.000Z'),
      logEntryId: 'n2',
    });

    expect(upsert).toHaveBeenCalledTimes(2);
    const keys = upsert.mock.calls.map((c) => c[0].where);
    expect(keys).toEqual([{ id: 'tl-note' }, { id: 'tl-note' }]);
  });

  it('JRY-183: the office history lists superseded rows, marked; the carer app does not', async () => {
    findMany.mockResolvedValue([
      {
        id: 'tl-old',
        eventType: 'clock_in',
        occurredAt: new Date('2026-08-06T10:02:00.000Z'),
        timeLabel: '10:02',
        title: 'Clocked in',
        detail: null,
        tone: 'primary',
        sourceType: 'check_in',
        sourceId: 'check_in',
        logEntryId: null,
        isDraft: false,
        supersededByResetId: 'reset-1',
        supersededAt: new Date('2026-08-06T11:00:00.000Z'),
      },
    ]);
    const items = await service.listForJob('job-1', { includeSuperseded: true });
    expect(findMany.mock.calls[0][0].where).toEqual({ scheduledJobId: 'job-1', isDraft: false });
    expect(items[0].superseded).toEqual({ resetId: 'reset-1', at: '2026-08-06T11:00:00.000Z' });
  });

  it('listForJob excludes drafts and returns ascending order', async () => {
    findMany.mockResolvedValue([
      {
        id: 'tl-2',
        eventType: 'task',
        occurredAt: new Date('2026-08-06T10:20:00.000Z'),
        timeLabel: '10:20',
        title: 'Personal care',
        detail: 'Completed',
        tone: 'success',
        sourceType: 'task',
        sourceId: 'task_456',
        logEntryId: null,
        isDraft: false,
      },
      {
        id: 'tl-1',
        eventType: 'clock_in',
        occurredAt: new Date('2026-08-06T10:02:00.000Z'),
        timeLabel: '10:02',
        title: 'Clocked in',
        detail: 'GPS confirmed',
        tone: 'primary',
        sourceType: 'check_in',
        sourceId: 'check_in',
        logEntryId: null,
        isDraft: false,
      },
    ]);

    const items = await service.listForJob('job-1');
    expect(findMany).toHaveBeenCalledWith({
      where: { scheduledJobId: 'job-1', isDraft: false, supersededByResetId: null },
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    });
    expect(items.map((i) => i.id)).toEqual(['tl-1', 'tl-2']);
    expect(items[0].type).toBe('clock_in');
  });

  it('returns empty timeline when no events', async () => {
    findMany.mockResolvedValue([]);
    await expect(service.listForJob('job-fresh')).resolves.toEqual([]);
  });

  it('rewrites blood-pressure observation detail from stored systolic/diastolic', async () => {
    findMany.mockResolvedValue([
      {
        id: 'tl-bp',
        eventType: 'observation',
        occurredAt: new Date('2026-09-16T10:24:00.000Z'),
        timeLabel: '10:24',
        title: 'Blood pressure',
        detail: '95',
        tone: 'danger',
        sourceType: 'observation',
        sourceId: 'obs-bp-1',
        logEntryId: null,
        isDraft: false,
      },
    ]);
    findObservations.mockResolvedValue([
      {
        id: 'obs-bp-1',
        numericValue: 95,
        unit: 'mmHg',
        payload: { systolic: 95, diastolic: 62, outcome: 'recorded' },
        observationType: { code: 'BLOOD_PRESSURE' },
      },
    ]);

    const items = await service.listForJob('job-1');
    expect(items).toHaveLength(1);
    expect(items[0].detail).toBe('95/62 mmHg');
    expect(items[0].subtitle).toBe('95/62 mmHg');
  });

  it('formats timeLabel in organisation timezone', async () => {
    (orgSettings.getOperationalTimezone as jest.Mock).mockResolvedValue('Europe/London');
    upsert.mockResolvedValue({
      id: 'tl-handover',
      eventType: 'handover',
      occurredAt: new Date('2026-08-13T12:12:54.569Z'),
      timeLabel: '12:12',
      title: 'Handover',
      detail: 'xmgmvv gkxk',
      tone: 'ink',
      sourceType: 'handover',
      sourceId: 'handover',
      logEntryId: 'h1',
      isDraft: false,
    });

    const item = await service.upsertEvent({
      scheduledJobId: 'job-1',
      eventType: 'handover',
      sourceType: 'handover',
      sourceId: 'handover',
      title: 'Handover',
      detail: 'xmgmvv gkxk',
      tone: 'ink',
      occurredAt: new Date('2026-08-13T12:12:54.569Z'),
    });

    expect(item?.occurredAt).toBe('2026-08-13T12:12:54.569Z');
    expect(item?.time).toBe('13:12');
    expect(item?.timeLabel).toBe('13:12');
  });
});
