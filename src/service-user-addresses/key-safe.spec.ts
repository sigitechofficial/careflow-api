/**
 * RP-41: key-safe codes are encrypted at rest, masked in office responses, revealed only through the
 * logged endpoint (dedicated permission, branch-scoped), and still reach the carer at the visit.
 */
import { NotFoundException } from '@nestjs/common';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import { stripSecretFields } from '../common/security/secret-fields';
import { isEncryptedFieldValue } from '../common/utils/field-encryption.util';
import { employeeAppAccessPayload, employeeAppKeySafePayload } from '../employee-app/employee-app-access.util';
import { encryptPlainKeySafeCodes } from './key-safe-encryption.backfill';
import { KEY_SAFE_MASK, encryptKeySafeCode, keySafePresentation, redactKeySafeForAudit, revealKeySafeCode } from './key-safe.util';
import { ServiceUserAddressesService } from './service-user-addresses.service';

const admin: any = { id: 'admin', roles: ['Admin'], roleKeys: ['ADMIN'], permissions: [], accountKind: 'user', assignedLocationIds: null };
const branchA: any = { id: 'u-a', roles: ['Manager'], roleKeys: ['MANAGER'], permissions: [], accountKind: 'user', assignedLocationIds: ['loc-a'] };

describe('key-safe code at rest', () => {
  it('is stored as enc:v1: and read back in plain text; empty clears; already-encrypted is kept', () => {
    const stored = encryptKeySafeCode(' 1234 ')!;
    expect(isEncryptedFieldValue(stored)).toBe(true);
    expect(stored).not.toContain('1234');
    expect(revealKeySafeCode(stored)).toBe('1234');
    expect(encryptKeySafeCode('  ')).toBeNull();
    expect(encryptKeySafeCode(null)).toBeNull();
    expect(encryptKeySafeCode(stored)).toBe(stored);
    expect(revealKeySafeCode('9876')).toBe('9876'); // legacy plain text until the backfill runs
  });

  it('is masked for the office and never written to the audit log', () => {
    expect(keySafePresentation(encryptKeySafeCode('1234'))).toEqual({ hasKeySafeNumber: true, keySafeNumberMasked: KEY_SAFE_MASK });
    expect(keySafePresentation(null)).toEqual({ hasKeySafeNumber: false, keySafeNumberMasked: null });
    expect(redactKeySafeForAudit({ id: 'a', keySafeNumber: 'enc:v1:x' })).toEqual({ id: 'a', keySafeNumber: '[recorded]' });
  });

  it('is stripped from every response by the safety net, at any depth', () => {
    const out = stripSecretFields({ data: { address: { postcode: 'SE1', keySafeNumber: 'enc:v1:x' } } });
    expect(out).toEqual({ data: { address: { postcode: 'SE1' } } });
  });

  it('still reaches the carer at the visit (Care app access path decrypts)', () => {
    const addr = { addressLine1: '1 High St', keySafeNumber: encryptKeySafeCode('4321') };
    expect(employeeAppKeySafePayload(addr)?.code).toBe('4321');
    expect(employeeAppAccessPayload(addr)?.keySafeCode).toBe('4321');
  });
});

describe('data migration: encryptPlainKeySafeCodes', () => {
  it('encrypts plain-text codes only, guarded on the value read, and is idempotent', async () => {
    const rows = [
      { id: 'a', keySafeNumber: '1111' },
      { id: 'b', keySafeNumber: '   ' },
    ];
    const db: any = {
      serviceUserAddress: {
        findMany: jest.fn().mockResolvedValueOnce(rows).mockResolvedValue([]),
        updateMany: jest.fn(() => Promise.resolve({ count: 1 })),
      },
    };
    await expect(encryptPlainKeySafeCodes(db)).resolves.toBe(2);
    expect(db.serviceUserAddress.findMany.mock.calls[0][0].where).toEqual({
      keySafeNumber: { not: null },
      NOT: { keySafeNumber: { startsWith: 'enc:v1:' } },
    });
    const [first, second] = db.serviceUserAddress.updateMany.mock.calls.map((c: any[]) => c[0]);
    expect(first.where).toEqual({ id: 'a', keySafeNumber: '1111' });
    expect(revealKeySafeCode(first.data.keySafeNumber)).toBe('1111');
    expect(second.data.keySafeNumber).toBeNull();
    await expect(encryptPlainKeySafeCodes(db)).resolves.toBe(0);
  });
});

