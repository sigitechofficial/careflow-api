import { decryptFieldValue, encryptFieldValue, isEncryptedFieldValue } from '../common/utils/field-encryption.util';

/**
 * Key-safe codes (`ServiceUserAddress.keySafeNumber`) are door codes to vulnerable people's homes
 * (RP-41). They are stored encrypted (`enc:v1:`, field-encryption.util), never returned in a response
 * (the field name is on SECRET_FIELD_NAMES, so the response safety net strips it anywhere), shown to
 * office staff masked, and read in plain text only by:
 *  - the reveal endpoint (dedicated permission, every reveal logged), and
 *  - the carer's visit-time access path in the Care app.
 */

/** Permission to see a key-safe code in plain text in the office app. */
export const KEY_SAFE_REVEAL_PERMISSION = 'service_users.key_safe.reveal';

/** What staff see in place of a recorded code. */
export const KEY_SAFE_MASK = '••••';

/** The value to store for what staff typed: trimmed and encrypted; empty clears it. */
export function encryptKeySafeCode(plain: string | null | undefined): string | null {
  if (plain == null) return null;
  const trimmed = String(plain).trim();
  if (!trimmed) return null;
  return isEncryptedFieldValue(trimmed) ? trimmed : encryptFieldValue(trimmed);
}

/** The plain code from a stored value (legacy plain-text values pass through until encrypted). */
export function revealKeySafeCode(stored: string | null | undefined): string | null {
  if (!stored) return null;
  const plain = decryptFieldValue(stored).trim();
  return plain || null;
}

/** Masked presentation for office responses. */
export function keySafePresentation(stored: string | null | undefined): {
  hasKeySafeNumber: boolean;
  keySafeNumberMasked: string | null;
} {
  const has = Boolean(stored && stored.trim());
  return { hasKeySafeNumber: has, keySafeNumberMasked: has ? KEY_SAFE_MASK : null };
}

/** An address row for an audit snapshot: the code is never written to the audit log, encrypted or not. */
export function redactKeySafeForAudit<T extends { keySafeNumber?: string | null } | null | undefined>(row: T): T {
  if (!row) return row;
  return { ...row, keySafeNumber: row.keySafeNumber ? '[recorded]' : null };
}
