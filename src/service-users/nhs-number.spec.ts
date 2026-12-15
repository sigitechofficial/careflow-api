import { BadRequestException, ConflictException } from '@nestjs/common';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { IsNhsNumberConstraint, isValidNhsNumber, parseNhsNumberInput } from './nhs-number.util';
import {
  assertNhsNumberNotOnAnotherPerson,
  assertNoServiceUserDuplicate,
} from './service-user-duplicates.util';
import { carePolicyRule } from '../care-policies/care-policy.catalog';
import { CreateEnquiryDto } from '../crm/dto/create-enquiry.dto';

const VALID = '9434765919'; // NHS Digital test number
const OTHER = { id: 'su-other', firstName: 'Abeeha', lastName: 'Duplicate', dateOfBirth: null, status: null, address: null };

/** A client where `nhsMatchIds` hold the NHS number, `rows` is the stored setting, everything visible. */
function client(opts: { mode?: 'WARN' | 'REFUSE'; nhsMatchIds?: string[]; candidates?: unknown[] } = {}) {
  const policyRows = opts.mode
    ? [{ ruleKey: 'SERVICE_USER_DUPLICATE_NHS', level: 'ORGANISATION', scopeKey: 'ORGANISATION', value: opts.mode }]
    : [];
  const candidates = opts.candidates ?? [OTHER];
  return {
    carePolicySetting: { findMany: jest.fn().mockResolvedValue(policyRows) },
    $queryRaw: jest.fn().mockResolvedValue((opts.nhsMatchIds ?? ['su-other']).map((id) => ({ id }))),
    serviceUser: {
      findMany: jest
        .fn()
        .mockResolvedValueOnce(candidates)
        .mockResolvedValue((candidates as Array<{ id: string }>).map((c) => ({ id: c.id }))),
    },
  } as never;
}
const orgScope = { fromRequestUser: () => ({}), serviceUserScopeWhere: () => ({}) } as never;
const actor = { id: 'u1' } as never;

describe('SU-2 NHS numbers', () => {
  it('checks the modulus 11 check digit', () => {
    expect(isValidNhsNumber(VALID)).toBe(true);
    expect(isValidNhsNumber('9434765918')).toBe(false); // wrong check digit
    expect(isValidNhsNumber('943476591')).toBe(false); // 9 digits
    expect(isValidNhsNumber('1234567890')).toBe(false); // check value 10: never issued
  });

  it('stores 10 digits, clears on empty, refuses a mistyped number in plain words', () => {
    expect(parseNhsNumberInput('943 476 5919')).toBe(VALID);
    expect(parseNhsNumberInput('943-476-5919')).toBe(VALID);
    expect(parseNhsNumberInput('  ')).toBeNull();
    expect(parseNhsNumberInput(null)).toBeNull();
    const err = (() => {
      try {
        parseNhsNumberInput('943 476 5918');
      } catch (e) {
        return e as BadRequestException;
      }
    })();
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err!.getResponse()).toMatchObject({ code: 'NHS_NUMBER_INVALID', field: 'nhsNumber' });
  });

  it('the enquiry form refuses a wrong check digit too', async () => {
    const c = new IsNhsNumberConstraint();
    expect(c.validate('943 476 5919')).toBe(true);
    expect(c.validate('9434765918')).toBe(false);
    const dto = plainToInstance(CreateEnquiryDto, { nhsNumber: '9434765918' });
    const errors = await validate(dto, { skipMissingProperties: true });
    expect(errors.some((e) => e.property === 'nhsNumber')).toBe(true);
  });

  it('the setting defaults to warn', () => {
    expect(carePolicyRule('SERVICE_USER_DUPLICATE_NHS')!.default).toBe('WARN');
  });

  it('add: warn lets the office confirm a same-NHS match', async () => {
    await expect(
      assertNoServiceUserDuplicate(client(), orgScope, actor, { nhsNumber: VALID }, { confirmDuplicate: true }),
    ).resolves.toBeUndefined();
    const err = await assertNoServiceUserDuplicate(client(), orgScope, actor, { nhsNumber: VALID }).catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse()).toMatchObject({ code: 'DUPLICATE_SERVICE_USER', canConfirm: true });
  });

  it('add: refuse stops a same-NHS match even when confirmed', async () => {
    const err = await assertNoServiceUserDuplicate(
      client({ mode: 'REFUSE' }),
      orgScope,
      actor,
      { nhsNumber: VALID },
      { confirmDuplicate: true },
    ).catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse()).toMatchObject({ canConfirm: false });
    expect(err.getResponse().message).toContain('Duplicate NHS numbers');
  });

  it('edit: a number on another person is refused until confirmed (warn)', async () => {
    const err = await assertNhsNumberNotOnAnotherPerson(client(), orgScope, actor, VALID, 'su-me').catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse().matches).toEqual([expect.objectContaining({ id: 'su-other', strong: true })]);
    await expect(
      assertNhsNumberNotOnAnotherPerson(client(), orgScope, actor, VALID, 'su-me', { confirmDuplicate: true }),
    ).resolves.toBeUndefined();
  });

  it('edit: refuse is never confirmed past', async () => {
    const err = await assertNhsNumberNotOnAnotherPerson(client({ mode: 'REFUSE' }), orgScope, actor, VALID, 'su-me', {
      confirmDuplicate: true,
    }).catch((e) => e);
    expect(err.getResponse()).toMatchObject({ canConfirm: false });
  });

  it('edit: the person\'s own record is not a duplicate', async () => {
    const own = { ...OTHER, id: 'su-me' };
    await expect(
      assertNhsNumberNotOnAnotherPerson(client({ nhsMatchIds: ['su-me'], candidates: [own] }), orgScope, actor, VALID, 'su-me'),
    ).resolves.toBeUndefined();
  });
});
