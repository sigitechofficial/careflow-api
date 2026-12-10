import { MedicationAdministrationStatus, MedicationKind, MedicationRecordStatus } from '@prisma/client';
import { EmployeeAppVisitsService } from './employee-app-visits.service';

/**
 * Run 18 (MD4 / MD5 / MD6 / MD8) on the append-only MAR (JRY-78 / JRY-79): the given time is real,
 * each dose is timed against its own slot, and doses that need a second look go to the review queue
 * when MED_TIMING_REVIEW says so.
 */
type Row = Record<string, unknown>;

/** Any model the test does not set up reads as empty. */
function withDefaultModels(models: Row): Row {
  return new Proxy(models, {
    get: (target, key: string) =>
      key in target
        ? target[key]
        : {
            findFirst: jest.fn().mockResolvedValue(null),
            findUnique: jest.fn().mockResolvedValue(null),
            findMany: jest.fn().mockResolvedValue([]),
            count: jest.fn().mockResolvedValue(0),
          },
  });
}

function build(
  opts: {
    previous?: Row | null;
    policy?: Row;
    windowMode?: string;
    kind?: MedicationKind;
    /** Extra fields on the medicine (PRN limits). */
    med?: Row;
    /** Earlier current PRN doses in the last 24 hours. */
    others?: string[];
  } = {},
) {
  const writes = { created: [] as Row[], audits: [] as Row[], notified: [] as Row[] };
  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(0),
    medicationAdministrationEvent: {
      findFirst: jest.fn().mockResolvedValue(opts.previous ?? null),
      findMany: jest.fn().mockResolvedValue((opts.others ?? []).map((at) => ({ actualDateTime: new Date(at) }))),
      create: jest.fn((a: { data: Row }) => {
        writes.created.push(a.data);
        return Promise.resolve({ id: `ev${writes.created.length + 1}`, ...a.data });
      }),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    medicationStockRecord: {
      upsert: jest.fn().mockResolvedValue({}),
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({}),
    },
  };
  const policy: Row = {
    MED_DOSE_TIME_RULE: 'WITHIN_VISIT',
    MED_DOSE_MAX_MINUTES_BEFORE_CLOCK_IN: 120,
    MED_TIMING_REVIEW: 'REVIEW',
    PRN_REASON_MIN_LENGTH: 3,
    PRN_LIMIT_RULE: 'BLOCK',
    ...opts.policy,
  };
  const ctx = {
    job: {
      serviceUserId: 'su1',
      allocations: [{ employeeId: 'e1', actualStartDateTime: new Date('2026-12-10T07:24:00Z') }],
    },
    primaryVisit: {
      id: 'v1',
      scheduledStartDateTime: new Date('2026-12-10T07:45:00Z'),
      scheduledEndDateTime: new Date('2026-12-10T08:15:00Z'),
      actualStartDateTime: new Date('2026-12-10T07:24:00Z'),
    },
    checkIn: null,
    timeZone: 'Europe/London',
    medicationRoundCode: null,
  };
  const svc = Object.create(EmployeeAppVisitsService.prototype) as EmployeeAppVisitsService & Row;
  Object.assign(svc, {
    assertOperationsUnlocked: jest.fn().mockResolvedValue(undefined),
    loadJobForEmployee: jest.fn().mockResolvedValue(ctx),
    assertLeadMayWriteCareRecord: jest.fn(),
    findIdempotentReplay: jest.fn().mockResolvedValue(null),
    loadAllergies: jest.fn().mockResolvedValue([]),
    coCarerWitnessOptions: jest.fn().mockReturnValue([]),
    carePolicies: { value: jest.fn((k: string) => Promise.resolve(policy[k])) },
    prisma: withDefaultModels({
      serviceUserMedication: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'm1',
          medicationName: 'Co-careldopa',
          dose: '1 tablet',
          strength: '25/100',
          status: MedicationRecordStatus.ACTIVE,
          medicationKind: opts.kind ?? MedicationKind.REGULAR,
          timeCritical: true,
          timeToleranceMinutes: 15,
          isControlledMedication: false,
          route: null,
          schedules: opts.kind === MedicationKind.PRN ? [] : [{ id: 's1', dueTime: '08:00' }],
          ...opts.med,
        }),
      },
      organisationGeneralSettings: {
        findFirst: jest.fn().mockResolvedValue({
          marRequireCheckIn: true,
          marDoseWindowMode: opts.windowMode ?? 'REASON',
          marDoseWindowMinutes: 60,
        }),
      },
      employeePortalAccount: { findUnique: jest.fn().mockResolvedValue({ userId: 'carer-user' }) },
      visitOutcomeCatalog: {
        findFirst: jest.fn((a: { where: { code: { equals: string } } }) =>
          Promise.resolve({ code: a.where.code.equals, reasons: [] }),
        ),
        findMany: jest.fn().mockResolvedValue([]),
      },
      allergy: { findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    }),
    auditLogs: {
      logAudit: jest.fn((a: Row) => {
        writes.audits.push(a);
        return Promise.resolve();
      }),
    },
    medNotifications: {
      notifyAdministrationEvent: jest.fn((a: Row) => {
        writes.notified.push(a);
        return Promise.resolve();
      }),
      notifyStockDiscrepancy: jest.fn().mockResolvedValue(undefined),
    },
    syncEmarLinkedTasksIfRoundComplete: jest.fn().mockResolvedValue(undefined),
    resolveProgress: jest.fn().mockResolvedValue({}),
    resolveMedicationProgress: jest.fn().mockResolvedValue({}),
    buildProgress: jest.fn().mockReturnValue({}),
    mergeEmployeeAppMeta: jest.fn().mockResolvedValue(undefined),
    visitTimeline: { upsertEvent: jest.fn().mockResolvedValue(null) },
  });
  return { svc, writes };
}

