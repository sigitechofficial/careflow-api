import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  SafeguardingService,
  checkScore,
  safeguardingAlerts,
  safeguardingChecks,
} from './safeguarding.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { OrgScopeService } from '../common/org-scope/org-scope.service';

const admin: any = { id: 'u1', roles: ['Super Admin'], roleKeys: ['SUPER_ADMIN'], permissions: [], assignedLocationIds: null };
const branchUser: any = { id: 'u3', roles: ['Manager'], roleKeys: ['MANAGER'], permissions: [], assignedLocationIds: ['loc-a'] };

function baseRow(overrides: Record<string, unknown> = {}) {
  const now = new Date();
  return {
    id: 'sg1',
    referenceNumber: 'SG-2026-0001',
    status: 'INVESTIGATING',
    category: 'NEGLECT',
    riskLevel: 'MEDIUM',
    aboutServiceUserId: null,
    personDescription: null,
    locationId: null,
    handlerEmployeeId: null,
    leadUserId: null,
    raisedByRole: null,
    raisedAt: now,
    description: 'x',
    immediateAction: null,
    laReferral: 'MADE',
    laReference: null,
    laReferredAt: null,
    cqcNotified: 'MADE',
    cqcReference: null,
    outcome: null,
    lessonsLearned: null,
    closedAt: null,
    reviewDate: null,
    reportedToManagerAt: null,
    personSafe: null,
    safetyMeasures: null,
    personWords: null,
    evidence: null,
    personWants: null,
    capacity: null,
    agencies: [],
    agenciesOther: null,
    meetingHeld: null,
    meetingDate: null,
    protectionPlan: null,
    recordedById: 'u1',
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    events: [],
    ...overrides,
  } as any;
}

