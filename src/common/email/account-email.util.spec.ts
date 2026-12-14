import { ConflictException } from '@nestjs/common';
import {
  assertNoOtherEmployeeWithEmail,
  assertNoOtherOfficeUserWithEmail,
  findOfficeUserByEmail,
  normaliseAccountEmail,
  normaliseEmployeeEmail,
} from './account-email.util';

describe('U-1: account emails ignore case', () => {
  it('stores emails trimmed and lower-case', () => {
    expect(normaliseAccountEmail('  HR@CareAdmin.Local ')).toBe(
      'hr@careadmin.local',
    );
    expect(normaliseEmployeeEmail(' Jo@X.com ')).toBe('jo@x.com');
    expect(normaliseEmployeeEmail('  ')).toBeNull();
    expect(normaliseEmployeeEmail(undefined)).toBeUndefined();
  });

  it('refuses an office user email that exists in another case, except the user being edited', async () => {
    type Call = { where: { email?: unknown; id?: unknown } };
    const findFirst = jest
      .fn<Promise<{ id: string } | null>, [Call]>()
      .mockResolvedValue({ id: 'u1' });
    const db = { user: { findFirst } } as never;
    await expect(
      assertNoOtherOfficeUserWithEmail(db, 'HR@careadmin.local'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(findFirst.mock.calls[0][0].where.email).toEqual({
      equals: 'hr@careadmin.local',
      mode: 'insensitive',
    });
    findFirst.mockResolvedValue(null);
    await assertNoOtherOfficeUserWithEmail(db, 'hr@careadmin.local', 'u1');
    expect(findFirst.mock.calls[1][0].where.id).toEqual({ not: 'u1' });
  });

  it('signs in whatever the case typed; an exact match wins over an older case duplicate', async () => {
    const rows = [
      { id: 'old', email: 'hr@careadmin.local' },
      { id: 'new', email: 'HR@careadmin.local' },
    ];
    const db = {
      user: { findMany: jest.fn().mockResolvedValue(rows) },
    } as never;
    expect((await findOfficeUserByEmail(db, 'HR@careadmin.local'))?.id).toBe(
      'new',
    );
    expect((await findOfficeUserByEmail(db, 'Hr@CareAdmin.local'))?.id).toBe(
      'old',
    );
    expect(await findOfficeUserByEmail(db, '  ')).toBeNull();
  });

  it('refuses an employee email another employee has in any case', async () => {
    const findFirst = jest
      .fn()
      .mockResolvedValue({ firstName: 'Abeeha', lastName: 'Carer' });
    const db = { employeePersonalDetail: { findFirst } } as never;
    await expect(
      assertNoOtherEmployeeWithEmail(db, 'jo@x.com', 'e2'),
    ).rejects.toThrow('already used by Abeeha Carer');
    await assertNoOtherEmployeeWithEmail(db, null);
    expect(findFirst).toHaveBeenCalledTimes(1);
  });
});