const dose = (at: string, extra: Row = {}) => ({
  outcomeCode: 'G',
  supportLevel: 'Assisted',
  identityConfirmed: true,
  deviceRecordedAt: at,
  timeGiven: '23:59',
  idempotencyKey: `k-${at}`,
  ...extra,
});

const record = (svc: EmployeeAppVisitsService, body: Row, key = 'm1:08:00') =>
  svc.recordMedicationAdministration('e1', 'j1', key, body as never);

beforeAll(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  jest.setSystemTime(new Date('2026-12-10T08:20:00Z'));
});
afterAll(() => jest.useRealTimers());

describe('recording a dose on the append-only MAR (run 18)', () => {
  it('MD6: due at its own slot (08:00), not the visit start; MD4: timeGiven comes from the given instant', async () => {
    const { svc, writes } = build();
    const res = await record(svc, dose('2026-12-10T08:05:00Z'));
    expect(writes.created[0]).toMatchObject({
      scheduledDateTime: new Date('2026-12-10T08:00:00Z'),
      minutesFromDue: 5,
      timeGiven: '08:05',
      givenBeforeClockIn: false,
      timingNeedsReview: false,
    });
    expect(res.data.timing).toMatchObject({
      dueAt: '2026-12-10T08:00:00.000Z',
      outsideWindow: false,
      needsReview: false,
    });
  });

  it('MD8: the first recording is in the activity log under the carer, not "System"', async () => {
    const { svc, writes } = build();
    await record(svc, dose('2026-12-10T08:05:00Z'));
    expect(writes.audits[0]).toMatchObject({ userId: 'carer-user' });
  });

  it('MD4: a time in the future is refused', async () => {
    const { svc, writes } = build();
    await expect(record(svc, dose('2026-12-10T09:30:00Z'))).rejects.toMatchObject({
      response: { code: 'DOSE_TIME_IN_FUTURE' },
    });
    expect(writes.created).toHaveLength(0);
  });

  it('MD4: a time before clock-in (03:00 for 07:24) is refused by default', async () => {
    const { svc } = build();
    await expect(record(svc, dose('2026-12-10T03:00:00Z'))).rejects.toMatchObject({
      response: { code: 'DOSE_TIME_BEFORE_CLOCK_IN' },
    });
  });

  it('MD4: "earlier with a note" accepts a time just before clock-in and reviews it', async () => {
    const { svc, writes } = build({ policy: { MED_DOSE_TIME_RULE: 'EARLIER_WITH_NOTE' } });
    await expect(record(svc, dose('2026-12-10T07:00:00Z'))).rejects.toMatchObject({
      response: { code: 'DOSE_TIME_NOTE_REQUIRED' },
    });
    await record(
      svc,
      dose('2026-12-10T07:00:00Z', {
        notes: 'Given at the door before clocking in',
        timingExceptionReason: 'Given before the visit at her request',
      }),
    );
    expect(writes.created[0]).toMatchObject({ givenBeforeClockIn: true, timingNeedsReview: true });
  });

  it('JRY-79 window: outside it with no reason is refused with MAR_TIMING_REASON_REQUIRED', async () => {
    const { svc } = build();
    await expect(record(svc, dose('2026-12-10T07:30:00Z'))).rejects.toMatchObject({
      response: { code: 'MAR_TIMING_REASON_REQUIRED', minutesFromDue: -30 },
    });
  });

  it('MD5: outside the window with a reason is saved and goes to the review queue (MED_TIMING_REVIEW)', async () => {
    const { svc, writes } = build();
    await record(svc, dose('2026-12-10T07:30:00Z', { timingExceptionReason: 'She asked for it early' }));
    expect(writes.created[0]).toMatchObject({
      timingExceptionReason: 'She asked for it early',
      minutesFromDue: -30,
      timingNeedsReview: true,
    });
    expect(writes.notified[0]).toMatchObject({ outsideWindowMinutes: -30 });
  });

  it('MD5: MED_TIMING_REVIEW "record only" keeps the alert but not the review flag', async () => {
    const { svc, writes } = build({ policy: { MED_TIMING_REVIEW: 'RECORD' } });
    await record(svc, dose('2026-12-10T07:30:00Z', { timingExceptionReason: 'She asked for it early' }));
    expect(writes.created[0]).toMatchObject({ timingNeedsReview: false });
    expect(writes.notified).toHaveLength(1);
  });

  it('MD4 on JRY-78: a correction is a new record with a reason and goes to the review queue', async () => {
    const previous = {
      id: 'old',
      status: MedicationAdministrationStatus.REFUSED,
      actualDateTime: new Date('2026-12-10T08:00:00Z'),
      timeGiven: '08:00',
    };
    const { svc, writes } = build({ previous });
    await record(svc, dose('2026-12-10T08:05:00Z', { correctionReason: 'Tapped refused by mistake' }));
    expect(writes.created[0]).toMatchObject({
      correctionReason: 'Tapped refused by mistake',
      timingNeedsReview: true,
    });
    expect(writes.audits[0]).toMatchObject({
      userId: 'carer-user',
      metadata: { correction: true, supersedesEventId: 'old' },
    });
  });
});

