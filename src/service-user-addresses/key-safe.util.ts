import { DataAccessType } from '@prisma/client';
import { decryptFieldValue, encryptFieldValue, isEncryptedFieldValue } from '../common/utils/field-encryption.util';
import type { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import type { AuditAction } from '../audit-logs/enums/audit-action.enum';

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

/**
 * The old DOM Care / legacy initial assessment door code (same secret as the key-safe code, kept until
 * the office reconciles it): masked presentation for responses.
 */
export function doorCodePresentation(stored: string | null | undefined): {
  hasDoorCode: boolean;
  doorCodeMasked: string | null;
} {
  const has = Boolean(stored && stored.trim());
  return { hasDoorCode: has, doorCodeMasked: has ? KEY_SAFE_MASK : null };
}

/** Writes the data access log and audit entry for one reveal of an access code (key safe or door code). */
export async function logAccessCodeReveal(
  audit: Pick<AuditLogsService, 'logDataAccess' | 'logAudit'>,
  p: {
    userId: string;
    recordType: string;
    recordId: string;
    serviceUserId: string;
    field: string;
    action: AuditAction;
    route: string;
    ipAddress?: string | null;
    userAgent?: string | null;
  },
) {
  const metadata = { serviceUserId: p.serviceUserId, field: p.field, route: p.route };
  await audit.logDataAccess({
    userId: p.userId,
    module: AuditModule.SERVICE_USER,
    recordType: p.recordType,
    recordId: p.recordId,
    accessType: DataAccessType.VIEW,
    reason: 'Access code revealed',
    ipAddress: p.ipAddress ?? undefined,
    userAgent: p.userAgent ?? undefined,
    metadata,
  });
  await audit.logAudit({
    userId: p.userId,
    module: AuditModule.SERVICE_USER,
    action: p.action,
    recordType: p.recordType,
    recordId: p.recordId,
    metadata,
    ipAddress: p.ipAddress ?? undefined,
    userAgent: p.userAgent ?? undefined,
  });
}

/** An address row for an audit snapshot: the code is never written to the audit log, encrypted or not. */
export function redactKeySafeForAudit<T extends { keySafeNumber?: string | null } | null | undefined>(row: T): T {
  if (!row) return row;
  return { ...row, keySafeNumber: row.keySafeNumber ? '[recorded]' : null };
}
