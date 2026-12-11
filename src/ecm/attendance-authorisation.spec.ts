import { EcmAttendanceConfidence, EcmExceptionLifecycle } from '@prisma/client';
import { buildAttendanceTrust } from './attendance-trust.util';
import {
  EcmExceptionsService,
  OFFICE_AUTHORISED_REASON_CODE,
} from './ecm-exceptions.service';
import { resolveVisitCheckInMethod } from './ecm-check-in-method.util';
import { isElectronicAttendanceMethod } from './ecm-attendance-method.util';
import { mapConfidence } from './ecm-evaluation.mapper';
import { VisitCheckInMethodGrantService } from './visit-check-in-method-grant.service';
import {
  catalogueCodeForCarerReason,
  resolveManualCheckInReason,
} from '../employee-app/manual-check-in-reason.util';
import {
  checkInLogDetail,
  formatCheckInTimelineDetail,
} from '../employee-app/check-in-display.util';

const catalogue = [
  {
    code: 'GPS_NOT_WORKING',
    label: 'GPS not working',
    requiresNotes: false,
    isActive: true,
  },
  {
    code: 'NFC_OR_QR_NOT_WORKING',
    label: 'NFC tag or QR code not working',
    requiresNotes: false,
    isActive: true,
  },
  { code: 'OTHER', label: 'Other reason', requiresNotes: true, isActive: true },
  { code: 'OLD', label: 'Old reason', requiresNotes: false, isActive: false },
];

const grant = {
  id: 'g1',
  decidedByName: 'Abeeha Office',
  decidedAt: new Date('2026-12-10T09:00:00Z'),
  officeNote: 'Phone GPS stuck',
  officeReason: { code: 'GPS_NOT_WORKING', label: 'GPS not working' },
};

describe('one manual-reason catalogue (U10, X1)', () => {
  it('maps the old built-in carer-app codes onto catalogue codes', () => {
    expect(catalogueCodeForCarerReason('GPS_UNAVAILABLE')).toBe(
      'GPS_NOT_WORKING',
    );
    expect(catalogueCodeForCarerReason('qr_unavailable')).toBe(
      'NFC_OR_QR_NOT_WORKING',
    );
    expect(catalogueCodeForCarerReason('PARKING_OR_ACCESS')).toBe(
      'PARKING_OR_ACCESS',
    );
    expect(catalogueCodeForCarerReason('  ')).toBeNull();
  });

  it('with an office authorisation the reason is the office reason; the carer only adds a note', () => {
    const v = resolveManualCheckInReason({
      carerReasonCode: null,
      carerNotes: null,
      grant,
      catalogue,
    });
    expect(v).toMatchObject({
      ok: true,
      reason: {
        code: 'GPS_NOT_WORKING',
        label: 'GPS not working',
        checkInMethodGrantId: 'g1',
        authorisedByName: 'Abeeha Office',
        officeNote: 'Phone GPS stuck',
      },
    });
  });

  it('without one the carer picks from the list, and "needs a note" reasons need one', () => {
    const pick = (code: string | null, notes: string | null = null) =>
      resolveManualCheckInReason({
        carerReasonCode: code,
        carerNotes: notes,
        grant: null,
        catalogue,
      });
    expect(pick('NFC_TAG_DAMAGED')).toMatchObject({
      ok: true,
      reason: {
        code: 'NFC_OR_QR_NOT_WORKING',
        carerReasonCode: 'NFC_TAG_DAMAGED',
      },
    });
    expect(pick(null)).toEqual({
      ok: false,
      message: 'A reason is required for manual check-in.',
    });
    const madeUp = pick('MADE_UP');
    expect(madeUp.ok).toBe(false);
    expect(madeUp.ok ? '' : madeUp.message).toMatch(/from the list/);
    expect(pick('OLD')).toMatchObject({ ok: false });
    const noNote = pick('OTHER');
    expect(noNote.ok ? '' : noNote.message).toMatch(/needs one/);
    expect(pick('OTHER', 'Lift broken')).toMatchObject({ ok: true });
  });
});

