import { ScheduledJobStatus, ScheduledVisitStatus, VisitDeliveryOutcome } from '@prisma/client';
import { ECM_PLATFORM_DEFAULTS, evaluateEcmTiming } from '../ecm/ecm-timing.util';
import {
  deliveryOutcomeFromContract,
  leavingSafeChecksRecord,
  mapVisitOutcomeToStatus,
  statusToContractLabel,
} from '../employee-app/employee-app-contract.util';
import { timebankCareNotDelivered } from '../service-user-hours/service-user-timebank.util';
import { deriveJobStatusFromVisits } from './scheduling-job-status.util';
import { resolveCareNotDelivered } from './visit-care-not-delivered-reason.util';
import { assessVisitDeliveryFromJobLike } from './visit-delivery-assessment.util';
import {
  isCareDeliveredStatus,
  isClosedAfterAttendanceStatus,
  isVisitNotDelivered,
} from './visit-status-groups.util';

/** D1 / X24: "care not delivered" is a status of its own, and the clock-out declaration is data. */
describe('visit not delivered (D1 / X24)', () => {
  describe('status groups', () => {
    it('not delivered is closed after attendance but is not delivered care', () => {
      expect(isClosedAfterAttendanceStatus('NOT_DELIVERED')).toBe(true);
      expect(isCareDeliveredStatus('NOT_DELIVERED')).toBe(false);
      expect(isCareDeliveredStatus('COMPLETED')).toBe(true);
      expect(isClosedAfterAttendanceStatus('MISSED')).toBe(false);
    });

    it('reads pre-D1 metadata for one release', () => {
      expect(isVisitNotDelivered('COMPLETED', { careNotDelivered: true })).toBe(true);
      expect(isVisitNotDelivered('COMPLETED', {})).toBe(false);
    });
  });

  describe('carer-app contract', () => {
    it('"not met" means care not delivered, never "did not attend"', () => {
      expect(mapVisitOutcomeToStatus('not_met', undefined)).toBe('NOT_DELIVERED');
      expect(mapVisitOutcomeToStatus('partially_met', undefined)).toBe('PARTIALLY_COMPLETED');
      expect(mapVisitOutcomeToStatus('fully_delivered', undefined)).toBe('COMPLETED');
    });

    it('maps the declaration to the typed outcome', () => {
      expect(deliveryOutcomeFromContract('not_met')).toBe(VisitDeliveryOutcome.NOT_MET);
      expect(deliveryOutcomeFromContract('partially_met')).toBe(VisitDeliveryOutcome.PARTIALLY_MET);
      expect(deliveryOutcomeFromContract(undefined)).toBeUndefined();
      expect(statusToContractLabel('NOT_DELIVERED')).toBe('not_delivered');
    });

    it('keeps the leaving checks exactly as answered', () => {
      expect(
        leavingSafeChecksRecord({ personSafeComfortable: true, homeSecure: false, extra: 'x' }),
      ).toEqual({ personSafeComfortable: true, homeSecure: false });
      expect(leavingSafeChecksRecord(undefined)).toBeUndefined();
    });
  });

  describe('job status from visits', () => {
    it('all not delivered → job not delivered; mixed with completed → partly', () => {
      expect(
        deriveJobStatusFromVisits([{ status: ScheduledVisitStatus.NOT_DELIVERED }]),
      ).toBe(ScheduledJobStatus.NOT_DELIVERED);
      expect(
        deriveJobStatusFromVisits([
          { status: ScheduledVisitStatus.COMPLETED },
          { status: ScheduledVisitStatus.NOT_DELIVERED },
        ]),
      ).toBe(ScheduledJobStatus.PARTIALLY_COMPLETED);
    });
  });

  describe('ECM timing (A7)', () => {
    const plannedStart = new Date('2026-07-16T08:00:00.000Z');
    const plannedEnd = new Date('2026-07-16T09:00:00.000Z');

    it('no duration verdict and never potential missed', () => {
      const result = evaluateEcmTiming({
        plannedStart,
        plannedEnd,
        actualStart: new Date('2026-07-16T08:02:00.000Z'),
        actualEnd: new Date('2026-07-16T08:07:00.000Z'),
        thresholds: { ...ECM_PLATFORM_DEFAULTS },
        careNotDelivered: true,
        now: new Date('2026-07-16T12:00:00.000Z'),
      });
      expect(result.durationClassification).toBe('NOT_ASSESSED');
      expect(result.missedClassification).toBe('NONE');

      const noCheckIn = evaluateEcmTiming({
        plannedStart,
        plannedEnd,
        actualStart: null,
        actualEnd: null,
        thresholds: { ...ECM_PLATFORM_DEFAULTS },
        careNotDelivered: true,
        now: new Date('2026-07-16T12:00:00.000Z'),
      });
      expect(noCheckIn.missedClassification).toBe('NONE');
    });

    it('a delivered 5-minute visit is still a short visit', () => {
      const result = evaluateEcmTiming({
        plannedStart,
        plannedEnd,
        actualStart: new Date('2026-07-16T08:02:00.000Z'),
        actualEnd: new Date('2026-07-16T08:07:00.000Z'),
        thresholds: { ...ECM_PLATFORM_DEFAULTS },
      });
      expect(result.durationClassification).toBe('SHORT_VISIT');
    });
  });

  describe('delivery assessment', () => {
    it('labels not delivered and drops the time-only verdicts', () => {
      const assessment = assessVisitDeliveryFromJobLike({
        status: 'NOT_DELIVERED',
        scheduledStartDateTime: '2026-07-16T08:00:00.000Z',
        scheduledEndDateTime: '2026-07-16T09:00:00.000Z',
        actualStartDateTime: '2026-07-16T08:00:00.000Z',
        actualEndDateTime: '2026-07-16T08:05:00.000Z',
      });
      expect(assessment.lifecycleStatus).toBe('NOT_DELIVERED');
      expect(assessment.lifecycleLabel).toBe('Not delivered');
      expect(assessment.durationExceptions).not.toContain('ACTUAL_SHORT_VISIT');
      expect(assessment.durationExceptions).not.toContain('EARLY_END');
      expect(assessment.flags[0]?.code).toBe('NOT_DELIVERED');
    });
  });

  describe('one reader for the not-delivered record', () => {
    it('prefers the typed visit columns, falls back to metadata', () => {
      expect(
        resolveCareNotDelivered({
          visitStatus: 'NOT_DELIVERED',
          notDeliveredReasonCode: 'CLIENT_REFUSED',
          notDeliveredNotes: 'Declined personal care (Abeeha)',
          metadata: { careNotDeliveredReasonCode: 'OTHER' },
        }),
      ).toEqual({
        reasonCode: 'CLIENT_REFUSED',
        reasonLabel: 'Client refused care',
        notes: 'Declined personal care (Abeeha)',
      });
      expect(
        resolveCareNotDelivered({
          visitStatus: 'COMPLETED',
          metadata: { careNotDelivered: true, careNotDeliveredReasonCode: 'CLIENT_NOT_HOME' },
        })?.reasonCode,
      ).toBe('CLIENT_NOT_HOME');
      expect(resolveCareNotDelivered({ visitStatus: 'COMPLETED', metadata: {} })).toBeNull();
    });

    it('pay and billing still see a not-delivered job by its status', () => {
      expect(timebankCareNotDelivered({}, ScheduledJobStatus.NOT_DELIVERED)).toEqual({
        reasonCode: null,
        notes: null,
      });
      expect(timebankCareNotDelivered({}, ScheduledJobStatus.COMPLETED)).toBeNull();
    });
  });
});