describe('PRN doses on the append-only MAR (run 18, MD3 / MD2)', () => {
  const PRN = { kind: MedicationKind.PRN };
  const prnDose = (at: string, extra: Row = {}) => dose(at, { prnIndication: 'Knee pain 6/10', ...extra });
  const earlier = {
    id: '6f0c5a43-3d0e-4a59-9a43-2b1f4c1e2d11',
    status: MedicationAdministrationStatus.GIVEN,
    isPrn: true,
    actualDateTime: new Date('2026-12-10T07:30:00Z'),
    timeGiven: '07:30',
  };
  const recordKey = `m1:prn:${earlier.id}`;

  it('MD3: another PRN dose (prn:new, and plain prn) is always a new record, not a correction', async () => {
    const { svc, writes } = build({ ...PRN, previous: earlier });
    await record(svc, prnDose('2026-12-10T08:10:00Z'), 'm1:prn:new');
    await record(svc, prnDose('2026-12-10T08:12:00Z'), 'm1:prn');
    expect(writes.created).toHaveLength(2);
    expect(writes.created[0]).toMatchObject({ isPrn: true, correctionReason: null });
    expect(writes.audits[0]).toMatchObject({ metadata: { correction: false } });
  });

  it('MD3: prn:<recordId> corrects that dose with a reason (it is superseded, not overwritten)', async () => {
    const { svc, writes } = build({ ...PRN, previous: earlier });
    await record(svc, prnDose('2026-12-10T07:35:00Z', { correctionReason: 'Wrong time entered' }), recordKey);
    expect(writes.created[0]).toMatchObject({ correctionReason: 'Wrong time entered', timingNeedsReview: true });
    expect(writes.audits[0]).toMatchObject({ metadata: { supersedesEventId: earlier.id } });
  });

  it('MD3: prn:<recordId> that is not a current dose of this visit is refused', async () => {
    const { svc } = build({ ...PRN, previous: null });
    await expect(record(svc, prnDose('2026-12-10T07:35:00Z'), recordKey)).rejects.toMatchObject({ status: 404 });
  });

  it('MD2: a one-letter PRN reason is refused (PRN_REASON_MIN_LENGTH, default 3)', async () => {
    const { svc, writes } = build(PRN);
    await expect(
      record(svc, prnDose('2026-12-10T08:10:00Z', { prnIndication: 'x' }), 'm1:prn:new'),
    ).rejects.toMatchObject({ response: { code: 'PRN_REASON_TOO_SHORT' } });
    expect(writes.created).toHaveLength(0);
  });
});

