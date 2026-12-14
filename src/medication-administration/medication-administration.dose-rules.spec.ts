import {
  MedicationAdministrationStatus,
  MedicationKind,
  MedicationRecordStatus,
} from '@prisma/client';
import { MedicationAdministrationService } from './medication-administration.service';

/**
 * M-6: a dose the office records as given follows the carer app's dose rules: not later than now,
 * not outside the medicine's dates or after it was stopped, and the PRN gap / 24-hour maximum under
 * PRN_LIMIT_RULE.
 */
describe('MedicationAdministrationService — office dose rules (M-6)', () => {
  const now = Date.now();
  const iso = (hoursAgo: number) =>
    new Date(now - hoursAgo * 3_600_000).toISOString();

  function build(
    opts: {
      rule?: string;
      given?: string[];
      med?: Record<string, unknown>;
    } = {},
  ) {
    const med = {
      id: 'med-1',
      serviceUserId: 'su-1',
      medicationName: 'Paracetamol',
      medicationKind: MedicationKind.PRN,
      status: MedicationRecordStatus.ACTIVE,
      statusEndedAt: null,
      startDate: null,
      endDate: null,
      prnMinGapHours: 4,
      prnMaxDosesIn24Hours: 2,
      dose: '1 tablet',
      strength: '500mg',
      route: null,
      medicationPack: null,
      isControlledMedication: false,
      ...opts.med,
    };
    const create = jest.fn((args: { data: Record<string, unknown> }) =>
      Promise.resolve({ id: 'event-1', ...args.data, createdAt: new Date() }),
    );
    const prisma = {
      serviceUser: { findFirst: jest.fn().mockResolvedValue({ id: 'su-1' }) },
      serviceUserMedication: { findFirst: jest.fn().mockResolvedValue(med) },
      // No status code rows: the status sent is used as it is.
      medicationStatusCode: { findFirst: jest.fn().mockResolvedValue(null) },
      organisationGeneralSettings: {
        findFirst: jest.fn().mockResolvedValue({ timezone: 'Europe/London' }),
      },
      medicationAdministrationEvent: {
        findMany: jest
          .fn()
          .mockResolvedValue(
            (opts.given ?? []).map((d) => ({ actualDateTime: new Date(d) })),
          ),
        create,
      },
      medicationStockRecord: { upsert: jest.fn() },
      $transaction: jest.fn(),
    };
    const notifications = { notifyAdministrationEvent: jest.fn() };
    const policies = {
      value: jest.fn().mockResolvedValue(opts.rule ?? 'BLOCK'),
    };
    const service = new MedicationAdministrationService(
      prisma as never,
      { logAudit: jest.fn() } as never,
      notifications as never,
      undefined,
      policies as never,
    );
    return { service, create, notifications, policies };
  }

  const dose = (actualDateTime: string, extra: Record<string, unknown> = {}) =>
    ({
      serviceUserMedicationId: 'med-1',
      status: MedicationAdministrationStatus.GIVEN,
      actualDateTime,
      prnReason: 'Abeeha had a headache',
      ...extra,
    }) as never;

  it('refuses a time later than now', async () => {
    const { service, create } = build();
    await expect(
      service.create('user-1', 'su-1', dose(iso(-2)), {} as never),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOSE_TIME_IN_FUTURE' }),
    });
    expect(create).not.toHaveBeenCalled();
  });

  it('refuses a dose after the medicine was stopped', async () => {
    const { service, create } = build({
      med: {
        status: MedicationRecordStatus.ENDED,
        statusEndedAt: new Date(now - 3 * 3_600_000),
      },
    });
    await expect(
      service.create('user-1', 'su-1', dose(iso(1)), {} as never),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'MEDICATION_NOT_ACTIVE' }),
    });
    expect(create).not.toHaveBeenCalled();
  });

  it('PRN over the 24-hour maximum with "Block": refused, for this service user\'s rule', async () => {
    const { service, create, policies } = build({
      rule: 'BLOCK',
      given: [iso(10), iso(6)],
    });
    await expect(
      service.create('user-1', 'su-1', dose(iso(0)), {} as never),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'PRN_MAX_REACHED' }),
    });
    expect(policies.value).toHaveBeenCalledWith('PRN_LIMIT_RULE', {
      serviceUserId: 'su-1',
    });
    expect(create).not.toHaveBeenCalled();
  });

  it('PRN over the maximum with "Allow with a reason": saved, marked for review, the office is told why', async () => {
    const { service, create, notifications } = build({
      rule: 'ALLOW_WITH_REASON',
      given: [iso(10), iso(6)],
    });
    await service.create(
      'user-1',
      'su-1',
      dose(iso(0), {
        prnOverrideReason: 'Severe pain, GP advised a further dose',
      }),
      {} as never,
    );
    expect(create.mock.calls[0][0].data).toMatchObject({
      prnOverLimit: true,
      prnOverLimitDetail: 'Dose 3 in 24 hours (maximum 2)',
      prnOverrideReason: 'Severe pain, GP advised a further dose',
    });
    expect(notifications.notifyAdministrationEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        prnOverLimitDetail:
          'Dose 3 in 24 hours (maximum 2). Reason given: Severe pain, GP advised a further dose',
      }),
    );
  });

  it('a refused or missed dose is not checked against the dose rules', async () => {
    const { service, policies, create } = build({
      rule: 'BLOCK',
      given: [iso(10), iso(6)],
    });
    await service.create(
      'user-1',
      'su-1',
      dose(iso(0), {
        status: MedicationAdministrationStatus.REFUSED,
        reason: 'Abeeha declined',
      }),
      {} as never,
    );
    expect(policies.value).not.toHaveBeenCalled();
    expect(create.mock.calls[0][0].data).toMatchObject({ status: 'REFUSED' });
    expect(create.mock.calls[0][0].data.prnOverLimit).toBeUndefined();
  });
});