describe('attendance trust summary (U1, A3, A8)', () => {
  it('names the office authorisation, the reason and who authorised it', () => {
    const t = buildAttendanceTrust({
      verificationMethod: 'MOBILE_MANUAL',
      outsideGeofence: true,
      distanceMeters: 412,
      officeAuthorisation: {
        byName: 'Abeeha Office',
        reasonLabel: 'GPS not working',
      },
      confidence: EcmAttendanceConfidence.PARTIALLY_VERIFIED,
    });
    expect(t.headline).toBe('Manual, authorised by office (GPS not working)');
    expect(t.lines).toEqual([
      'Manual, authorised by office (GPS not working)',
      'Authorised by Abeeha Office',
      'Outside the visit area (412 m away)',
    ]);
    expect(t.badge).toBe('Office authorised Manual · by Abeeha Office');
    expect(t.confidenceLabel).toMatch(/authorised by the office/);
  });

  it('never shows a bare "Rejected": a mock location is said in words', () => {
    const t = buildAttendanceTrust({
      verificationMethod: 'MOBILE_GPS',
      isMockLocation: true,
      confidence: EcmAttendanceConfidence.REJECTED,
    });
    expect(t.headline).toBe("Location can't be trusted (mock location)");
    expect(t.confidenceLabel).toBe(
      'Location not trusted: mock location detected',
    );
    expect(t.badge).toBe('Mock location');
  });

  it('GPS inside and outside the area', () => {
    expect(
      buildAttendanceTrust({ verificationMethod: 'MOBILE_GPS' }).headline,
    ).toBe('GPS confirmed');
    expect(
      buildAttendanceTrust({
        verificationMethod: 'MOBILE_GPS',
        outsideGeofence: true,
        distanceMeters: 99.6,
      }).headline,
    ).toBe('GPS · outside the visit area (100 m away)');
  });

  it('the visit log line comes from the same summary', () => {
    expect(
      formatCheckInTimelineDetail({
        method: 'MANUAL',
        manualOverrideReasonLabel: 'GPS not working',
        checkInMethodGrantId: 'g1',
        authorisedByName: 'Abeeha Office',
        manualOverrideNotes: 'At the side door',
      }),
    ).toBe(
      'Manual, authorised by office (GPS not working)\nAuthorised by Abeeha Office\nClock in notes: At the side door',
    );
  });

  it('the ECM tables read MOBILE_MANUAL as Manual and carry the authorisation', () => {
    const m = resolveVisitCheckInMethod({
      checkIn: {
        verificationMethod: 'MOBILE_MANUAL',
        employeeId: 'e1',
        checkInMethodGrant: {
          decidedByName: 'Abeeha Office',
          officeReason: { label: 'GPS not working' },
        },
      },
      metadata: null,
    });
    expect(m.code).toBe('MANUAL');
    expect(m.label).toBe('Manual (carer)');
    expect(m.trust?.officeAuthorised).toBe(true);
  });

  it('carer-app Manual stays electronic evidence and is never "verified"', () => {
    expect(isElectronicAttendanceMethod('MOBILE_MANUAL')).toBe(true);
    expect(
      mapConfidence({
        verificationMethod: 'MOBILE_MANUAL',
        hasCheckIn: true,
        hasCheckOut: true,
      }),
    ).toBe(EcmAttendanceConfidence.PARTIALLY_VERIFIED);
  });
});

