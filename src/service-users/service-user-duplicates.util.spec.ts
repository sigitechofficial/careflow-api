import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import type { OrgScopeService } from '../common/org-scope/org-scope.service';
import {
  assertNoServiceUserDuplicate,
  findServiceUserDuplicates,
  normaliseNhsNumber,
} from './service-user-duplicates.util';

const actor = {
  id: 'u1',
  roles: ['Admin'],
  roleKeys: ['ADMIN'],
  permissions: [],
  accountKind: 'user',
} as unknown as RequestUser;
const orgScope = {
  fromRequestUser: () => ({}),
  serviceUserScopeWhere: () => ({}),
} as unknown as OrgScopeService;

type Row = typeof mary;
function client(rows: Row[], nhsIds: string[] = []) {
  const queryRaw = jest.fn().mockResolvedValue(nhsIds.map((id) => ({ id })));
  const findMany = jest.fn((args: { where: { OR?: unknown } }) =>
    Promise.resolve(args.where.OR ? rows : rows.map((r) => ({ id: r.id }))),
  );
  const db = {
    $queryRaw: queryRaw,
    serviceUser: { findMany },
  } as unknown as Prisma.TransactionClient;
  return { db, queryRaw };
}

const mary = {
  id: 'su-1',
  firstName: 'Mary',
  lastName: 'Jones',
  dateOfBirth: new Date('1940-03-02T00:00:00Z'),
  status: { name: 'Active' },
  address: { postcode: 'SE10 9AA' },
};

describe('A4: NHS number in the duplicate check', () => {
  it('normalises an NHS number to its 10 digits; anything else is ignored', () => {
    expect(normaliseNhsNumber('943 476 5919')).toBe('9434765919');
    expect(normaliseNhsNumber('943-476-5919')).toBe('9434765919');
    expect(normaliseNhsNumber('12345')).toBeNull();
    expect(normaliseNhsNumber(null)).toBeNull();
  });

  it('the same NHS number is a strong match even when the name and date of birth differ', async () => {
    const { db, queryRaw } = client([mary], ['su-1']);
    const found = await findServiceUserDuplicates(db, orgScope, actor, {
      firstName: 'Maria',
      lastName: 'Smith',
      dateOfBirth: '1950-01-01',
      nhsNumber: '943 476 5919',
    });
    expect(queryRaw).toHaveBeenCalled();
    expect(found?.basis).toBe('NHS number');
    expect(found?.matches).toEqual([
      expect.objectContaining({
        id: 'su-1',
        reasons: ['NHS_NUMBER'],
        strong: true,
      }),
    ]);
  });

  it('the refusal says "same NHS number"; staff still confirm, nothing links by itself', async () => {
    const { db } = client([mary], ['su-1']);
    const err = (await assertNoServiceUserDuplicate(db, orgScope, actor, {
      nhsNumber: '9434765919',
    }).catch((e: unknown) => e)) as ConflictException;
    expect(err).toBeInstanceOf(ConflictException);
    expect((err.getResponse() as { message: string }).message).toMatch(
      /same NHS number/,
    );
    await expect(
      assertNoServiceUserDuplicate(
        db,
        orgScope,
        actor,
        { nhsNumber: '9434765919' },
        { confirmDuplicate: true },
      ),
    ).resolves.toBeUndefined();
  });

  it('name + date of birth and name + postcode still match as before (no NHS number given)', async () => {
    const { db, queryRaw } = client([mary]);
    const byDob = await findServiceUserDuplicates(db, orgScope, actor, {
      firstName: 'mary',
      lastName: 'JONES',
      dateOfBirth: '1940-03-02',
    });
    expect(byDob?.matches[0]).toEqual(
      expect.objectContaining({ reasons: ['DATE_OF_BIRTH'], strong: false }),
    );
    expect(queryRaw).not.toHaveBeenCalled();
    const byPostcode = await findServiceUserDuplicates(db, orgScope, actor, {
      firstName: 'Mary',
      lastName: 'Jones',
      postcode: 'se109aa',
    });
    expect(byPostcode?.basis).toBe('postcode');
    const none = await findServiceUserDuplicates(db, orgScope, actor, {
      firstName: 'Mary',
      lastName: 'Jones',
      dateOfBirth: '1960-01-01',
    });
    expect(none).toBeNull();
  });

  it('an NHS number that is not 10 digits is not searched', async () => {
    const { db, queryRaw } = client([]);
    expect(
      await findServiceUserDuplicates(db, orgScope, actor, {
        nhsNumber: '123',
      }),
    ).toBeNull();
    expect(queryRaw).not.toHaveBeenCalled();
  });
});
