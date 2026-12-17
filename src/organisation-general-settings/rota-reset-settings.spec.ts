/**
 * RP-90: the rota reset switch and notice window live in Settings > General > Dom Care, default OFF,
 * can only be changed by people who can edit General settings (the route also admits lookups.manage),
 * and every change is audited in the same transaction.
 */
import { ForbiddenException } from '@nestjs/common';
import { OrganisationGeneralSettingsService } from './organisation-general-settings.service';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { clampRotaResetNoticeHours, rotaResetPolicyFromRow } from './rota-reset-settings.util';

const existing = {
  id: '00000000-0000-4000-8000-000000000002',
  domRotaResetEnabled: false,
  domRotaResetNoticeHours: 24,
  domCheckInGpsEnabled: true,
  domCheckInManualEnabled: true,
  domCheckInNfcEnabled: false,
  domCheckInQrEnabled: false,
  updatedAt: new Date('2026-12-01T09:00:00Z'),
};

function setup() {
  const prisma = {
    organisationGeneralSettings: {
      findUnique: jest.fn(async () => existing),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...existing, ...data })),
    },
    scheduleArea: { findMany: jest.fn(async () => []) },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(async (fn: (tx: typeof prisma) => unknown) => fn(prisma));
  const audit = { logAudit: jest.fn(async () => ({})) };
  return { prisma, audit, service: new OrganisationGeneralSettingsService(prisma as never, audit as never, { isConfigured: () => true } as never) };
}

const SETTINGS_EDITOR = { id: 'admin', roles: ['Admin'], roleKeys: ['ADMIN'], permissions: ['settings.general.update'] };
const LOOKUPS_ONLY = { id: 'lk', roles: ['Office Administrator'], permissions: ['lookups.manage'] };

describe('RP-90 rota reset settings', () => {
  it('defaults to OFF with a 24 hour notice window, clamped to 0..168', () => {
    expect(rotaResetPolicyFromRow(null)).toEqual({ enabled: false, noticeHours: 24 });
    expect(clampRotaResetNoticeHours(-5)).toBe(0);
    expect(clampRotaResetNoticeHours(500)).toBe(168);
  });

  it('someone who only has lookups.manage cannot change the rota reset settings', async () => {
    const { service, prisma, audit } = setup();
    await expect(service.update(LOOKUPS_ONLY, { domRotaResetEnabled: true })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.update(LOOKUPS_ONLY, { domRotaResetNoticeHours: 0 })).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.organisationGeneralSettings.update).not.toHaveBeenCalled();
    expect(audit.logAudit).not.toHaveBeenCalled();
  });

  it('someone with lookups.manage can still save other settings, or resend the same rota reset values, with no rota audit row', async () => {
    const { service, audit } = setup();
    await service.update(LOOKUPS_ONLY, { domMaxBackfillDays: 7, domRotaResetEnabled: false });
    expect(audit.logAudit).not.toHaveBeenCalled();
  });

  it('a General settings editor can turn it on; the change is audited in the same transaction with old and new values', async () => {
    const { service, audit } = setup();
    await service.update(SETTINGS_EDITOR, { domRotaResetEnabled: true, domRotaResetNoticeHours: 48 });
    expect(audit.logAudit).toHaveBeenCalledTimes(1);
    expect((audit.logAudit.mock.calls[0] as unknown[])[0]).toEqual(
      expect.objectContaining({
        tx: expect.anything(),
        userId: 'admin',
        action: AuditAction.ROTA_RESET_SETTINGS_CHANGED,
        oldValues: { domRotaResetEnabled: false, domRotaResetNoticeHours: 24 },
        newValues: { domRotaResetEnabled: true, domRotaResetNoticeHours: 48 },
      }),
    );
  });
});

describe('JRY-183 visit reset settings', () => {
  it('only a General settings editor changes them; the change is audited with old and new values', async () => {
    const lookups = setup();
    await expect(lookups.service.update(LOOKUPS_ONLY, { domVisitResetEnabled: false })).rejects.toThrow(/visit reset settings/);
    await expect(lookups.service.update(LOOKUPS_ONLY, { domVisitResetWindowHours: 24 })).rejects.toThrow(/visit reset settings/);

    const { service, audit } = setup();
    await service.update(SETTINGS_EDITOR, { domVisitResetEnabled: false, domVisitResetWindowHours: 24 });
    expect(audit.logAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: AuditAction.VISIT_RESET_SETTINGS_CHANGED,
        oldValues: { domVisitResetEnabled: true, domVisitResetWindowHours: 72 },
        newValues: { domVisitResetEnabled: false, domVisitResetWindowHours: 24 },
      }),
    );
  });
});
