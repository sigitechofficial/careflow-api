import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { CareStartReadinessService, CARE_START_OVERRIDE_PERMISSION } from './care-start-readiness.service';
import { DEFAULT_CARE_START_READINESS_POLICY } from './care-start-readiness.policy';
import type { CareStartReadinessResult } from './care-start-readiness.util';
import { OrgScopeService } from '../common/org-scope/org-scope.service';

const manager: any = { id: 'm1', roles: ['Manager'], roleKeys: ['MANAGER'], permissions: [CARE_START_OVERRIDE_PERMISSION], assignedLocationIds: null };
const coordinator: any = { id: 'c1', roles: ['Care Coordinator'], roleKeys: ['CARE_COORDINATOR'], permissions: [], assignedLocationIds: null };

function result(over: Partial<CareStartReadinessResult> = {}): CareStartReadinessResult {
  const blocking = over.blocking ?? ['FUNDING'];
  return {
    serviceUserId: 'su1',
    status: { code: 'PRE_ADMISSION', name: 'Pre-admission' },
    terminal: false,
    rosterableStatus: false,
    at: '2026-12-10',
    gates: [
      { code: 'ASSESSMENT', label: 'Assessment', mode: 'BLOCK', met: true, detail: 'ok', fix: null, override: null },
      { code: 'FUNDING', label: 'Funding', mode: 'BLOCK', met: !blocking.includes('FUNDING'), detail: 'No funding line in force', fix: null, override: null },
    ],
    blocking,
    warnings: [],
    ready: blocking.length === 0,
    establishedBeforePolicy: false,
    ...over,
  };
}

