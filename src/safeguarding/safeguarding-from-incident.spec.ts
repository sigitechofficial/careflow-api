import {
  SafeguardingCategory,
  SafeguardingRisk,
  SafeguardingStatus,
} from '@prisma/client';
import {
  incidentIsSafeguardingConcern,
  safeguardingCategoryForIncident,
  safeguardingRiskForSeverity,
} from './safeguarding-from-incident.util';
import { SafeguardingService } from './safeguarding.service';

/** SG-1: a safeguarding incident opens or links a case on the Safeguarding register. */
describe('safeguarding from an incident', () => {
  it('a safeguarding concern: the "Safeguarding Concern" type or the review flag', () => {
    expect(incidentIsSafeguardingConcern({ categoryKey: 'SAFEGUARDING' })).toBe(
      true,
    );
    expect(
      incidentIsSafeguardingConcern({
        categoryKey: 'FALL',
        reviewSafeguardingConcern: true,
      }),
    ).toBe(true);
    expect(
      incidentIsSafeguardingConcern({
        categoryKey: 'FALL',
        reviewSafeguardingConcern: false,
      }),
    ).toBe(false);
  });

  it('category from the safeguarding subtype, risk from severity', () => {
    expect(
      safeguardingCategoryForIncident({
        categoryKey: 'SAFEGUARDING',
        subtypeKey: 'FINANCIAL_ABUSE',
      }),
    ).toBe(SafeguardingCategory.FINANCIAL);
    expect(
      safeguardingCategoryForIncident({ categoryKey: 'FALL', subtypeKey: 'X' }),
    ).toBe(SafeguardingCategory.OTHER);
    expect(safeguardingRiskForSeverity('CRITICAL')).toBe(SafeguardingRisk.HIGH);
    expect(safeguardingRiskForSeverity('LOW')).toBe(SafeguardingRisk.LOW);
    expect(safeguardingRiskForSeverity('MEDIUM')).toBe(SafeguardingRisk.MEDIUM);
  });

  const incident = {
    id: 'inc-1',
    referenceNumber: 'INC-2026-0042',
    description: 'Bruising on Abeeha’s arm; family member seen grabbing her',
    severity: 'HIGH',
    privacyLevel: 'NORMAL',
    occurredAt: new Date('2026-12-14T09:00:00Z'),
    locationId: 'loc-1',
    primaryServiceUserId: 'su-1',
    safeguardingCaseId: null as string | null,
    deletedAt: null,
    category: { key: 'SAFEGUARDING', label: 'Safeguarding Concern' },
    subtype: { key: 'PHYSICAL_ABUSE', label: 'Physical Abuse' },
  };

  function build(
    opts: { linkedCase?: { id: string; referenceNumber: string } } = {},
  ) {
    const tx = {
      incident: {
        findFirst: jest.fn().mockResolvedValue({
          safeguardingCaseId: opts.linkedCase?.id ?? null,
        }),
        update: jest.fn(),
      },
      safeguardingCase: {
        findFirst: jest.fn().mockResolvedValue(opts.linkedCase ?? null),
        create: jest.fn((args: { data: Record<string, unknown> }) =>
          Promise.resolve({ id: 'case-1', ...args.data }),
        ),
      },
      safeguardingNumberSequence: {
        upsert: jest.fn().mockResolvedValue({ lastValue: 7 }),
      },
      safeguardingEvent: { create: jest.fn() },
    };
    const prisma = {
      incident: {
        findFirst: jest.fn().mockResolvedValue({
          ...incident,
          safeguardingCaseId: opts.linkedCase?.id ?? null,
        }),
      },
      safeguardingCase: {
        findFirst: jest.fn().mockResolvedValue(opts.linkedCase ?? null),
      },
      organisationGeneralSettings: {
        findFirst: jest.fn().mockResolvedValue({ timezone: 'Europe/London' }),
      },
      $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const audit = { logAudit: jest.fn() };
    const orgScope = {
      fromRequestUser: jest.fn().mockReturnValue({ locationIds: null }),
      resolveListLocationIds: jest.fn().mockReturnValue(null),
    };
    const service = new SafeguardingService(
      prisma as never,
      audit as never,
      orgScope as never,
    );
    return { service, tx, prisma };
  }

  it('opens a case with the incident’s person, branch, type and severity, and links it both ways', async () => {
    const { service, tx } = build();
    const result = await service.openFromIncident('inc-1', null);
    expect(result).toMatchObject({ id: 'case-1', created: true });
    expect(tx.safeguardingCase.create.mock.calls[0][0].data).toMatchObject({
      category: SafeguardingCategory.PHYSICAL,
      riskLevel: SafeguardingRisk.HIGH,
      aboutServiceUserId: 'su-1',
      locationId: 'loc-1',
      raisedByRole: 'Incident',
      description: expect.stringContaining(
        'From incident INC-2026-0042 (Safeguarding Concern — Physical Abuse)',
      ),
    });
    expect(tx.incident.update).toHaveBeenCalledWith({
      where: { id: 'inc-1' },
      data: { safeguardingCaseId: 'case-1' },
    });
  });

  it('a confidential incident: the case points to it and never copies what it says (I-7)', async () => {
    const { service, tx, prisma } = build();
    prisma.incident.findFirst.mockResolvedValue({ ...incident, privacyLevel: 'HIGHLY_CONFIDENTIAL' });
    await service.openFromIncident('inc-1', null);
    const { description } = tx.safeguardingCase.create.mock.calls[0][0].data as { description: string };
    expect(description).toContain('From incident INC-2026-0042');
    expect(description).toContain('confidential');
    expect(description).not.toContain('Bruising');
  });

  it('an incident made confidential later: the copied text is replaced, the office’s own text is left', async () => {
    const { service, prisma } = build();
    const update = jest.fn();
    Object.assign(prisma.safeguardingCase, { update });
    prisma.incident.findFirst.mockResolvedValue({ ...incident, safeguardingCaseId: 'case-1', privacyLevel: 'RESTRICTED' });
    const kase = (description: string) =>
      prisma.safeguardingCase.findFirst.mockResolvedValueOnce({ id: 'case-1', referenceNumber: 'SG-2026-0001', description });

    kase(`From incident INC-2026-0042 (Safeguarding Concern — Physical Abuse): ${incident.description}`);
    await expect(service.hideConfidentialIncidentText('inc-1')).resolves.toEqual({ referenceNumber: 'SG-2026-0001', hidden: true });
    expect(update.mock.calls[0][0].data.description).not.toContain('Bruising');

    kase('Written by the safeguarding lead');
    await expect(service.hideConfidentialIncidentText('inc-1')).resolves.toEqual({ referenceNumber: 'SG-2026-0001', hidden: false });
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('an incident already linked keeps its case (no second case)', async () => {
    const { service, tx } = build({
      linkedCase: { id: 'case-9', referenceNumber: 'SG-2026-0009' },
    });
    await expect(service.openFromIncident('inc-1', 'user-1')).resolves.toEqual({
      id: 'case-9',
      referenceNumber: 'SG-2026-0009',
      created: false,
    });
    expect(tx.safeguardingCase.create).not.toHaveBeenCalled();
  });

  it('links to an open case, but not a closed one', async () => {
    const { service, prisma, tx } = build();
    const actor = { id: 'user-1', permissions: [] } as never;
    prisma.safeguardingCase.findFirst.mockResolvedValueOnce({
      id: 'case-2',
      referenceNumber: 'SG-2026-0002',
      status: SafeguardingStatus.INVESTIGATING,
    });
    await expect(
      service.linkIncident(actor, 'inc-1', 'case-2'),
    ).resolves.toEqual({
      id: 'case-2',
      referenceNumber: 'SG-2026-0002',
    });
    expect(tx.incident.update).toHaveBeenCalledWith({
      where: { id: 'inc-1' },
      data: { safeguardingCaseId: 'case-2' },
    });

    prisma.safeguardingCase.findFirst.mockResolvedValueOnce({
      id: 'case-3',
      referenceNumber: 'SG-2026-0003',
      status: SafeguardingStatus.CLOSED,
    });
    await expect(
      service.linkIncident(actor, 'inc-1', 'case-3'),
    ).rejects.toThrow(/closed/);
  });
});
