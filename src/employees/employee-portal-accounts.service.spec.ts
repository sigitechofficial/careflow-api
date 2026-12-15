import { NotFoundException } from '@nestjs/common';
import { EmployeePortalAccountsService } from './employee-portal-accounts.service';

describe('EmployeePortalAccountsService session helpers', () => {
  const prisma = {
    employeePortalAccount: {
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    employee: {
      findFirst: jest.fn(),
    },
    employeePersonalDetail: {
      findFirst: jest.fn(),
    },
    authSession: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      count: jest.fn().mockResolvedValue(0),
    },
    // SET-2: shift-time sign-in status on the office view (not restricted, never refused).
    organisationGeneralSettings: {
      findFirst: jest.fn().mockResolvedValue(null),
    },
    auditLog: { findFirst: jest.fn().mockResolvedValue(null) },
  };
  const auditLogs = { logSecurityEvent: jest.fn() };
  let service: EmployeePortalAccountsService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new EmployeePortalAccountsService(
      prisma as never,
      auditLogs as never,
    );
  });

  it('getAdminStatus reports an active session from the refresh hash', async () => {
    prisma.employee.findFirst.mockResolvedValue({ id: 'emp-1' });
    prisma.employeePortalAccount.findFirst.mockResolvedValue({
      id: 'acct-1',
      email: 'carer@example.com',
      isEnabled: true,
      lastLoginAt: new Date('2026-09-15T10:00:00.000Z'),
      lastSeenAt: new Date('2026-09-15T11:00:00.000Z'),
      lastLoginUserAgent: 'Dart/3.5',
      refreshTokenHash: 'hash',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await expect(service.getAdminStatus('emp-1')).resolves.toMatchObject({
      configured: true,
      hasActiveSession: true,
      lastLoginUserAgent: 'Dart/3.5',
      lastLoginAt: '2026-09-15T10:00:00.000Z',
      lastSeenAt: '2026-09-15T11:00:00.000Z',
    });
  });

  it('revokeSession clears the refresh hash and last seen', async () => {
    prisma.employee.findFirst.mockResolvedValue({ id: 'emp-1' });
    prisma.employeePortalAccount.findFirst
      .mockResolvedValueOnce({ id: 'acct-1', employeeId: 'emp-1' })
      .mockResolvedValueOnce({
        id: 'acct-1',
        email: 'carer@example.com',
        isEnabled: true,
        lastLoginAt: new Date('2026-09-15T10:00:00.000Z'),
        lastSeenAt: null,
        lastLoginUserAgent: 'Dart/3.5',
        refreshTokenHash: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    prisma.employeePortalAccount.update.mockResolvedValue({});

    const status = await service.revokeSession('admin-1', 'emp-1');

    expect(prisma.employeePortalAccount.update).toHaveBeenCalledWith({
      where: { id: 'acct-1' },
      data: {
        refreshTokenHash: null,
        lastSeenAt: null,
        updatedById: 'admin-1',
      },
    });
    // Every phone is signed out, and told the office did it.
    expect(prisma.authSession.updateMany).toHaveBeenCalledWith({
      where: { kind: 'EMPLOYEE_APP', accountId: 'acct-1', revokedAt: null },
      data: { revokedAt: expect.any(Date), revokedReason: 'ENDED_BY_OFFICE' },
    });
    expect(auditLogs.logSecurityEvent).toHaveBeenCalled();
    expect(status.hasActiveSession).toBe(false);
  });

  it('revokeSession fails when the portal account is missing', async () => {
    prisma.employee.findFirst.mockResolvedValue({ id: 'emp-1' });
    prisma.employeePortalAccount.findFirst.mockResolvedValue(null);
    await expect(
      service.revokeSession('admin-1', 'emp-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

/** SET-2: General settings › Restrict login to shift times: the office's per-carer override and note. */
describe('EmployeePortalAccountsService shift sign-in override', () => {
  function setup(
    settings: { restrictLoginToShiftTimes: boolean } | null,
    refused: unknown = null,
  ) {
    const account = {
      id: 'acct-abeeha',
      email: 'abeeha.carer@example.test',
      isEnabled: true,
      shiftLoginOverrideUntil: null as Date | null,
      shiftLoginOverrideReason: null as string | null,
      lastLoginAt: null,
      lastSeenAt: null,
      lastLoginUserAgent: null,
      refreshTokenHash: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const tx = {
      employeePortalAccount: { update: jest.fn().mockResolvedValue({}) },
    };
    const prisma = {
      employee: { findFirst: jest.fn().mockResolvedValue({ id: 'emp-1' }) },
      employeePortalAccount: {
        findFirst: jest.fn().mockResolvedValue(account),
      },
      authSession: { count: jest.fn().mockResolvedValue(0) },
      organisationGeneralSettings: {
        findFirst: jest.fn().mockResolvedValue(settings),
      },
      auditLog: { findFirst: jest.fn().mockResolvedValue(refused) },
      $transaction: jest.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const auditLogs = { logAudit: jest.fn().mockResolvedValue(undefined) };
    const service = new EmployeePortalAccountsService(
      prisma as never,
      auditLogs as never,
    );
    return { service, prisma, tx, auditLogs, account };
  }

  it('office view: says whether shift times apply and why the last sign-in was refused', async () => {
    const { service } = setup(
      { restrictLoginToShiftTimes: true },
      {
        createdAt: new Date('2026-12-15T07:00:00Z'),
        metadata: {
          shiftRefusal: 'NO_VISITS_TODAY',
          message: 'You have no visits today…',
        },
      },
    );
    const status = await service.getAdminStatus('emp-1');
    expect(status.shiftLogin).toEqual({
      restricted: true,
      overrideUntil: null,
      overrideReason: null,
      lastRefused: {
        at: '2026-12-15T07:00:00.000Z',
        reason: 'NO_VISITS_TODAY',
        message: 'You have no visits today…',
      },
    });
  });

  it('letting a carer in: saved with who and why, and audited', async () => {
    const { service, tx, auditLogs } = setup({
      restrictLoginToShiftTimes: true,
    });
    const until = new Date(Date.now() + 3 * 3_600_000).toISOString();
    await service.setShiftLoginOverride('u-office', 'emp-1', {
      until,
      reason: 'Abeeha covering an extra visit',
    });
    expect(tx.employeePortalAccount.update).toHaveBeenCalledWith({
      where: { id: 'acct-abeeha' },
      data: expect.objectContaining({
        shiftLoginOverrideUntil: new Date(until),
        shiftLoginOverrideById: 'u-office',
        shiftLoginOverrideReason: 'Abeeha covering an extra visit',
      }) as unknown,
    });
    expect(auditLogs.logAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'shift_login_override_set',
        recordId: 'acct-abeeha',
        userId: 'u-office',
      }),
    );
  });

  it('ending it: cleared and audited', async () => {
    const { service, tx, auditLogs } = setup({
      restrictLoginToShiftTimes: true,
    });
    await service.setShiftLoginOverride('u-office', 'emp-1', { until: null });
    expect(tx.employeePortalAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          shiftLoginOverrideUntil: null,
        }) as unknown,
      }),
    );
    expect(auditLogs.logAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'shift_login_override_cleared' }),
    );
  });

  it('a time in the past or more than 7 days ahead is refused', async () => {
    const { service } = setup(null);
    await expect(
      service.setShiftLoginOverride('u', 'emp-1', {
        until: new Date(Date.now() - 60_000).toISOString(),
      }),
    ).rejects.toThrow('next 7 days');
    await expect(
      service.setShiftLoginOverride('u', 'emp-1', {
        until: new Date(Date.now() + 8 * 86_400_000).toISOString(),
      }),
    ).rejects.toThrow('next 7 days');
  });
});
