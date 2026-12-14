/**
 * RP-41 (follow-up): the old DOM Care and legacy initial assessment door codes get the same treatment as
 * the key-safe code: encrypted at rest, masked in responses, revealed only with the reveal permission
 * (branch-scoped, logged), and encrypted by the backfill.
 */
import { NotFoundException } from '@nestjs/common';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import { stripSecretFields } from '../common/security/secret-fields';
import { isEncryptedFieldValue } from '../common/utils/field-encryption.util';
import { ServiceUserDomCareService } from '../service-user-dom-care/service-user-dom-care.service';
import { ServiceUserInitialAssessmentService } from '../service-user-initial-assessment/service-user-initial-assessment.service';
import { encryptPlainAccessCodes } from './key-safe-encryption.backfill';
import { KEY_SAFE_MASK, doorCodePresentation, encryptKeySafeCode, revealKeySafeCode } from './key-safe.util';

const admin: any = { id: 'admin', roles: ['Admin'], roleKeys: ['ADMIN'], permissions: [], accountKind: 'user', assignedLocationIds: null };
const branchA: any = { id: 'u-a', roles: ['Manager'], roleKeys: ['MANAGER'], permissions: [], accountKind: 'user', assignedLocationIds: ['loc-a'] };
const stored = encryptKeySafeCode('7777');

function prismaMock() {
  return {
    serviceUser: {
      findFirst: jest.fn(({ where }: { where: { id: string } }) =>
        Promise.resolve({ id: where.id, locationId: where.id === 'su-b' ? 'loc-b' : 'loc-a', assignments: [] }),
      ),
    },
    serviceUserDomCare: { findUnique: jest.fn(() => Promise.resolve({ id: 'dom-1', doorCode: stored })) },
    serviceUserInitialAssessment: { findUnique: jest.fn(() => Promise.resolve({ id: 'ia-1', doorCode: stored })) },
  } as any;
}

describe('door code presentation and safety net', () => {
  it('is masked, and stripped from any response by name', () => {
    expect(doorCodePresentation(stored)).toEqual({ hasDoorCode: true, doorCodeMasked: KEY_SAFE_MASK });
    expect(doorCodePresentation(null)).toEqual({ hasDoorCode: false, doorCodeMasked: null });
    expect(stripSecretFields({ data: { doorCode: stored, accessRisks: 'dog' } })).toEqual({ data: { accessRisks: 'dog' } });
  });
});

describe.each([
  ['DOM Care', (p: any, a: any) => new ServiceUserDomCareService(p, a, new OrgScopeService(p)), 'ServiceUserDomCare', 'dom-1'],
  ['legacy initial assessment', (p: any, a: any) => new ServiceUserInitialAssessmentService(p, a, new OrgScopeService(p)), 'ServiceUserInitialAssessment', 'ia-1'],
] as const)('%s door code reveal', (_n, make, recordType, recordId) => {
  it('returns the plain code and writes a data access log and an audit entry (no code in either)', async () => {
    const prisma = prismaMock();
    const audit = { logAudit: jest.fn(), logDataAccess: jest.fn() };
    const res = await make(prisma, audit).revealDoorCode(admin, 'su-a');
    expect(res).toEqual({ data: { accessCode: '7777' } });
    expect(audit.logDataAccess).toHaveBeenCalledWith(expect.objectContaining({ recordType, recordId, accessType: 'VIEW', userId: 'admin' }));
    expect(audit.logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'service_user_door_code_revealed' }));
    expect(JSON.stringify([audit.logAudit.mock.calls, audit.logDataAccess.mock.calls])).not.toContain('7777');
  });

  it('is branch-scoped: 404 and nothing read or logged for another branch’s person', async () => {
    const prisma = prismaMock();
    const audit = { logAudit: jest.fn(), logDataAccess: jest.fn() };
    await expect(make(prisma, audit).revealDoorCode(branchA, 'su-b')).rejects.toBeInstanceOf(NotFoundException);
    expect(audit.logDataAccess).not.toHaveBeenCalled();
  });
});

describe('backfill covers every access-code column', () => {
  it('encrypts plain key-safe and door codes in all three tables', async () => {
    const delegate = (rows: Array<Record<string, string | null>>) => ({
      findMany: jest.fn().mockResolvedValueOnce(rows).mockResolvedValue([]),
      updateMany: jest.fn(() => Promise.resolve({ count: 1 })),
    });
    const db: any = {
      serviceUserAddress: delegate([{ id: 'a', keySafeNumber: '1' }]),
      serviceUserDomCare: delegate([{ id: 'd', doorCode: '2' }]),
      serviceUserInitialAssessment: delegate([{ id: 'i', doorCode: '3' }]),
    };
    await expect(encryptPlainAccessCodes(db)).resolves.toBe(3);
    const dom = db.serviceUserDomCare.updateMany.mock.calls[0][0];
    expect(dom.where).toEqual({ id: 'd', doorCode: '2' });
    expect(isEncryptedFieldValue(dom.data.doorCode)).toBe(true);
    expect(revealKeySafeCode(db.serviceUserInitialAssessment.updateMany.mock.calls[0][0].data.doorCode)).toBe('3');
    expect(db.serviceUserDomCare.findMany.mock.calls[0][0].where).toEqual({
      doorCode: { not: null },
      NOT: { doorCode: { startsWith: 'enc:v1:' } },
    });
  });
});