describe('SafeguardingService', () => {
  let service: SafeguardingService;
  const audit = { logAudit: jest.fn() };

  const prisma: any = {
    // RC17: services read the organisation time zone (none saved → platform default).
    organisationGeneralSettings: { findFirst: jest.fn().mockResolvedValue(null) },
    serviceUser: { findFirst: jest.fn(), findMany: jest.fn() },
    user: { findFirst: jest.fn(), findMany: jest.fn() },
    location: { findMany: jest.fn() },
    safeguardingCase: {
      findFirst: jest.fn(),
      findFirstOrThrow: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    safeguardingNumberSequence: { upsert: jest.fn() },
    safeguardingEvent: { create: jest.fn(), findFirst: jest.fn() },
    safeguardingInvestigation: { findUnique: jest.fn() },
    cqcNotification: { findFirst: jest.fn() },
    scheduledJob: { findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn() },
    // SG-1: incidents linked to a case (case detail).
    incident: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    prisma.user.findMany.mockResolvedValue([]);
    prisma.serviceUser.findMany.mockResolvedValue([]);
    prisma.location.findMany.mockResolvedValue([]);
    prisma.safeguardingCase.findMany.mockResolvedValue([]);
    prisma.safeguardingInvestigation.findUnique.mockResolvedValue(null);
    prisma.cqcNotification.findFirst.mockResolvedValue(null);

    const moduleRef = await Test.createTestingModule({
      providers: [
        SafeguardingService,
        OrgScopeService,
        { provide: PrismaService, useValue: prisma },
        { provide: AuditLogsService, useValue: audit },
      ],
    }).compile();

    service = moduleRef.get(SafeguardingService);
  });

  /* ─── workflow (unchanged behaviour) ─── */

  it('rejects an illegal transition (SCREEN on a CLOSED case)', async () => {
    prisma.safeguardingCase.findFirst.mockResolvedValue(baseRow({ status: 'CLOSED' }));
    await expect(service.transition(admin, 'sg1', { action: 'SCREEN' })).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.safeguardingCase.update).not.toHaveBeenCalled();
  });

  it('blocks CLOSE until an outcome is recorded', async () => {
    prisma.safeguardingCase.findFirst.mockResolvedValue(baseRow({ outcome: null }));
    await expect(service.transition(admin, 'sg1', { action: 'CLOSE' })).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.safeguardingCase.update).not.toHaveBeenCalled();
  });

  it('blocks CLOSE while a referral decision is still PENDING', async () => {
    prisma.safeguardingCase.findFirst.mockResolvedValue(baseRow({ laReferral: 'PENDING' }));
    await expect(
      service.transition(admin, 'sg1', { action: 'CLOSE', outcome: 'Resolved' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.safeguardingCase.update).not.toHaveBeenCalled();
  });

  it('closes a case when outcome and referral decisions are set', async () => {
    prisma.safeguardingCase.findFirst.mockResolvedValue(baseRow());
    prisma.safeguardingCase.update.mockResolvedValue(
      baseRow({ status: 'CLOSED', outcome: 'Resolved', closedAt: new Date() }),
    );
    await service.transition(admin, 'sg1', { action: 'CLOSE', outcome: 'Resolved' });
    expect(prisma.safeguardingCase.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'sg1' },
        data: expect.objectContaining({ status: 'CLOSED', outcome: 'Resolved' }),
      }),
    );
  });

  it('blocks CLOSE while a started investigation is not completed', async () => {
    prisma.safeguardingCase.findFirst.mockResolvedValue(baseRow());
    prisma.safeguardingInvestigation.findUnique.mockResolvedValue({ investigationStatus: 'IN_PROGRESS' });
    await expect(
      service.transition(admin, 'sg1', { action: 'CLOSE', outcome: 'Resolved' }),
    ).rejects.toThrow('Complete the investigation before closing the case');
    expect(prisma.safeguardingCase.update).not.toHaveBeenCalled();
  });

  it('closes a case whose investigation is completed', async () => {
    prisma.safeguardingCase.findFirst.mockResolvedValue(baseRow());
    prisma.safeguardingInvestigation.findUnique.mockResolvedValue({ investigationStatus: 'COMPLETED' });
    prisma.safeguardingCase.update.mockResolvedValue(baseRow({ status: 'CLOSED', outcome: 'Resolved' }));
    await service.transition(admin, 'sg1', { action: 'CLOSE', outcome: 'Resolved' });
    expect(prisma.safeguardingCase.update).toHaveBeenCalled();
  });

  it('screens a raised case (RAISED -> SCREENING)', async () => {
    prisma.safeguardingCase.findFirst.mockResolvedValue(baseRow({ status: 'RAISED' }));
    prisma.safeguardingCase.update.mockResolvedValue(baseRow({ status: 'SCREENING' }));
    await service.transition(admin, 'sg1', { action: 'SCREEN' });
    expect(prisma.safeguardingCase.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'SCREENING' }) }),
    );
  });

  /* ─── branch scoping ─── */

  it('limits a branch user to their branches plus cases they recorded', async () => {
    await service.list(branchUser, {});
    const where = prisma.safeguardingCase.findMany.mock.calls[0][0].where;
    expect(JSON.stringify(where)).toContain('"locationId":{"in":["loc-a"]}');
    expect(JSON.stringify(where)).toContain('"recordedById":"u3"');
  });

  it('does not filter a company-wide user without a header branch', async () => {
    await service.list(admin, {});
    const where = JSON.stringify(prisma.safeguardingCase.findMany.mock.calls[0][0].where);
    expect(where).not.toContain('locationId');
    expect(where).not.toContain('recordedById');
  });

  it('returns not found for a case outside the scope', async () => {
    prisma.safeguardingCase.findFirst.mockResolvedValue(null);
    await expect(service.getById(branchUser, 'sg9')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a concern about a service user takes their branch', async () => {
    prisma.serviceUser.findFirst.mockResolvedValue({ id: 'su-1', locationId: 'loc-b' });
    prisma.safeguardingNumberSequence.upsert.mockResolvedValue({ lastValue: 7 });
    prisma.safeguardingCase.create.mockResolvedValue(baseRow({ locationId: 'loc-b' }));
    await service.create(admin, {
      category: 'NEGLECT',
      riskLevel: 'MEDIUM',
      description: 'x',
      aboutServiceUserId: 'su-1',
    } as any);
    expect(prisma.safeguardingCase.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ locationId: 'loc-b' }) }),
    );
  });

  /* ─── alerts & records checklist ─── */

  it('flags pending decisions, missing lead and missing review date on an open case', () => {
    const alerts = safeguardingAlerts(baseRow({ laReferral: 'PENDING', cqcNotified: 'PENDING' }));
    expect(alerts.map(a => a.text)).toEqual([
      'Local Authority referral decision pending',
      'CQC notification decision pending',
      'No case lead allocated',
      'No review date set',
    ]);
  });

  it('flags an overdue review', () => {
    const past = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    const alerts = safeguardingAlerts(baseRow({ leadUserId: 'u1', reviewDate: past }));
    expect(alerts).toEqual([{ text: 'Review date has passed', tone: 'warn' }]);
  });

  it('scores a complete open record at 100%', () => {
    const raisedAt = new Date();
    const row = baseRow({
      personDescription: 'A.B.',
      raisedByRole: 'Care worker',
      raisedAt,
      laReferredAt: raisedAt,
      laReference: 'LA-1',
      cqcReference: 'CQC-1',
      leadUserId: 'u1',
      personSafe: 'YES',
      safetyMeasures: 'Moved to a safe room',
      personWants: 'To stay at home',
      capacity: 'YES',
      reviewDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });
    expect(checkScore(safeguardingChecks(row))).toEqual({ passed: 10, of: 10, pct: 100 });
  });

  it('fails the prompt-referral check when the LA referral was made days later', () => {
    const raisedAt = new Date('2026-10-01T10:00:00Z');
    const checks = safeguardingChecks(baseRow({ raisedAt, laReferredAt: new Date('2026-10-05T10:00:00Z') }));
    expect(checks.find(c => c.key === 'laPrompt')?.ok).toBe(false);
  });

  it('summary counts open-case gaps and collects alerts', async () => {
    prisma.safeguardingCase.findMany.mockResolvedValue([
      baseRow({ id: 'a', riskLevel: 'HIGH', laReferral: 'PENDING' }),
      baseRow({ id: 'b', status: 'CLOSED', outcome: 'Done', lessonsLearned: 'Train staff', leadUserId: 'u1' }),
    ]);
    const res = await service.summary(admin);
    expect(res.data).toEqual(
      expect.objectContaining({ total: 2, open: 1, highRisk: 1, laPending: 1, cqcPending: 0, noLead: 1 }),
    );
    expect(res.data.alerts.map(a => a.caseId)).toEqual(['a', 'a', 'a']);
  });

  it('records which sections changed on the timeline', async () => {
    prisma.safeguardingCase.findFirst.mockResolvedValue(baseRow());
    prisma.safeguardingCase.update.mockResolvedValue(baseRow());
    await service.update(admin, 'sg1', { personWants: 'Stay home', capacity: 'YES', agencies: ['Police', 'GP'] } as any);
    const data = prisma.safeguardingCase.update.mock.calls[0][0].data;
    expect(data.agencies).toEqual(['Police', 'GP']);
    expect(data.events.create).toEqual([
      expect.objectContaining({ action: 'Details updated', note: 'Voice of the person, Multi-agency' }),
    ]);
  });

  /* ─── CQC decision (statutory notification) ─── */

  it('a new case cannot start as CQC notified', async () => {
    await expect(
      service.create(admin, { category: 'NEGLECT', description: 'x', cqcNotified: 'MADE' } as any),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.safeguardingCase.create).not.toHaveBeenCalled();
  });

  it('cannot mark CQC notified without a submitted CQC notification linked to the case', async () => {
    prisma.safeguardingCase.findFirst.mockResolvedValue(baseRow({ cqcNotified: 'PENDING' }));
    await expect(service.update(admin, 'sg1', { cqcNotified: 'MADE' } as any)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.cqcNotification.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { safeguardingCaseId: 'sg1', status: { in: ['SUBMITTED', 'ACKNOWLEDGED'] } },
      }),
    );
    expect(prisma.safeguardingCase.update).not.toHaveBeenCalled();
  });

  it('marks CQC notified when a linked notification was submitted', async () => {
    prisma.safeguardingCase.findFirst.mockResolvedValue(baseRow({ cqcNotified: 'PENDING' }));
    prisma.cqcNotification.findFirst.mockResolvedValue({ id: 'n1' });
    prisma.safeguardingCase.update.mockResolvedValue(baseRow());
    await service.update(admin, 'sg1', { cqcNotified: 'MADE' } as any);
    expect(prisma.safeguardingCase.update.mock.calls[0][0].data.cqcNotified).toBe('MADE');
  });

  it('"not required" needs a reason, which goes on the timeline', async () => {
    prisma.safeguardingCase.findFirst.mockResolvedValue(baseRow({ cqcNotified: 'PENDING' }));
    await expect(
      service.update(admin, 'sg1', { cqcNotified: 'NOT_REQUIRED', cqcDecisionReason: '   ' } as any),
    ).rejects.toBeInstanceOf(BadRequestException);

    prisma.safeguardingCase.update.mockResolvedValue(baseRow({ cqcNotified: 'NOT_REQUIRED' }));
    await service.update(admin, 'sg1', {
      cqcNotified: 'NOT_REQUIRED',
      cqcDecisionReason: ' Not abuse: agreed with LA ',
    } as any);
    expect(prisma.safeguardingCase.update.mock.calls[0][0].data.events.create).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'CQC notification decided not required',
          note: 'Not abuse: agreed with LA',
        }),
      ]),
    );
  });

  it('an unchanged CQC decision is not checked again on save', async () => {
    prisma.safeguardingCase.findFirst.mockResolvedValue(baseRow({ cqcNotified: 'MADE' }));
    prisma.safeguardingCase.update.mockResolvedValue(baseRow());
    await service.update(admin, 'sg1', { cqcNotified: 'MADE', laReference: 'LA-1' } as any);
    expect(prisma.cqcNotification.findFirst).not.toHaveBeenCalled();
    expect(prisma.safeguardingCase.update).toHaveBeenCalled();
  });

  /* ─── missed visit → safeguarding decision ─── */

  const missedJob = {
    id: 'job-1',
    serviceUserId: 'su-1',
    scheduledStartDateTime: new Date('2026-11-30T09:00:00Z'),
    metadata: { missedReasonLabel: 'Carer did not attend' },
    _count: { allocations: 1 },
  };

  it('lists missed visits that have no safeguarding decision yet', async () => {
    prisma.scheduledJob.findMany.mockResolvedValue([
      {
        ...missedJob,
        status: 'MISSED',
        jobName: 'Morning call',
        priority: 'NORMAL',
        scheduledEndDateTime: new Date('2026-11-30T09:30:00Z'),
        estimatedDurationMinutes: null,
        address: '1 High St',
        postcode: 'AB1 2CD',
        serviceUser: { firstName: 'Ann', lastName: 'Lee', preferredName: null, serviceUserNumber: 'SU-1', location: { name: 'North' } },
        allocations: [{ isLeadCarer: true, employee: { personalDetail: { firstName: 'Bo', lastName: 'Kay' } } }],
      },
      { ...missedJob, id: 'job-2', status: 'MISSED', metadata: { safeguardingDecision: 'NOT_REQUIRED' }, serviceUser: null, allocations: [] },
    ]);
    const res = await service.listMissedVisits(admin);
    expect(res.data).toEqual([
      expect.objectContaining({
        scheduledJobId: 'job-1',
        serviceUserName: 'Ann Lee',
        source: 'MARKED_MISSED',
        reason: 'Carer did not attend',
        visitName: 'Morning call',
        branchName: 'North',
        durationMinutes: 30,
        address: '1 High St, AB1 2CD',
        carers: [{ name: 'Bo Kay', isLead: true }],
      }),
    ]);
  });

  it('RAISE opens a NEGLECT concern for the person and records the decision on the visit', async () => {
    prisma.scheduledJob.findFirst.mockResolvedValue(missedJob);
    prisma.safeguardingEvent.findFirst.mockResolvedValue(null);
    prisma.serviceUser.findFirst.mockResolvedValue({ locationId: 'loc-a' });
    prisma.safeguardingNumberSequence.upsert.mockResolvedValue({ lastValue: 7 });
    prisma.safeguardingCase.create.mockResolvedValue(baseRow({ id: 'sg9', category: 'NEGLECT' }));

    const res = await service.decideMissedVisit(admin, 'job-1', {
      decision: 'RAISE',
      category: 'NEGLECT',
      riskLevel: 'MEDIUM',
    });

    expect(res.data.caseId).toBe('sg9');
    const data = prisma.safeguardingCase.create.mock.calls[0][0].data;
    expect(data).toEqual(
      expect.objectContaining({ category: 'NEGLECT', aboutServiceUserId: 'su-1', locationId: 'loc-a', raisedByRole: 'Missed visit' }),
    );
    expect(data.description).toContain('Carer did not attend');
    expect(data.events.create[1]).toEqual(
      expect.objectContaining({ action: 'Raised from missed visit', note: expect.stringContaining('Visit ID: job-1') }),
    );
    expect(prisma.scheduledJob.update.mock.calls[0][0].data.metadata).toEqual(
      expect.objectContaining({ safeguardingDecision: 'RAISED', safeguardingCaseId: 'sg9' }),
    );
  });

  it('NOT_REQUIRED records the decision without opening a case', async () => {
    prisma.scheduledJob.findFirst.mockResolvedValue(missedJob);
    const res = await service.decideMissedVisit(admin, 'job-1', { decision: 'NOT_REQUIRED', note: 'Family visited' });
    expect(res.data.caseId).toBeNull();
    expect(prisma.safeguardingCase.create).not.toHaveBeenCalled();
    expect(prisma.scheduledJob.update.mock.calls[0][0].data.metadata).toEqual(
      expect.objectContaining({ safeguardingDecision: 'NOT_REQUIRED', safeguardingDecisionNote: 'Family visited' }),
    );
  });

  it('lists a visit whose time passed with no check-in as NOT_CHECKED_IN', async () => {
    prisma.scheduledJob.findMany.mockResolvedValue([
      {
        ...missedJob,
        status: 'ALLOCATED',
        metadata: {},
        jobName: 'Lunch',
        priority: 'NORMAL',
        scheduledEndDateTime: null,
        estimatedDurationMinutes: 30,
        address: null,
        postcode: null,
        ecmEvaluation: null,
        serviceUser: null,
        allocations: [{ isLeadCarer: true, employee: { personalDetail: { firstName: 'Bo', lastName: 'Kay' } } }],
      },
      {
        ...missedJob,
        id: 'job-3',
        status: 'UNALLOCATED',
        metadata: {},
        jobName: 'Tea',
        priority: 'NORMAL',
        scheduledEndDateTime: null,
        estimatedDurationMinutes: 30,
        address: null,
        postcode: null,
        ecmEvaluation: null,
        serviceUser: null,
        allocations: [],
      },
    ]);
    const res = await service.listMissedVisits(admin);
    expect(res.data[0]).toEqual(expect.objectContaining({ source: 'NOT_CHECKED_IN', reason: null }));
    // SG-4: no carer, so nobody could check in.
    expect(res.data[1]).toEqual(expect.objectContaining({ source: 'NOT_ALLOCATED', carers: [] }));
    const where = prisma.scheduledJob.findMany.mock.calls[0][0].where;
    expect(where.OR).toHaveLength(3);
  });

  it('RAISE on a visit with no check-in says so in the concern', async () => {
    prisma.scheduledJob.findFirst.mockResolvedValue({ ...missedJob, status: 'ALLOCATED', metadata: {}, ecmEvaluation: null });
    prisma.safeguardingEvent.findFirst.mockResolvedValue(null);
    prisma.serviceUser.findFirst.mockResolvedValue({ locationId: 'loc-a' });
    prisma.safeguardingNumberSequence.upsert.mockResolvedValue({ lastValue: 8 });
    prisma.safeguardingCase.create.mockResolvedValue(baseRow({ id: 'sg10' }));
    await service.decideMissedVisit(admin, 'job-1', {
      decision: 'RAISE',
      category: 'NEGLECT',
      riskLevel: 'MEDIUM',
    });
    expect(prisma.safeguardingCase.create.mock.calls[0][0].data.description).toContain('Visit time passed with no check-in');
  });

  it('RAISE on a visit with no carer says it was not covered (SG-4)', async () => {
    prisma.scheduledJob.findFirst.mockResolvedValue({ ...missedJob, status: 'UNALLOCATED', metadata: {}, ecmEvaluation: null, _count: { allocations: 0 } });
    prisma.safeguardingEvent.findFirst.mockResolvedValue(null);
    prisma.serviceUser.findFirst.mockResolvedValue({ locationId: 'loc-a' });
    prisma.safeguardingNumberSequence.upsert.mockResolvedValue({ lastValue: 9 });
    prisma.safeguardingCase.create.mockResolvedValue(baseRow({ id: 'sg11' }));
    await service.decideMissedVisit(admin, 'job-1', { decision: 'RAISE', category: 'NEGLECT', riskLevel: 'MEDIUM' });
    const { description } = prisma.safeguardingCase.create.mock.calls[0][0].data;
    expect(description).toContain('No carer was allocated, so the visit was not covered');
    expect(description).not.toContain('check-in');
  });

  it('a case raised from a visit returns that visit and hides the raw visit id in the timeline', async () => {
    prisma.safeguardingCase.findFirst.mockResolvedValue(
      baseRow({
        events: [
          {
            id: 'e1',
            caseId: 'sg1',
            action: 'Raised from missed visit',
            note: 'Visit on 30 Nov was missed.\nVisit ID: 4be3e5c5-c82c-4c72-841f-54739da762bf',
            userId: null,
            at: new Date(),
          },
        ],
      }),
    );
    prisma.scheduledJob.findFirst.mockResolvedValue({
      ...missedJob,
      id: '4be3e5c5-c82c-4c72-841f-54739da762bf',
      status: 'MISSED',
      jobName: 'Morning call',
      priority: 'NORMAL',
      scheduledEndDateTime: null,
      estimatedDurationMinutes: 45,
      address: null,
      postcode: null,
      ecmEvaluation: null,
      serviceUser: null,
      allocations: [],
    });
    const res = await service.getById(admin, 'sg1');
    expect(prisma.scheduledJob.findFirst.mock.calls[0][0].where).toEqual({ id: '4be3e5c5-c82c-4c72-841f-54739da762bf' });
    expect(res.data.sourceVisit).toEqual(
      expect.objectContaining({ scheduledJobId: '4be3e5c5-c82c-4c72-841f-54739da762bf', visitName: 'Morning call' }),
    );
    expect(res.data.events[0].note).toBe('Visit on 30 Nov was missed.');
  });

  it('a case with no visit link has no source visit', async () => {
    prisma.safeguardingCase.findFirst.mockResolvedValue(baseRow());
    const res = await service.getById(admin, 'sg1');
    expect(res.data.sourceVisit).toBeNull();
    expect(prisma.scheduledJob.findFirst).not.toHaveBeenCalled();
  });

  it('returns the decision recorded on a visit with its case reference', async () => {
    prisma.scheduledJob.findFirst.mockResolvedValue({
      metadata: { safeguardingDecision: 'RAISED', safeguardingCaseId: 'sg9', safeguardingDecidedById: 'u1', safeguardingDecidedAt: '2026-11-30T09:28:04.075Z' },
    });
    prisma.safeguardingCase.findFirst.mockResolvedValue({ id: 'sg9', referenceNumber: 'SG-2026-0003', status: 'RAISED' });
    prisma.user.findFirst.mockResolvedValue({ firstName: 'Super', lastName: 'Admin' });
    const res = await service.getMissedVisitDecision(admin, 'job-1');
    expect(res.data).toEqual(
      expect.objectContaining({ decision: 'RAISED', referenceNumber: 'SG-2026-0003', decidedByName: 'Super Admin' }),
    );
  });

  it('returns null when no decision was recorded on the visit', async () => {
    prisma.scheduledJob.findFirst.mockResolvedValue({ metadata: { missedReasonCode: 'CARER_NO_SHOW' } });
    await expect(service.getMissedVisitDecision(admin, 'job-1')).resolves.toEqual({ data: null });
  });

  it('refuses a second decision on the same visit', async () => {
    prisma.scheduledJob.findFirst.mockResolvedValue({ ...missedJob, metadata: { safeguardingDecision: 'RAISED' } });
    await expect(service.decideMissedVisit(admin, 'job-1', { decision: 'RAISE' })).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.safeguardingCase.create).not.toHaveBeenCalled();
  });

  describe('SG-2: required fields when raising a concern', () => {
    const useRule = (rule: string) => {
      Object.assign(service, {
        carePolicies: {
          value: jest.fn().mockResolvedValue(rule),
        },
      });
    };

    it('by default needs the person, category and risk level', async () => {
      await expect(
        service.create(admin, { description: 'x' } as any),
      ).rejects.toThrow(
        'To raise a safeguarding concern, add who the concern is about (a name or initials, or link a service user), the category, the risk level.',
      );
      expect(prisma.safeguardingCase.create).not.toHaveBeenCalled();
    });

    it('accepts initials instead of a linked service user', async () => {
      prisma.safeguardingNumberSequence.upsert.mockResolvedValue({
        lastValue: 3,
      });
      prisma.safeguardingCase.create.mockResolvedValue(baseRow());
      await service.create(admin, {
        category: 'FINANCIAL',
        riskLevel: 'HIGH',
        description: 'x',
        personDescription: 'A.B.',
      } as any);
      expect(prisma.safeguardingCase.create).toHaveBeenCalled();
    });

    it('"Category and risk level" does not need the person', async () => {
      useRule('CATEGORY_RISK');
      prisma.safeguardingNumberSequence.upsert.mockResolvedValue({
        lastValue: 3,
      });
      prisma.safeguardingCase.create.mockResolvedValue(baseRow());
      await service.create(admin, {
        category: 'NEGLECT',
        riskLevel: 'LOW',
        description: 'x',
      } as any);
      await expect(
        service.create(admin, { riskLevel: 'LOW', description: 'x' } as any),
      ).rejects.toThrow('add the category.');
    });

    it('"Only what the concern is" files it as Other, Medium risk', async () => {
      useRule('DESCRIPTION_ONLY');
      prisma.safeguardingNumberSequence.upsert.mockResolvedValue({
        lastValue: 3,
      });
      prisma.safeguardingCase.create.mockResolvedValue(baseRow());
      await service.create(admin, { description: 'x' });
      expect(prisma.safeguardingCase.create.mock.calls[0][0].data).toEqual(
        expect.objectContaining({ category: 'OTHER', riskLevel: 'MEDIUM' }),
      );
    });

    it('a missed-visit concern needs the category and risk from the confirm form', async () => {
      prisma.scheduledJob.findFirst.mockResolvedValue({
        id: 'job-2',
        _count: { allocations: 1 },
        status: 'MISSED',
        serviceUserId: 'su-1',
        scheduledStartDateTime: new Date('2026-11-30T09:00:00Z'),
        metadata: {},
        ecmEvaluation: null,
      });
      await expect(
        service.decideMissedVisit(admin, 'job-2', { decision: 'RAISE' }),
      ).rejects.toThrow('add the category, the risk level.');
      expect(prisma.safeguardingCase.create).not.toHaveBeenCalled();
      expect(prisma.scheduledJob.update).not.toHaveBeenCalled();
    });
  });
});
