/**
 * RP-20: a funding line's status moves only through commands with a transition table; approve and
 * resume go through the RP-37 maker / checker mechanism; nothing sets a status directly.
 */
import 'reflect-metadata';
import { ConflictException, ValidationPipe } from '@nestjs/common';
import { FundingStatus, Prisma } from '@prisma/client';
import { CreateServiceUserFundingDto } from './dto/create-service-user-funding.dto';
import { UpdateServiceUserFundingDto } from './dto/update-service-user-funding.dto';
import { ServiceUserFundingService } from './service-user-funding.service';
import {
  assertFundingApprovable,
  assertFundingEndable,
  assertFundingRejectable,
  assertFundingResumable,
  assertFundingSuspendable,
  fundingApprovalSnapshot,
} from './funding-transitions.util';

const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
const FT = '11111111-1111-4111-8111-111111111111';

describe('RP-20 funding status is not a field', () => {
  it('sending status on create or update is refused (400)', async () => {
    await expect(
      pipe.transform({ fundingTypeId: FT, status: 'ACTIVE' }, { type: 'body', metatype: CreateServiceUserFundingDto }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(pipe.transform({ status: 'ACTIVE' }, { type: 'body', metatype: UpdateServiceUserFundingDto })).rejects.toMatchObject({
      status: 400,
    });
    await expect(pipe.transform({ fundingTypeId: FT }, { type: 'body', metatype: CreateServiceUserFundingDto })).resolves.toBeTruthy();
  });
});

describe('RP-20 funding transition table', () => {
  const all = Object.values(FundingStatus);
  const allowed = (fn: (s: FundingStatus) => void) =>
    all.filter((s) => {
      try {
        fn(s);
        return true;
      } catch (e) {
        expect(e).toBeInstanceOf(ConflictException);
        return false;
      }
    });

  it('approve and reject only from Pending / Unknown; an Ended line is never approved', () => {
    expect(allowed(assertFundingApprovable).sort()).toEqual(['PENDING', 'UNKNOWN']);
    expect(allowed(assertFundingRejectable).sort()).toEqual(['PENDING', 'UNKNOWN']);
  });

  it('suspend only Approved / Active; resume only Suspended; end anything not Ended or Rejected', () => {
    expect(allowed(assertFundingSuspendable).sort()).toEqual(['ACTIVE', 'APPROVED']);
    expect(allowed(assertFundingResumable)).toEqual(['SUSPENDED']);
    expect(allowed(assertFundingEndable).sort()).toEqual(['ACTIVE', 'APPROVED', 'PENDING', 'SUSPENDED', 'UNKNOWN']);
  });

  it('the refusal says what the line is and what it can be', () => {
    expect(() => assertFundingApprovable(FundingStatus.ENDED)).toThrow(
      'A ended funding line cannot be approved. It can be approved only when it is pending or unknown.',
    );
  });
});

describe('RP-20 funding commands', () => {
  const line = (over: Record<string, unknown> = {}) => ({
    id: 'f-1',
    serviceUserId: 'su-1',
    status: FundingStatus.ACTIVE,
    fundingTypeId: FT,
    funderId: 'funder-1',
    fundingRouteId: null,
    startDate: new Date('2026-01-01'),
    endDate: null,
    weeklyBudget: new Prisma.Decimal('300.00'),
    hourlyRate: null,
    contributionAmount: null,
    splitPercent: null,
    splitPriority: 1,
    purchaseOrderNumber: null,
    defaultChargeCardId: null,
    notes: null,
    createdById: 'maker',
    updatedById: 'maker',
    packageName: null,
    funder: { name: 'Kent County Council' },
    ...over,
  });

  function setup(row: Record<string, unknown>) {
    const state = { row: { ...row } };
    const tx: any = {
      $executeRaw: jest.fn(async () => 1),
      $queryRaw: jest.fn(async () => []),
      serviceUserFunding: {
        updateMany: jest.fn(async ({ where, data }: any) => {
          if (where.status !== state.row.status) return { count: 0 };
          Object.assign(state.row, data);
          return { count: 1 };
        }),
        findUniqueOrThrow: jest.fn(async () => state.row),
        findMany: jest.fn(async () => []),
      },
      serviceUser: { findFirst: jest.fn(async () => ({ currentFundingId: null, locationId: 'loc-1', firstName: 'Ann', lastName: 'Lee' })) },
    };
    const prisma: any = {
      ...tx,
      serviceUserFunding: { ...tx.serviceUserFunding, findFirst: jest.fn(async () => state.row) },
      $transaction: jest.fn(async (fn: any) => fn(tx)),
    };
    const audit = { logAudit: jest.fn(async () => undefined) };
    const orgScope = { fromRequestUser: () => ({ locationIds: null }), assertServiceUserInScope: jest.fn(async () => undefined) };
    const approvals = {
      supersedePending: jest.fn(async () => 0),
      request: jest.fn(async () => ({ outcome: 'PENDING', request: { id: 'req-1' } })),
    };
    const recon = { reEvaluateForServiceUser: jest.fn(async () => undefined) };
    const svc = new ServiceUserFundingService(prisma, audit as never, recon as never, orgScope as never, approvals as never);
    jest.spyOn(svc as any, 'loadFundingOrThrow').mockImplementation(async () => ({ ...state.row }));
    jest.spyOn(svc as any, 'ensurePrimaryFunding').mockResolvedValue(undefined);
    return { svc, state, approvals, audit };
  }

  const actor: any = { id: 'manager', roles: [], permissions: [] };

  it('suspend: Active -> Suspended with the reason on the line, an audit entry, and any waiting approval superseded', async () => {
    const { svc, state, approvals, audit } = setup(line());
    jest.spyOn(require('../billing/funding-contract.util'), 'assertFundingSplitCoverage').mockResolvedValue(undefined);
    await svc.suspendFunding(actor, 'su-1', 'f-1', { reason: 'In hospital from 3 Dec' });
    expect(state.row.status).toBe(FundingStatus.SUSPENDED);
    expect(state.row.notes).toBe('Suspended: In hospital from 3 Dec');
    expect(approvals.supersedePending).toHaveBeenCalledWith(expect.anything(), 'FUNDING', 'f-1', 'manager', 'The line was suspended');
    expect(audit.logAudit).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ from: 'ACTIVE', to: 'SUSPENDED' }) }));
  });

  it('reject an Active line: 409, nothing written', async () => {
    const { svc, state } = setup(line());
    await expect(svc.rejectFunding(actor, 'su-1', 'f-1', { reason: 'Funder declined' })).rejects.toBeInstanceOf(ConflictException);
    expect(state.row.status).toBe(FundingStatus.ACTIVE);
  });

  it('approve an Ended line: 409 before anything is asked', async () => {
    const { svc, approvals } = setup(line({ status: FundingStatus.ENDED }));
    await expect(svc.approveFunding(actor, 'su-1', 'f-1', {})).rejects.toBeInstanceOf(ConflictException);
    expect(approvals.request).not.toHaveBeenCalled();
  });

  it('approve a Pending line: asked through the maker / checker mechanism with the line\'s preparers', async () => {
    const { svc, approvals } = setup(line({ status: FundingStatus.PENDING, updatedById: 'editor', createdById: 'maker' }));
    const out = await svc.approveFunding(actor, 'su-1', 'f-1', { approvalReference: 'KCC-77' });
    expect(out.approval).toEqual({ outcome: 'PENDING', requestId: 'req-1' });
    expect(approvals.request).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        kind: 'FUNDING',
        subjectId: 'f-1',
        preparedByIds: ['editor', 'maker'],
        actorApproves: true,
        amount: new Prisma.Decimal('300.00'),
        snapshot: expect.objectContaining({ action: 'APPROVE', approvalReference: 'KCC-77', weeklyBudget: '300.00' }),
      }),
    );
  });

  it('resume a Suspended line: asked for approval (action RESUME), never written directly', async () => {
    const { svc, state, approvals } = setup(line({ status: FundingStatus.SUSPENDED }));
    await svc.resumeFunding(actor, 'su-1', 'f-1', { notes: 'Home from hospital' });
    expect(state.row.status).toBe(FundingStatus.SUSPENDED);
    expect(approvals.request).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: 'FUNDING', snapshot: expect.objectContaining({ action: 'RESUME', status: 'SUSPENDED' }) }),
    );
  });

  it('the snapshot changes when anything the checker approves changes', () => {
    const a = fundingApprovalSnapshot(line() as never, { approvalReference: null, notes: null });
    const b = fundingApprovalSnapshot(line({ weeklyBudget: new Prisma.Decimal('310.00') }) as never, { approvalReference: null, notes: null });
    expect(a).not.toEqual(b);
  });
});