describe('ServiceUserAddressesService (RP-41)', () => {
  let prisma: any;
  let audit: { logAudit: jest.Mock; logDataAccess: jest.Mock };
  let service: ServiceUserAddressesService;
  const storedCode = encryptKeySafeCode('2468');

  beforeEach(() => {
    prisma = {
      serviceUser: {
        findFirst: jest.fn(({ where }: { where: { id: string } }) =>
          Promise.resolve(
            where.id === 'su-b' ? { id: 'su-b', locationId: 'loc-b', assignments: [] } : { id: where.id, locationId: 'loc-a', assignments: [] },
          ),
        ),
      },
      serviceUserAddress: {
        findFirst: jest.fn(() => Promise.resolve({ id: 'addr-1', postcode: 'SE1', keySafeNumber: storedCode })),
        upsert: jest.fn(({ create, update }: any) => Promise.resolve({ id: 'addr-1', postcode: 'SE1', ...create, ...update })),
      },
      $transaction: jest.fn((fn: (tx: unknown) => unknown) => fn(prisma)),
    };
    audit = { logAudit: jest.fn(), logDataAccess: jest.fn() };
    service = new ServiceUserAddressesService(prisma, audit as never, new OrgScopeService(prisma));
  });

  it('GET returns the code masked, never the stored value', async () => {
    const { data } = await service.get(admin, 'su-a');
    expect(data).toEqual(expect.objectContaining({ postcode: 'SE1', hasKeySafeNumber: true, keySafeNumberMasked: KEY_SAFE_MASK }));
    expect(data).not.toHaveProperty('keySafeNumber');
  });

  it('saving stores ciphertext, answers masked, and audits without the code', async () => {
    const res = await service.upsert(admin, 'su-a', { keySafeNumber: '1357' } as never);
    const write = prisma.serviceUserAddress.upsert.mock.calls[0][0];
    expect(isEncryptedFieldValue(write.update.keySafeNumber)).toBe(true);
    expect(isEncryptedFieldValue(write.create.keySafeNumber)).toBe(true);
    expect(revealKeySafeCode(write.update.keySafeNumber)).toBe('1357');
    expect(res.data).not.toHaveProperty('keySafeNumber');
    const logged = JSON.stringify(audit.logAudit.mock.calls);
    expect(logged).not.toContain('1357');
    expect(logged).not.toContain('enc:v1:');
  });

  it('reveal returns the plain code and writes a data access log and an audit entry', async () => {
    const res = await service.revealKeySafe(admin, 'su-a', { ipAddress: '1.2.3.4' } as never);
    expect(res).toEqual({ data: { keySafeCode: '2468' } });
    expect(audit.logDataAccess).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'admin', recordType: 'ServiceUserAddress', recordId: 'addr-1', accessType: 'VIEW' }),
    );
    expect(audit.logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'service_user_key_safe_revealed' }));
    expect(JSON.stringify(audit.logDataAccess.mock.calls)).not.toContain('2468');
  });

  it('reveal is branch-scoped: 404 and nothing logged for another branch’s person', async () => {
    await expect(service.revealKeySafe(branchA, 'su-b')).rejects.toBeInstanceOf(NotFoundException);
    expect(audit.logDataAccess).not.toHaveBeenCalled();
    expect(prisma.serviceUserAddress.findFirst).not.toHaveBeenCalled();
  });
});
