import { registerDecorator, ValidationOptions } from 'class-validator';

/**
 * B6: the one UK phone rule (enquiry, referral, payer, service user, funding contact). The admin
 * forms use the same rule (careflow-admin src/shared/lib/uk-phone.ts); keep the two in step.
 *
 * Accepted: a UK number of 10 or 11 digits starting 0 (01/02/03 landlines, 07 mobiles, 08/09
 * service numbers), written with or without spaces, dashes, dots or brackets, or with +44 / 0044
 * instead of the leading 0 (an optional "(0)" after +44 is allowed). Empty means "no number".
 */
export const UK_PHONE_MESSAGE =
  'Enter a UK phone number, such as 01632 960123, 07700 900123 or +44 7700 900123';

/** Digits in UK national form (leading 0), or null when it is not a UK number. */
export function normaliseUkPhone(
  raw: string | null | undefined,
): string | null {
  if (raw == null) return null;
  let s = String(raw)
    .trim()
    .replace(/[\s\-.()]/g, '');
  if (!s) return null;
  if (s.startsWith('+44')) s = `0${s.slice(3)}`;
  else if (s.startsWith('0044')) s = `0${s.slice(4)}`;
  if (s.startsWith('00')) s = s.slice(1); // +44 (0) 7700… written out
  return /^0[1-9]\d{8,9}$/.test(s) ? s : null;
}

export function isUkPhone(raw: unknown): boolean {
  if (raw == null) return true;
  if (typeof raw !== 'string') return false;
  if (!raw.trim()) return true;
  return normaliseUkPhone(raw) !== null;
}

/** Field must be empty or a UK phone number (see normaliseUkPhone). */
export function IsUkPhone(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'IsUkPhone',
      target: object.constructor,
      propertyName,
      options: { message: UK_PHONE_MESSAGE, ...validationOptions },
      validator: { validate: (value: unknown) => isUkPhone(value) },
    });
  };
}