describe('RP-20 / L4-M5-013 unapproved funding is never invoiced', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { invoiceFundingOn, invoiceFundingIssue } = require('../billing/funding-at-date.util');
  const dayOf = (d: Date) => d.toISOString().slice(0, 10);
  const line = (status: string) => ({
    id: status,
    status,
    isActive: true,
    startDate: new Date('2026-01-01'),
    endDate: null,
    createdAt: new Date('2026-01-01'),
    funder: { name: `Funder ${status}` },
  });

  it('a Pending (or Unknown) line covering the day does not bill; the visit says it waits for approval', () => {
    const onDay = invoiceFundingOn([line('PENDING'), line('UNKNOWN')], '2026-03-02', dayOf);
    expect(onDay.inForce).toEqual([]);
    expect(onDay.awaitingApproval.map((l: { id: string }) => l.id)).toEqual(['PENDING', 'UNKNOWN']);
    expect(invoiceFundingIssue(onDay, (l: { funder: { name: string } }) => l.funder.name)).toContain('waiting for approval');
  });

  it('an Approved or Active line bills', () => {
    const onDay = invoiceFundingOn([line('ACTIVE'), line('APPROVED')], '2026-03-02', dayOf);
    expect(onDay.inForce.map((l: { id: string }) => l.id)).toEqual(['ACTIVE', 'APPROVED']);
  });
});
