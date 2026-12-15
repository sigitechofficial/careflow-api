import { BadRequestException } from '@nestjs/common';
import {
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';

/**
 * SU-2: an NHS number is 10 digits whose last digit is a modulus 11 check digit (NHS Data
 * Dictionary). Spaces and dashes are ignored; it is stored as the 10 digits.
 */
export function isValidNhsNumber(digits: string): boolean {
  if (!/^\d{10}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i += 1) sum += Number(digits[i]) * (10 - i);
  let check = 11 - (sum % 11);
  if (check === 11) check = 0;
  // A check value of 10 means the number was never issued.
  if (check === 10) return false;
  return check === Number(digits[9]);
}

export const NHS_NUMBER_FORMAT_MESSAGE =
  'Enter a valid NHS number: 10 digits, for example 943 476 5919. Check it against the referral or GP letter: the last digit is a check digit, so a mistyped number is refused.';

/** "9434765919" → "943 476 5919" for messages. */
export function formatNhsNumber(digits: string): string {
  return digits.length === 10
    ? `${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6)}`
    : digits;
}

/**
 * What a form or import sent, as stored: null for empty, the 10 digits when valid. Anything else is
 * refused in plain words (field nhsNumber).
 */
export function parseNhsNumberInput(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const digits = raw.replace(/[\s-]/g, '');
  if (!digits) return null;
  if (!isValidNhsNumber(digits)) {
    throw new BadRequestException({
      code: 'NHS_NUMBER_INVALID',
      message: NHS_NUMBER_FORMAT_MESSAGE,
      field: 'nhsNumber',
    });
  }
  return digits;
}

/** For DTOs: an optional NHS number with a correct check digit (spaces and dashes ignored). */
@ValidatorConstraint({ name: 'isNhsNumber', async: false })
export class IsNhsNumberConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (value == null) return true;
    if (typeof value !== 'string') return false;
    const digits = value.replace(/[\s-]/g, '');
    return digits === '' || isValidNhsNumber(digits);
  }
  defaultMessage(): string {
    return NHS_NUMBER_FORMAT_MESSAGE;
  }
}
