import { BadRequestException, ConflictException } from '@nestjs/common';
import { NationalInsuranceCheckService } from './national-insurance-check.service';
import {
  isValidNationalInsuranceNo,
  normaliseNationalInsuranceNo,
} from './national-insurance.util';
import { carePolicyRule } from '../care-policies/care-policy.catalog';

const holder = {
  employeeId: 'emp-2',
  employeeNumber: 'EMP-0042',
  employee: {
    isActive: true,
    personalDetail: { firstName: 'Abeeha', lastName: 'Rehire' },
  },
};

function build(mode: 'WARN' | 'REFUSE', rows: unknown[] = [holder]) {
  const findMany = jest.fn().mockResolvedValue(rows);
  const prisma = { employeeEmployment: { findMany } };
  const policies = { value: jest.fn().mockResolvedValue(mode) };
  const svc = new NationalInsuranceCheckService(
    prisma as never,
    policies as never,
  );
  return { svc, findMany, policies };
}

describe('W-3 National Insurance numbers', () => {
  it('stores one form: capitals, no spaces, blank is empty', () => {
    expect(normaliseNationalInsuranceNo(' ab 12 34 56 c ')).toBe('AB123456C');
    expect(normaliseNationalInsuranceNo('   ')).toBeNull();
    expect(normaliseNationalInsuranceNo(null)).toBeNull();
  });

  it('checks the HMRC shape', () => {
    expect(isValidNationalInsuranceNo('AB123456C')).toBe(true);
    expect(isValidNationalInsuranceNo('AB123456E')).toBe(false); // suffix A–D only
    expect(isValidNationalInsuranceNo('DA123456A')).toBe(false); // D never a prefix letter
    expect(isValidNationalInsuranceNo('AO123456A')).toBe(false); // O never second
    expect(isValidNationalInsuranceNo('GB123456A')).toBe(false); // prefix never issued
    expect(isValidNationalInsuranceNo('AB12345C')).toBe(false);
  });

  it('the setting defaults to warn and offers refuse', () => {
    const rule = carePolicyRule('EMPLOYEE_DUPLICATE_NI')!;
    expect(rule.default).toBe('WARN');
    expect(rule.parse('REFUSE')).toBe('REFUSE');
    expect(() => rule.parse('ALLOW')).toThrow();
  });

  it('a number nobody else holds is saved in its stored form', async () => {
    const { svc, findMany } = build('REFUSE', []);
    await expect(svc.assertAvailable('ab 12 34 56 c', 'emp-1')).resolves.toBe(
      'AB123456C',
    );
    expect(findMany.mock.calls[0][0].where).toMatchObject({
      nationalInsuranceNo: { equals: 'AB123456C', mode: 'insensitive' },
      employeeId: { not: 'emp-1' },
      deletedAt: null,
      employee: { deletedAt: null },
    });
  });

  it('warn: refused with who holds it until the office confirms', async () => {
    const { svc } = build('WARN');
    const err = await svc.assertAvailable('AB123456C', 'emp-1').catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse()).toMatchObject({
      code: 'DUPLICATE_NATIONAL_INSURANCE',
      mode: 'WARN',
      matches: [
        {
          employeeId: 'emp-2',
          name: 'Abeeha Rehire',
          employeeNumber: 'EMP-0042',
        },
      ],
    });
    expect(err.getResponse().message).toContain('Abeeha Rehire (EMP-0042)');
    await expect(
      svc.assertAvailable('AB123456C', 'emp-1', { confirmed: true }),
    ).resolves.toBe('AB123456C');
  });

  it('refuse: confirming does not help', async () => {
    const { svc } = build('REFUSE');
    const err = await svc
      .assertAvailable('AB123456C', 'emp-1', { confirmed: true })
      .catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse()).toMatchObject({ mode: 'REFUSE' });
  });

  it('a malformed number is refused in plain words', async () => {
    const { svc } = build('WARN', []);
    const err = await svc.assertAvailable('12345', 'emp-1').catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({
      code: 'NATIONAL_INSURANCE_FORMAT',
      field: 'nationalInsuranceNo',
    });
  });

  it('check() tells the admin the setting and the holders', async () => {
    const { svc } = build('WARN');
    await expect(svc.check('ab123456c', 'emp-1')).resolves.toMatchObject({
      nationalInsuranceNo: 'AB123456C',
      mode: 'WARN',
      matches: [{ employeeId: 'emp-2' }],
    });
    await expect(svc.check('', 'emp-1')).resolves.toEqual({
      nationalInsuranceNo: null,
      mode: 'WARN',
      matches: [],
    });
  });
});
