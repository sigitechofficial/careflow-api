import { UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { JwtService } from '@nestjs/jwt';
import { fakeSignInLock, fakeTwoStep } from './sign-in-lock/sign-in-lock.testing';
import { AuthService } from './auth.service';
import type { AuditLogsService } from '../audit-logs/audit-logs.service';
import type { TemporaryInspectorsService } from '../temporary-inspectors/temporary-inspectors.service';

/** SET-2: General settings › Optional › Allow inspector login decides whether inspectors can sign in at all. */
describe('Temporary inspector sign-in and the Allow inspector login setting', () => {
  function setup(allowed: boolean) {
    const auditLogs = {
      getRequestMeta: jest.fn(() => ({
        ipAddress: '2.2.2.2',
        userAgent: 'jest',
      })),
      logFailedLogin: jest.fn(),
    };
    const inspectors = {
      isInspectorLoginAllowed: jest.fn().mockResolvedValue(allowed),
      findByUsernameForLogin: jest.fn().mockResolvedValue(null),
    };
    const service = new AuthService(
      {} as never,
      {} as JwtService,
      { get: () => undefined } as unknown as ConfigService,
      auditLogs as unknown as AuditLogsService,
      inspectors as unknown as TemporaryInspectorsService,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      fakeSignInLock() as never,
      fakeTwoStep() as never,
    );
    return { service, auditLogs, inspectors };
  }

  it('off: refused with the reason, before any account is looked up, and the attempt is audited', async () => {
    const { service, auditLogs, inspectors } = setup(false);
    await expect(
      service.temporaryInspectorLogin(
        { username: 'abeeha.inspector', password: 'x' },
        {} as never,
      ),
    ).rejects.toThrow(
      new UnauthorizedException(
        'Inspector sign-in is switched off by the care provider.',
      ),
    );
    expect(inspectors.findByUsernameForLogin).not.toHaveBeenCalled();
    expect(auditLogs.logFailedLogin).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'temporary_inspector',
        reason: 'switched_off',
        identifier: 'abeeha.inspector',
      }),
    );
  });

  it('on: the normal checks run (an unknown username is still "Invalid credentials")', async () => {
    const { service, inspectors } = setup(true);
    await expect(
      service.temporaryInspectorLogin(
        { username: 'abeeha.inspector', password: 'x' },
        {} as never,
      ),
    ).rejects.toThrow(new UnauthorizedException('Invalid credentials'));
    expect(inspectors.findByUsernameForLogin).toHaveBeenCalledWith(
      'abeeha.inspector',
    );
  });
});
