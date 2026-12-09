import { rotaResetKeptReasons, rotaResetPlanKeptReason, type RotaResetJobFacts } from './rota-reset.util';

const NOW = new Date('2026-12-07T10:00:00Z');
const inHours = (h: number) => new Date(NOW.getTime() + h * 3_600_000);

const job = (over: Partial<RotaResetJobFacts> = {}): RotaResetJobFacts => ({
  id: 'j1',
  status: 'ALLOCATED',
  scheduledStartDateTime: inHours(72),
  visits: [{ status: 'PLANNED', actualStartDateTime: null, actualEndDateTime: null }],
  attendanceEvents: 0,
  careRecords: 0,
  timebankEntries: 0,
  reconciliations: [],
  cancellationOnInvoice: false,
  ...over,
});

const rec = (over: Partial<RotaResetJobFacts['reconciliations'][number]> = {}) => ({
  chargeLockedByInvoiceRunId: null,
  includedInInvoiceRunId: null,
  includedInPayrollRunId: null,
  paidByUkPayrollRunId: null,
  ...over,
});

describe('RP-90 rota reset: what a reset may remove', () => {
  it('removes a future, unworked visit outside the notice window (draft, unallocated or allocated)', () => {
    for (const status of ['DRAFT', 'UNALLOCATED', 'ALLOCATED'] as const) {
      expect(rotaResetKeptReasons(job({ status }), NOW, 24)).toEqual([]);
    }
  });

  it('keeps past visits and visits inside the notice window', () => {
    expect(rotaResetKeptReasons(job({ scheduledStartDateTime: inHours(-1) }), NOW, 24)).toEqual(['IN_THE_PAST']);
    expect(rotaResetKeptReasons(job({ scheduledStartDateTime: inHours(23) }), NOW, 24)).toEqual(['WITHIN_NOTICE_WINDOW']);
    expect(rotaResetKeptReasons(job({ scheduledStartDateTime: inHours(1) }), NOW, 0)).toEqual([]);
  });

  it('keeps completed, started and checked-in visits', () => {
    expect(rotaResetKeptReasons(job({ status: 'COMPLETED' }), NOW, 24)).toContain('COMPLETED');
    expect(rotaResetKeptReasons(job({ status: 'IN_PROGRESS' }), NOW, 24)).toContain('CHECKED_IN');
    expect(rotaResetKeptReasons(job({ attendanceEvents: 1 }), NOW, 24)).toEqual(['CHECKED_IN']);
    expect(
      rotaResetKeptReasons(job({ visits: [{ status: 'PLANNED', actualStartDateTime: inHours(-1), actualEndDateTime: null }] }), NOW, 24),
    ).toEqual(['CHECKED_IN']);
  });

  it('keeps priced, charge-locked, invoiced and paid visits', () => {
    expect(rotaResetKeptReasons(job({ reconciliations: [rec()] }), NOW, 24)).toEqual(['PRICED']);
    expect(rotaResetKeptReasons(job({ reconciliations: [rec({ chargeLockedByInvoiceRunId: 'r1' })] }), NOW, 24)).toEqual(['PRICED', 'CHARGE_LOCKED']);
    expect(rotaResetKeptReasons(job({ reconciliations: [rec({ includedInInvoiceRunId: 'r1' })] }), NOW, 24)).toEqual(['PRICED', 'ON_INVOICE']);
    expect(rotaResetKeptReasons(job({ reconciliations: [rec({ paidByUkPayrollRunId: 'p1' })] }), NOW, 24)).toEqual(['PRICED', 'PAID']);
    expect(rotaResetKeptReasons(job({ status: 'CANCELLED', cancellationOnInvoice: true }), NOW, 24)).toEqual(['ALREADY_CANCELLED', 'ON_INVOICE']);
  });

  it('keeps visits with care recorded, timebank entries, or a missed / attention status', () => {
    expect(rotaResetKeptReasons(job({ careRecords: 2 }), NOW, 24)).toEqual(['CARE_RECORDED']);
    expect(rotaResetKeptReasons(job({ timebankEntries: 1 }), NOW, 24)).toEqual(['IN_TIMEBANK']);
    expect(rotaResetKeptReasons(job({ status: 'MISSED' }), NOW, 24)).toEqual(['MISSED_OR_NEEDS_ATTENTION']);
    expect(rotaResetKeptReasons(job({ status: 'CALLED_OFF' }), NOW, 24)).toEqual(['ALREADY_CANCELLED']);
  });
});

describe('RP-90 rota reset: which plans may go', () => {
  const none = new Set<string>();
  it('removes draft plans and plans that have not started yet', () => {
    expect(rotaResetPlanKeptReason({ id: 'p', status: 'DRAFT', effectiveFrom: inHours(-500) }, NOW, none)).toBeNull();
    expect(rotaResetPlanKeptReason({ id: 'p', status: 'ACTIVE', effectiveFrom: inHours(48) }, NOW, none)).toBeNull();
  });
  it('keeps plans in force, ended plans and any plan that kept visits point at', () => {
    expect(rotaResetPlanKeptReason({ id: 'p', status: 'ACTIVE', effectiveFrom: inHours(-48) }, NOW, none)).toBe('IN_FORCE');
    expect(rotaResetPlanKeptReason({ id: 'p', status: 'SUSPENDED', effectiveFrom: inHours(-48) }, NOW, none)).toBe('IN_FORCE');
    expect(rotaResetPlanKeptReason({ id: 'p', status: 'ENDED', effectiveFrom: inHours(-48) }, NOW, none)).toBe('ENDED');
    expect(rotaResetPlanKeptReason({ id: 'p', status: 'DRAFT', effectiveFrom: inHours(48) }, NOW, new Set(['p']))).toBe('HAS_KEPT_VISITS');
  });
});
