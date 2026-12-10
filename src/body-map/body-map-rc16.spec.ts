import { BadRequestException } from '@nestjs/common';
import {
  BodyMapRecordType,
  BodyMapRiskLevel,
  ScheduledVisitStatus,
} from '@prisma/client';
import { BodyMapService } from './body-map.service';
import { CarePolicyService } from '../care-policies/care-policy.service';
import { EmployeeAppVisitsService } from '../employee-app/employee-app-visits.service';

const SU = '22222222-2222-4222-8222-222222222222';

/** RC16: body-map records are linked to their visit and carer, labelled, and reviewed on time. */
describe('body-map record links, carer actor and review date (RC16)', () => {
  function build(
    opts: {
      reviewDueAt?: Date | null;
      job?: { id: string; serviceUserId: string } | null;
    } = {},
  ) {
    const created: Record<string, unknown> = {};
    const audits: Array<Record<string, unknown>> = [];
    const tx = {
      bodyMapRecord: {
        create: jest.fn(({ data }: { data: Record<string, unknown> }) => {
          Object.assign(created, data);
          return { id: 'bm-1', ...data };
        }),
        findUniqueOrThrow: jest.fn(() => ({
          id: 'bm-1',
          ...created,
          observationDetails: created.observationDetails ?? null,
          firstNoticedAt: new Date(),
          nextReviewAt: created.nextReviewAt ?? null,
          closedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          markers: [],
          reviews: [],
          photos: [],
          videos: [],
          links: [],
          createdBy: null,
          recordedByEmployee: {
            id: 'emp-1',
            personalDetail: { firstName: 'Abeeha', lastName: 'Carer' },
          },
          safeguardingCheck: null,
          woundAssessment: null,
          pressureAssessment: null,
          medicationSite: null,
        })),
      },
      bodyMapMarker: {
        create: jest.fn(({ data }: { data: Record<string, unknown> }) => ({
          id: 'mk-1',
          ...data,
        })),
      },
      bodyMapAuditLog: {
        create: jest.fn(({ data }: { data: Record<string, unknown> }) =>
          audits.push(data),
        ),
      },
    };
    const prisma = {
      serviceUser: { findFirst: jest.fn().mockResolvedValue({ id: SU }) },
      scheduledVisit: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'visit-1',
          scheduledJobId: 'job-1',
          serviceUserId: SU,
        }),
      },
      scheduledJob: {
        findFirst: jest
          .fn()
          .mockResolvedValue(
            opts.job === undefined
              ? { id: 'job-1', serviceUserId: SU }
              : opts.job,
          ),
      },
      $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const carePolicies = {
      bodyMapReviewDueAt: jest
        .fn()
        .mockResolvedValue(
          opts.reviewDueAt === undefined
            ? new Date('2026-12-12T10:00:00Z')
            : opts.reviewDueAt,
        ),
    };
    const service = new BodyMapService(
      prisma as never,
      {} as never,
      { validateMedicationSiteForRecord: jest.fn() } as never,
      { syncForServiceUser: jest.fn() } as never,
      {} as never,
      undefined,
      carePolicies as never,
    );
    return { service, created, audits, carePolicies, prisma, tx };
  }

  const dto = {
    serviceUserId: SU,
    recordType: BodyMapRecordType.INJURY,
    bodyPart: 'Forearm',
    side: 'RIGHT',
    bodyView: 'FRONT',
    specificLocation: 'right-arm-lower-front',
    xCoordinate: 40,
    yCoordinate: 50,
    description: 'Bruise',
    scheduledJobId: 'job-1',
    scheduledVisitId: 'visit-1',
  } as never;

  it('stores the visit and carer as typed links, and the carer on the audit row', async () => {
    const { service, created, audits } = build();
    const r = await service.createRecord(undefined, dto, {
      actorEmployeeId: 'emp-1',
    });
    expect(created).toMatchObject({
      scheduledJobId: 'job-1',
      scheduledVisitId: 'visit-1',
      recordedByEmployeeId: 'emp-1',
    });
    expect(audits[0]).toMatchObject({
      action: 'CREATE',
      actorEmployeeId: 'emp-1',
    });
    expect(r.createdByName).toBe('Abeeha Carer');
  });

  it('keeps a raw region id out of the location text', async () => {
    const { service, tx } = build();
    await service.createRecord(undefined, dto, { actorEmployeeId: 'emp-1' });
    const [[firstCall]] = tx.bodyMapMarker.create.mock.calls as [
      [{ data: Record<string, unknown> }],
    ];
    expect(firstCall.data).toMatchObject({
      specificLocation: null,
      regionId: 'right-arm-lower-front',
    });
  });

  it('refuses a visit of another client', async () => {
    const { service } = build({
      job: { id: 'job-1', serviceUserId: 'someone-else' },
    });
    await expect(service.createRecord(undefined, dto)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('sets the review date from the office setting when none was chosen; a chosen date wins', async () => {
    const a = build();
    await a.service.createRecord(undefined, dto);
    expect(a.created.nextReviewAt).toEqual(new Date('2026-12-12T10:00:00Z'));
    const b = build();
    await b.service.createRecord(undefined, {
      ...(dto as object),
      nextReviewAt: '2026-12-20T09:00:00Z',
    } as never);
    expect(b.created.nextReviewAt).toEqual(new Date('2026-12-20T09:00:00Z'));
    expect(b.carePolicies.bodyMapReviewDueAt).not.toHaveBeenCalled();
  });
});

describe('body-map review interval policy (BM8)', () => {
  function svc(rows: Array<{ ruleKey: string; value: unknown }>) {
    const prisma = {
      serviceUser: {
        findFirst: jest.fn().mockResolvedValue({ id: SU, locationId: null }),
      },
      carePolicySetting: {
        findMany: jest.fn(
          ({ where }: { where: { ruleKey: { in: string[] } } }) =>
            rows
              .filter((r) => where.ruleKey.in.includes(r.ruleKey))
              .map((r) => ({
                ...r,
                level: 'ORGANISATION',
                scopeKey: 'ORGANISATION',
              })),
        ),
      },
    };
    return new CarePolicyService(prisma as never);
  }
  const from = new Date('2026-12-10T00:00:00Z');

  it('uses the D18 defaults and halves them for high risk', async () => {
    const s = svc([]);
    await expect(
      s.bodyMapReviewDueAt({
        recordType: 'PRESSURE',
        riskLevel: BodyMapRiskLevel.MEDIUM,
        serviceUserId: SU,
        from,
      }),
    ).resolves.toEqual(new Date('2026-12-11T00:00:00Z'));
    await expect(
      s.bodyMapReviewDueAt({
        recordType: 'INJURY',
        riskLevel: BodyMapRiskLevel.HIGH,
        serviceUserId: SU,
        from,
      }),
    ).resolves.toEqual(new Date('2026-12-11T00:00:00Z'));
  });

  it('follows the office: a type switched off gets no date; "same time" for high risk', async () => {
    const s = svc([
      { ruleKey: 'BODY_MAP_REVIEW_INTERVAL_SKIN', value: null },
      { ruleKey: 'BODY_MAP_REVIEW_HIGH_RISK', value: 'SAME' },
    ]);
    await expect(
      s.bodyMapReviewDueAt({
        recordType: 'SKIN',
        riskLevel: BodyMapRiskLevel.LOW,
        serviceUserId: SU,
        from,
      }),
    ).resolves.toBeNull();
    await expect(
      s.bodyMapReviewDueAt({
        recordType: 'WOUND',
        riskLevel: BodyMapRiskLevel.URGENT,
        serviceUserId: SU,
        from,
      }),
    ).resolves.toEqual(new Date('2026-12-13T00:00:00Z'));
  });
});

describe('incident report for a safeguarding body-map entry (BM5)', () => {
  function make(mode: string, unreported = 0) {
    const svc = Object.create(
      EmployeeAppVisitsService.prototype,
    ) as EmployeeAppVisitsService & Record<string, unknown>;
    svc.carePolicies = {
      bodyMapSafeguardingIncident: jest.fn().mockResolvedValue(mode),
    };
    svc.prisma = {
      bodyMapRecord: {
        count: jest.fn().mockResolvedValue(unreported),
        findMany: jest.fn().mockResolvedValue(
          Array.from({ length: unreported }, (_, i) => ({
            id: `bm-${i + 1}`,
            title: `Bruise ${i + 1}`,
            recordType: 'INJURY',
            createdAt: new Date('2026-12-10T08:00:00Z'),
          })),
        ),
        findFirst: jest.fn().mockResolvedValue({ id: 'bm-1', links: [] }),
      },
      bodyMapLink: { create: jest.fn() },
    };
    const call = <T>(name: string, ...args: unknown[]) =>
      (svc[name] as (...a: unknown[]) => Promise<T>).apply(svc, args);
    return { svc, call };
  }
  const ctx = { job: { id: 'job-1', serviceUserId: SU } };

  it('offers a report after a safeguarding entry, not after an ordinary one or one already linked', async () => {
    const { call } = make('OFFER');
    await expect(
      call('bodyMapIncidentPrompt', {
        id: 'bm-1',
        safeguardingTriggered: true,
        links: [],
      }),
    ).resolves.toMatchObject({
      mode: 'OFFER',
      bodyMapRecordId: 'bm-1',
    });
    await expect(
      call('bodyMapIncidentPrompt', {
        id: 'bm-1',
        safeguardingTriggered: false,
      }),
    ).resolves.toBeNull();
    await expect(
      call('bodyMapIncidentPrompt', {
        id: 'bm-1',
        safeguardingTriggered: true,
        links: [{ linkedModule: 'INCIDENT' }],
      }),
    ).resolves.toBeNull();
    await expect(
      make('OFF').call('bodyMapIncidentPrompt', {
        id: 'bm-1',
        safeguardingTriggered: true,
      }),
    ).resolves.toBeNull();
  });

  it('"Require" stops the clock-out while an entry on the visit has no incident', async () => {
    const err = await make('REQUIRE_BEFORE_CLOCK_OUT', 1)
      .call(
        'assertBodyMapIncidentsReported',
        ctx,
        ScheduledVisitStatus.COMPLETED,
      )
      .catch((e: unknown) => e);
    expect((err as BadRequestException).getResponse()).toMatchObject({
      code: 'BODY_MAP_INCIDENT_REQUIRED',
      // The app opens the incident report from the right entry.
      bodyMapRecordId: 'bm-1',
      bodyMapRecords: [{ id: 'bm-1', title: 'Bruise 1', recordType: 'INJURY' }],
    });
    await expect(
      make('REQUIRE_BEFORE_CLOCK_OUT', 0).call(
        'assertBodyMapIncidentsReported',
        ctx,
        ScheduledVisitStatus.COMPLETED,
      ),
    ).resolves.toBeUndefined();
    await expect(
      make('OFFER', 3).call(
        'assertBodyMapIncidentsReported',
        ctx,
        ScheduledVisitStatus.COMPLETED,
      ),
    ).resolves.toBeUndefined();
  });

  it('links the reported incident to the entry (clears "missing incident link")', async () => {
    const { svc, call } = make('OFFER');
    await call('linkBodyMapRecordToIncident', 'bm-1', 'inc-1', SU);
    const [[firstCall]] = (svc.prisma as { bodyMapLink: { create: jest.Mock } })
      .bodyMapLink.create.mock.calls as [[{ data: Record<string, unknown> }]];
    expect(firstCall.data).toMatchObject({
      bodyMapRecordId: 'bm-1',
      linkedModule: 'INCIDENT',
      linkedRecordId: 'inc-1',
    });
  });
});
