/**
 * RC2 (U1, A3, A8): one summary of how far a clock-in can be trusted: method, office authorisation,
 * mock location, visit area and confidence, in plain English. Used by the visit log, the office alert
 * queue and the ECM visit detail, so the three never disagree.
 */

export type AttendanceTrustMethod =
  | 'GPS'
  | 'MANUAL'
  | 'NFC'
  | 'QR'
  | 'OFFICE'
  | 'TELEPHONE'
  | 'OTHER';

export type AttendanceTrustInput = {
  /** Stored method (`VisitAttendanceVerificationMethod`), when an attendance event exists. */
  verificationMethod?: string | null;
  /** The carer-app method from the check-in record (GPS / MANUAL / NFC / QR), for older events. */
  appMethod?: string | null;
  isMockLocation?: boolean | null;
  outsideGeofence?: boolean | null;
  distanceMeters?: number | null;
  nfcTagLabel?: string | null;
  /** Reason for a Manual check-in (the office reason when authorised). */
  manualReasonLabel?: string | null;
  /** The office authorisation the check-in used. */
  officeAuthorisation?: {
    byName: string | null;
    reasonLabel: string | null;
  } | null;
  /** `EcmAttendanceConfidence`, when evaluated. */
  confidence?: string | null;
};

export type AttendanceTrust = {
  method: AttendanceTrustMethod | null;
  officeAuthorised: boolean;
  authorisedByName: string | null;
  mockLocation: boolean;
  outsideArea: boolean;
  /** One line, e.g. "Manual, authorised by office (GPS not working)". */
  headline: string;
  /** Short form for a queue card, e.g. "Office authorised Manual · by Sam Office". */
  badge: string | null;
  /** Plain-English reading of the confidence (never a bare "Rejected"). */
  confidenceLabel: string | null;
  lines: string[];
};

function methodOf(input: AttendanceTrustInput): AttendanceTrustMethod | null {
  const app = input.appMethod?.trim().toUpperCase();
  const stored = input.verificationMethod?.trim().toUpperCase() ?? '';
  if (stored === 'MOBILE_MANUAL' || app === 'MANUAL') return 'MANUAL';
  if (stored === 'NFC' || app === 'NFC') return 'NFC';
  if (stored === 'QR' || app === 'QR') return 'QR';
  if (stored === 'MANUAL_OFFICE') return 'OFFICE';
  if (stored === 'TELEPHONE') return 'TELEPHONE';
  if (stored === 'MOBILE_GPS' || app === 'GPS') return 'GPS';
  if (stored) return 'OTHER';
  return null;
}

function distanceText(m: number | null | undefined): string {
  return m != null && Number.isFinite(m) ? ` (${Math.round(m)} m away)` : '';
}

export function buildAttendanceTrust(
  input: AttendanceTrustInput,
): AttendanceTrust {
  const method = methodOf(input);
  const mockLocation = Boolean(input.isMockLocation);
  const outsideArea = Boolean(input.outsideGeofence);
  const auth = input.officeAuthorisation ?? null;
  const officeAuthorised = method === 'MANUAL' && auth != null;
  const reason =
    (officeAuthorised ? auth?.reasonLabel : null) ??
    input.manualReasonLabel?.trim() ??
    null;
  const tag = input.nfcTagLabel?.trim();

  let headline: string;
  if (mockLocation) headline = "Location can't be trusted (mock location)";
  else if (officeAuthorised)
    headline = `Manual, authorised by office${reason ? ` (${reason})` : ''}`;
  else if (method === 'MANUAL')
    headline = `Manual${reason ? ` (${reason})` : ''}`;
  else if (method === 'NFC')
    headline = tag ? `NFC confirmed · ${tag}` : 'NFC confirmed';
  else if (method === 'QR') headline = 'QR confirmed';
  else if (method === 'OFFICE') headline = 'Entered by the office';
  else if (method === 'TELEPHONE') headline = 'Telephone';
  else if (method === 'GPS') {
    headline = outsideArea
      ? `GPS · outside the visit area${distanceText(input.distanceMeters)}`
      : 'GPS confirmed';
  } else headline = 'No clock-in yet';

  const lines = [headline];
  if (officeAuthorised && auth?.byName)
    lines.push(`Authorised by ${auth.byName}`);
  if (method === 'MANUAL' && outsideArea && !mockLocation) {
    lines.push(`Outside the visit area${distanceText(input.distanceMeters)}`);
  }

  return {
    method,
    officeAuthorised,
    authorisedByName: officeAuthorised ? (auth?.byName ?? null) : null,
    mockLocation,
    outsideArea,
    headline,
    badge: mockLocation
      ? 'Mock location'
      : officeAuthorised
        ? `Office authorised Manual${auth?.byName ? ` · by ${auth.byName}` : ''}`
        : null,
    confidenceLabel: confidenceLabel(input.confidence, {
      mockLocation,
      officeAuthorised,
      method,
      outsideArea,
    }),
    lines,
  };
}

/** A8: what the confidence means for this visit, in words the office can act on. */
export function confidenceLabel(
  confidence: string | null | undefined,
  ctx: {
    mockLocation: boolean;
    officeAuthorised: boolean;
    method: AttendanceTrustMethod | null;
    outsideArea: boolean;
  },
): string | null {
  switch (confidence?.toUpperCase()) {
    case 'VERIFIED':
      return 'Verified: clocked in and out at the visit address';
    case 'PARTIALLY_VERIFIED':
      if (ctx.officeAuthorised)
        return 'Partly verified: Manual check-in authorised by the office (location not checked)';
      if (ctx.method === 'MANUAL')
        return 'Partly verified: Manual check-in (location not checked)';
      if (ctx.outsideArea)
        return 'Partly verified: clocked in outside the visit area';
      return 'Partly verified: clock-out or identity not confirmed yet';
    case 'MANUALLY_VERIFIED':
      return 'Verified by the office (times entered manually)';
    case 'REJECTED':
      return ctx.mockLocation
        ? 'Location not trusted: mock location detected'
        : 'Attendance evidence rejected';
    case 'DISPUTED':
      return 'Disputed: attendance is being reviewed';
    case 'UNVERIFIED':
      return 'Not verified: no clock-in evidence';
    default:
      return null;
  }
}
