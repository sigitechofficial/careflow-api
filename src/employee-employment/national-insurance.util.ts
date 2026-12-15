/**
 * W-3: one stored form for a UK National Insurance number (capitals, no spaces), so the
 * same number typed two ways is recognised as one.
 */
export function normaliseNationalInsuranceNo(
  raw?: string | null,
): string | null {
  if (raw == null) return null;
  const nino = raw.replace(/\s+/g, '').toUpperCase();
  return nino || null;
}

/**
 * HMRC shape: two prefix letters (not D, F, I, Q, U or V; second letter not O), six digits and
 * a suffix A–D. Prefixes HMRC never issues (BG, GB, KN, NK, NT, TN, ZZ) are refused too.
 */
export function isValidNationalInsuranceNo(nino: string): boolean {
  if (!/^[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z]\d{6}[A-D]$/.test(nino))
    return false;
  return !['BG', 'GB', 'KN', 'NK', 'NT', 'TN', 'ZZ'].includes(nino.slice(0, 2));
}

export const NATIONAL_INSURANCE_FORMAT_MESSAGE =
  'Enter the National Insurance number as two letters, six numbers and a letter A–D, for example QQ 12 34 56 C.';

/** "QQ123456C" → "QQ 12 34 56 C" for messages. */
export function formatNationalInsuranceNo(nino: string): string {
  if (nino.length !== 9) return nino;
  return `${nino.slice(0, 2)} ${nino.slice(2, 4)} ${nino.slice(4, 6)} ${nino.slice(6, 8)} ${nino.slice(8)}`;
}