describe('the check-in uses the authorisation exactly once (A2)', () => {
  it('claims only an authorised, unused, unexpired grant inside the check-in transaction', async () => {
    const svc = Object.create(
      VisitCheckInMethodGrantService.prototype,
    ) as VisitCheckInMethodGrantService;
    const now = new Date('2026-12-10T09:05:00Z');
    const tx = {
      visitCheckInMethodGrant: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    await expect(svc.claimForCheckIn(tx as never, 'g1', now)).resolves.toBe(
      true,
    );
    const [[claim]] = tx.visitCheckInMethodGrant.updateMany.mock.calls as [
      [{ where: Record<string, unknown>; data: Record<string, unknown> }],
    ];
    expect(claim.where).toMatchObject({
      id: 'g1',
      status: 'AUTHORISED',
      consumedAt: null,
      supersededByResetId: null,
      expiresAt: { gt: now },
    });
    expect(claim.data).toEqual({ status: 'CONSUMED', consumedAt: now });
    tx.visitCheckInMethodGrant.updateMany.mockResolvedValue({ count: 0 });
    await expect(svc.claimForCheckIn(tx as never, 'g1', now)).resolves.toBe(
      false,
    );
  });
});

describe('an office-authorised check-in outside the area (D3)', () => {
  function build(existing: unknown = null) {
    const created: Record<string, unknown>[] = [];
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      ecmException: {
        findFirst: jest.fn().mockResolvedValue(existing),
        create: jest.fn(({ data }: { data: Record<string, unknown> }) => {
          const row = { id: 'x1', ...data };
          created.push(row);
          return Promise.resolve(row);
        }),
      },
    };
    const prisma = {
      ecmVisitEvaluation: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'ev1',
          scheduledJobId: 'job1',
          criticality: 'STANDARD',
          arrivalClassification: 'ON_TIME',
          durationClassification: 'NORMAL',
          missedClassification: 'NONE',
          operationalExceptionCodes: ['OUTSIDE_GEOFENCE'],
          actualCheckInAt: null,
          actualCheckOutAt: null,
          plannedEndDateTime: null,
          scheduledJob: { metadata: {} },
        }),
      },
      visitAttendanceEvent: {
        findFirst: jest.fn().mockResolvedValue({
          checkInMethodGrant: {
            id: 'g1',
            decidedByName: 'Abeeha Office',
            officeNote: null,
            officeReason: { label: 'GPS not working' },
          },
        }),
      },
      ecmException: { findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const audit = { append: jest.fn().mockResolvedValue(undefined) };
    const alerts = { applySlaAndAlert: jest.fn() };
    const svc = new EcmExceptionsService(
      prisma as never,
      audit as never,
      alerts as never,
      {} as never,
    );
    return { svc, created, tx, audit, alerts };
  }

  it('is recorded already closed, naming who authorised it and why, and nobody is alerted', async () => {
    const { svc, created, audit, alerts } = build();
    await svc.syncFromEvaluation('ev1');
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      kind: 'OUTSIDE_GEOFENCE',
      lifecycle: EcmExceptionLifecycle.CLOSED,
      reasonCode: OFFICE_AUTHORISED_REASON_CODE,
      resolutionNote:
        'Office authorised Manual check-in (GPS not working) · by Abeeha Office',
    });
    expect(alerts.applySlaAndAlert).not.toHaveBeenCalled();
    expect(audit.append).toHaveBeenCalledWith(
      expect.objectContaining({ ecmExceptionId: 'x1' }),
    );
  });

  it('is recorded once: re-evaluating the visit does not raise it again', async () => {
    const { svc, created, tx, alerts } = build({
      id: 'x0',
      reasonCode: OFFICE_AUTHORISED_REASON_CODE,
    });
    await svc.syncFromEvaluation('ev1');
    expect(created).toHaveLength(0);
    const [[lookup]] = tx.ecmException.findFirst.mock.calls as [
      [{ where: { OR: unknown[] } }],
    ];
    expect(lookup.where.OR).toContainEqual({
      reasonCode: OFFICE_AUTHORISED_REASON_CODE,
    });
    expect(alerts.applySlaAndAlert).not.toHaveBeenCalled();
  });
});

describe('the clock-in log line (U1)', () => {
  const base = {
    isMockLocation: false,
    outsideGeofence: false,
    distanceMeters: null,
    nfcTagLabel: null,
    manualReasonLabel: null,
    authorisedByName: null,
    officeAuthorised: false,
    manualNotes: null,
    outsideGeofenceReason: null,
  };

  it('a mock location is never "GPS confirmed"', () => {
    expect(
      checkInLogDetail({ ...base, method: 'GPS', isMockLocation: true }),
    ).toBe("Location can't be trusted (mock location)");
    expect(checkInLogDetail({ ...base, method: 'GPS' })).toBe('GPS confirmed');
  });

  it('an office-authorised Manual check-in names the office reason and who authorised it', () => {
    expect(
      checkInLogDetail({
        ...base,
        method: 'MANUAL',
        outsideGeofence: true,
        distanceMeters: 300,
        manualReasonLabel: 'GPS not working',
        authorisedByName: 'Abeeha Office',
        officeAuthorised: true,
        manualNotes: 'Side door',
      }),
    ).toBe(
      'Manual, authorised by office (GPS not working)\nAuthorised by Abeeha Office\nOutside the visit area (300 m away)\nClock in notes: Side door',
    );
  });
});