describe('PRN minimum gap and daily maximum (run 24, MD9)', () => {
  const PRN = { kind: MedicationKind.PRN, med: { prnMinGapHours: 4, prnMaxDosesIn24Hours: 2 } };
  const prnDose = (at: string, extra: Row = {}) => dose(at, { prnIndication: 'Knee pain 6/10', ...extra });

  it('a dose inside the minimum gap is refused by default with PRN_TOO_SOON and when it is allowed', async () => {
    const { svc, writes } = build({ ...PRN, others: ['2026-12-10T08:00:00Z'] });
    await expect(record(svc, prnDose('2026-12-10T08:10:00Z'), 'm1:prn:new')).rejects.toMatchObject({
      status: 409,
      response: { code: 'PRN_TOO_SOON', nextAllowedAt: '2026-12-10T12:00:00.000Z', countIn24h: 1 },
    });
    expect(writes.created).toHaveLength(0);
  });

  it('a dose over the 24-hour maximum is refused with PRN_MAX_REACHED', async () => {
    const { svc } = build({ ...PRN, others: ['2026-12-09T20:00:00Z', '2026-12-10T02:00:00Z'] });
    await expect(record(svc, prnDose('2026-12-10T08:10:00Z'), 'm1:prn:new')).rejects.toMatchObject({
      response: { code: 'PRN_MAX_REACHED', nextAllowedAt: '2026-12-10T20:00:00.000Z', countIn24h: 2 },
    });
  });

  it('"Allow with a reason" asks for a reason, then saves it, flags the dose and alerts the office', async () => {
    const { svc, writes } = build({ ...PRN, others: ['2026-12-10T08:00:00Z'], policy: { PRN_LIMIT_RULE: 'ALLOW_WITH_REASON' } });
    await expect(record(svc, prnDose('2026-12-10T08:10:00Z'), 'm1:prn:new')).rejects.toMatchObject({
      response: { code: 'PRN_OVERRIDE_REASON_REQUIRED', minLength: 10 },
    });
    await record(svc, prnDose('2026-12-10T08:11:00Z', { prnOverrideReason: 'GP advised a second dose by phone' }), 'm1:prn:new');
    expect(writes.created[0]).toMatchObject({ prnOverLimit: true, prnOverrideReason: 'GP advised a second dose by phone' });
    expect(writes.notified[0]).toMatchObject({
      prnOverLimitDetail: expect.stringContaining('Reason given: GP advised a second dose by phone') as unknown,
    });
  });

  it('a dose within the limits needs no reason', async () => {
    const { svc, writes } = build({ ...PRN, others: ['2026-12-10T03:00:00Z'] });
    await record(svc, prnDose('2026-12-10T08:10:00Z'), 'm1:prn:new');
    expect(writes.created[0]).toMatchObject({ prnOverLimit: false, prnOverrideReason: null });
  });
});