describe('RP-12 CareStartReadinessService — enforcement', () => {
  const audit = { logAudit: jest.fn() };
  const tx: any = {
    organisationGeneralSettings: { findFirst: jest.fn(), update: jest.fn() },
    careStartReadinessOverride: { create: jest.fn(), updateMany: jest.fn() },
    serviceUserStatus: { findUnique: jest.fn() },
    serviceUser: { findFirst: jest.fn(), update: jest.fn() },
    $queryRaw: jest.fn(),
    $transaction: jest.fn(),
  };
  let service: CareStartReadinessService;
  let evaluate: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    tx.organisationGeneralSettings.findFirst.mockResolvedValue({ id: 'org', careStartReadinessPolicy: {}, timezone: 'Europe/London' });
    tx.careStartReadinessOverride.create.mockImplementation(async ({ data }: any) => ({ id: 'ov1', createdAt: new Date('2026-12-06T10:00:00Z'), ...data }));
    tx.$transaction.mockImplementation((cb: (t: unknown) => unknown) => cb(tx));
    service = new CareStartReadinessService(tx, audit as never, new OrgScopeService(tx));
    evaluate = jest.spyOn(service, 'evaluate');
  });

  it('lets a ready person start care without an override', async () => {
    evaluate.mockResolvedValue(result({ blocking: [] }));
    const r = await service.assertCanStartCare(tx, coordinator, 'su1', { context: 'ACTIVATION' });
    expect(r.ready).toBe(true);
    expect(tx.careStartReadinessOverride.create).not.toHaveBeenCalled();
  });

  it('refuses with 409 CARE_START_NOT_READY listing the unmet hard gates', async () => {
    evaluate.mockResolvedValue(result());
    const err = await service.assertCanStartCare(tx, coordinator, 'su1', { context: 'ACTIVATION' }).catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    const body = err.getResponse();
    expect(body.code).toBe('CARE_START_NOT_READY');
    expect(body.readiness.blocking).toEqual(['FUNDING']);
    expect(body.canOverride).toBe(false);
    expect(body.message).toContain('Funding: No funding line in force');
  });

  it('refuses a Deceased or Discharged person whatever the gates (re-admission is separate)', async () => {
    evaluate.mockResolvedValue(result({ blocking: [], terminal: true, status: { code: 'DISCHARGED', name: 'Discharged' } }));
    const err = await service.assertCanStartCare(tx, manager, 'su1', { context: 'ACTIVATION', override: { reason: 'x'.repeat(40) } }).catch((e) => e);
    expect(err.getResponse().code).toBe('CARE_START_TERMINAL_STATUS');
    expect(tx.careStartReadinessOverride.create).not.toHaveBeenCalled();
  });

  it('an override needs the permission (403) and a reason of the policy length (400)', async () => {
    evaluate.mockResolvedValue(result());
    await expect(
      service.assertCanStartCare(tx, coordinator, 'su1', { context: 'ACTIVATION', override: { reason: 'Council confirmed funding by phone today' } }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.assertCanStartCare(tx, manager, 'su1', { context: 'ACTIVATION', override: { reason: 'too short' } })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(tx.careStartReadinessOverride.create).not.toHaveBeenCalled();
    expect(audit.logAudit).not.toHaveBeenCalled();
  });

  it('a manager override records the gates, reason and expiry with an audit entry in the same transaction', async () => {
    evaluate.mockResolvedValue(result());
    const reason = 'Council confirmed funding by phone; paperwork follows';
    const r = await service.assertCanStartCare(tx, manager, 'su1', { context: 'VISIT_PLAN_ACTIVATION', override: { reason } });
    expect(r.ready).toBe(true);
    expect(r.blocking).toEqual([]);
    expect(r.gates.find((g) => g.code === 'FUNDING')!.override).toEqual(expect.objectContaining({ id: 'ov1', reason }));
    const data = tx.careStartReadinessOverride.create.mock.calls[0][0].data;
    expect(data).toEqual(expect.objectContaining({ serviceUserId: 'su1', gates: ['FUNDING'], reason, context: 'VISIT_PLAN_ACTIVATION', createdById: 'm1' }));
    const days = (data.expiresAt.getTime() - Date.now()) / 86_400_000;
    expect(Math.round(days)).toBe(DEFAULT_CARE_START_READINESS_POLICY.overrideValidDays);
    expect(audit.logAudit).toHaveBeenCalledWith(
      expect.objectContaining({ tx, action: 'care_start_readiness_overridden', recordId: 'su1', metadata: expect.objectContaining({ reason }) }),
    );
  });

  describe('guardStatusChange (every status change route)', () => {
    const status = (code: string) => tx.serviceUserStatus.findUnique.mockResolvedValue({ code, name: code });

    it('leaving Discharged is re-admission only', async () => {
      status('PRE_ADMISSION');
      const err = await service.guardStatusChange(tx, manager, 'su1', { fromCode: 'DISCHARGED', toStatusId: 's' }).catch((e) => e);
      expect(err.getResponse().code).toBe('CARE_START_TERMINAL_STATUS');
    });

    it('never Active from Deceased', async () => {
      status('ACTIVE');
      const err = await service.guardStatusChange(tx, manager, 'su1', { fromCode: 'DECEASED', toStatusId: 's' }).catch((e) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect(evaluate).not.toHaveBeenCalled();
    });

    it('a change to Active runs the readiness check; other changes do not', async () => {
      status('ON_HOLD');
      expect(await service.guardStatusChange(tx, coordinator, 'su1', { fromCode: 'ACTIVE', toStatusId: 's' })).toBeNull();
      status('ACTIVE');
      evaluate.mockResolvedValue(result());
      await expect(service.guardStatusChange(tx, coordinator, 'su1', { fromCode: 'PRE_ADMISSION', toStatusId: 's' })).rejects.toBeInstanceOf(ConflictException);
      evaluate.mockResolvedValue(result({ blocking: [] }));
      expect((await service.guardStatusChange(tx, coordinator, 'su1', { fromCode: 'PRE_ADMISSION', toStatusId: 's' }))!.ready).toBe(true);
    });

    it('a new person created as Active is checked too', async () => {
      status('ACTIVE');
      evaluate.mockResolvedValue(result({ blocking: ['ASSESSMENT'] }));
      await expect(service.guardStatusChange(tx, coordinator, 'su1', { fromCode: null, toStatusId: 's', isNew: true })).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('rostering', () => {
    it('Pre-admission people and unmet hard gates block the rota; ready Active people do not', async () => {
      jest.spyOn(service, 'evaluateMany').mockResolvedValue(
        new Map([
          ['pre', result({ serviceUserId: 'pre', blocking: [], rosterableStatus: false })],
          ['gap', result({ serviceUserId: 'gap', rosterableStatus: true, status: { code: 'ACTIVE', name: 'Active' } })],
          ['ok', result({ serviceUserId: 'ok', blocking: [], rosterableStatus: true, status: { code: 'ACTIVE', name: 'Active' } })],
        ]),
      );
      const m = await service.rosterBlockers(tx, ['pre', 'gap', 'ok']);
      expect(m.get('pre')).toEqual(['Pre-admission people are not put on the rota']);
      expect(m.get('gap')).toEqual(['Funding: No funding line in force']);
      expect(m.get('ok')).toEqual([]);
      await expect(service.assertCanRoster(tx, 'gap')).rejects.toBeInstanceOf(ConflictException);
    });

    it('a person Active since before the policy keeps their visits; their gaps come back as warnings', async () => {
      jest.spyOn(service, 'evaluateMany').mockResolvedValue(
        new Map([['old', result({ serviceUserId: 'old', rosterableStatus: true, establishedBeforePolicy: true, status: { code: 'ACTIVE', name: 'Active' } })]]),
      );
      const { blockers, warnings } = await service.rosterCheck(tx, ['old']);
      expect(blockers.get('old')).toEqual([]);
      expect(warnings.get('old')).toEqual(['Funding: No funding line in force (care started before the readiness policy)']);
    });
  });

  describe('policy', () => {
    it('saves a valid policy with an audit entry and refuses an invalid one', async () => {
      await expect(service.updatePolicy(manager, { gates: { FUNDING: 'SOMETIMES' } } as never)).rejects.toBeInstanceOf(BadRequestException);
      const res = await service.updatePolicy(manager, { gates: { CARE_PLAN: 'BLOCK' } } as never);
      expect(res.data.gates.CARE_PLAN).toBe('BLOCK');
      expect(res.data.gates.FUNDING).toBe('BLOCK');
      expect(tx.organisationGeneralSettings.update).toHaveBeenCalled();
      expect(audit.logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'care_start_readiness_policy_updated' }));
    });

    it('changes only the fields sent: an undefined field from the form keeps the saved value', async () => {
      tx.organisationGeneralSettings.findFirst.mockResolvedValue({
        id: 'org', careStartReadinessPolicy: { enforceFrom: '2026-12-06', overrideReasonMinLength: 40 }, timezone: 'Europe/London',
      });
      const res = await service.updatePolicy(manager, { gates: { CARE_PLAN: 'BLOCK' }, enforceFrom: undefined, overrideReasonMinLength: undefined } as never);
      expect(res.data.enforceFrom).toBe('2026-12-06');
      expect(res.data.overrideReasonMinLength).toBe(40);
    });
  });

  it('revoking an override is guarded on its state (409 when already revoked)', async () => {
    tx.careStartReadinessOverride.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.revokeOverride(manager, 'su1', 'ov1', 'Funding refused after all')).rejects.toBeInstanceOf(ConflictException);
    await expect(service.revokeOverride(coordinator, 'su1', 'ov1', 'Funding refused after all')).rejects.toBeInstanceOf(ForbiddenException);
  });
});
