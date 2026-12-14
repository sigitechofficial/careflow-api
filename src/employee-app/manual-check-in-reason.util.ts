/**
 * RC2 / U10: one manual-reason catalogue for office and carer (Settings › Manual check-in reasons,
 * `VisitManualAuthorisationReasonCatalog`). Older carer apps still send their built-in codes, so
 * those are mapped onto catalogue codes here. The list below is fixed: it is what those app versions
 * shipped with.
 */
export const LEGACY_CARER_MANUAL_REASON_CODES: Readonly<
  Record<string, string>
> = {
  GPS_UNAVAILABLE: 'GPS_NOT_WORKING',
  GPS_INACCURATE: 'DEVICE_LOCATION_ISSUE',
  DEVICE_ISSUE: 'DEVICE_LOCATION_ISSUE',
  NFC_TAG_DAMAGED: 'NFC_OR_QR_NOT_WORKING',
  QR_UNAVAILABLE: 'NFC_OR_QR_NOT_WORKING',
  APPROVED_ALTERNATIVE_LOCATION: 'SERVICE_USER_ELSEWHERE',
  OTHER: 'OTHER',
};

/** The catalogue code for what the carer app sent (a catalogue code, or an old built-in code). */
export function catalogueCodeForCarerReason(
  code: string | null | undefined,
): string | null {
  const trimmed = code?.trim().toUpperCase();
  if (!trimmed) return null;
  return LEGACY_CARER_MANUAL_REASON_CODES[trimmed] ?? trimmed;
}

export type ManualCheckInReasonRow = {
  code: string;
  label: string;
  requiresNotes: boolean;
  isActive: boolean;
};

export type ResolvedManualCheckInReason = {
  code: string | null;
  label: string | null;
  /** What the carer's app sent, kept for the record when it differs. */
  carerReasonCode: string | null;
  /** Set when the office authorised this Manual check-in. */
  checkInMethodGrantId: string | null;
  authorisedByName: string | null;
  authorisedAt: string | null;
  officeNote: string | null;
};

export type ManualReasonVerdict =
  | { ok: true; reason: ResolvedManualCheckInReason }
  | { ok: false; message: string };

/**
 * Work out the reason for a carer-app Manual check-in (U10, X1):
 * - with an office authorisation, the reason **is** the office reason; the carer only adds a note.
 * - without one, the carer picks from the catalogue (old app codes accepted), and "needs a note"
 *   reasons need one.
 */
export function resolveManualCheckInReason(input: {
  carerReasonCode: string | null | undefined;
  carerNotes: string | null | undefined;
  grant: {
    id: string;
    decidedByName: string | null;
    decidedAt: Date | null;
    officeNote: string | null;
    officeReason: { code: string; label: string } | null;
  } | null;
  catalogue: ManualCheckInReasonRow[];
}): ManualReasonVerdict {
  const sent = input.carerReasonCode?.trim() || null;
  const code = catalogueCodeForCarerReason(sent);
  const row = code
    ? (input.catalogue.find((r) => r.code === code) ?? null)
    : null;
  if (input.grant) {
    return {
      ok: true,
      reason: {
        code: input.grant.officeReason?.code ?? row?.code ?? code,
        label: input.grant.officeReason?.label ?? row?.label ?? null,
        carerReasonCode: sent,
        checkInMethodGrantId: input.grant.id,
        authorisedByName: input.grant.decidedByName,
        authorisedAt: input.grant.decidedAt?.toISOString() ?? null,
        officeNote: input.grant.officeNote?.trim() || null,
      },
    };
  }
  if (!code)
    return { ok: false, message: 'A reason is required for manual check-in.' };
  if (!row || !row.isActive) {
    return {
      ok: false,
      message: 'Choose a reason from the list for manual check-in.',
    };
  }
  if (row.requiresNotes && !input.carerNotes?.trim()) {
    return {
      ok: false,
      message: `Add a note: "${row.label}" needs one for manual check-in.`,
    };
  }
  return {
    ok: true,
    reason: {
      code: row.code,
      label: row.label,
      carerReasonCode: sent,
      checkInMethodGrantId: null,
      authorisedByName: null,
      authorisedAt: null,
      officeNote: null,
    },
  };
}
