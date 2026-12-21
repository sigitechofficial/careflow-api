import { MedicationCovertAgreementsService, resolveCovertDates } from './medication-covert-agreements.service';
import type { CreateCovertAgreementDto } from './dto/covert-agreement.dto';

describe('covert agreement dates (M-2)', () => {
  const today = '2026-12-16';
  it('accepts a past decision with a later review', () => {
    expect(resolveCovertDates('2026-12-10', '2027-03-10', today).reviewDate.toISOString()).toBe('2027-03-10T00:00:00.000Z');
    expect(() => resolveCovertDates('2026-12-10', today, today)).not.toThrow();
  });
  it.each([
    ['2026-12-17', '2027-03-10', 'The decision date cannot be in the future'],
    ['2026-12-10', '2026-12-10', 'The review date must be after the decision date'],
    ['2026-06-10', '2026-12-01', 'The review date cannot be in the past'],
    ['2026-02-30', '2026-12-30', 'The decision date must be a valid'],
  ])('refuses %s with review %s', (decision, review, message) => {
    expect(() => resolveCovertDates(decision, review, today)).toThrow(message);
  });
});

describe('recording a new decision (M-2)', () => {
  const dto = {
    medicationId: 'med-1',
    decisionDate: '2026-01-02',
    reviewDate: '2099-01-01',
    bestInterestsReason: 'Lacks capacity for this decision',
    peopleInvolved: 'GP, daughter',
    prescriberName: 'Dr Test',
    howGiven: 'In yoghurt',
  } as CreateCovertAgreementDto;
  const build = (inForce: { id: string } | null, med: { id: string } | null = { id: 'med-1' }) => {
    const table = {
      findFirst: jest.fn().mockResolvedValue(inForce),
      update: jest.fn(),
      create: jest.fn().mockResolvedValue({ id: 'new' }),
    };
    const prisma = {
      organisationGeneralSettings: { findFirst: jest.fn().mockResolvedValue(null) },
      serviceUserMedication: { findFirst: jest.fn().mockResolvedValue(med) },
      medicationCovertAgreement: table,
      $transaction: (fn: (tx: unknown) => unknown) => fn({ medicationCovertAgreement: table }),
    };
    const audit = { logAudit: jest.fn() };
    return { service: new MedicationCovertAgreementsService(prisma as never, audit as never), table, audit };
  };

  it('ends the agreement in force and keeps it on record', async () => {
    const { service, table, audit } = build({ id: 'old' });
    await service.create('u1', 'su-1', dto, {} as never);
    expect(table.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'old' }, data: expect.objectContaining({ endedReason: 'Replaced by a new decision' }) }),
    );
    expect(audit.logAudit).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ replacedAgreementId: 'old' }) }));
  });

  it('refuses a medicine that is not this person’s', async () => {
    const { service, table } = build(null, null);
    await expect(service.create('u1', 'su-1', dto, {} as never)).rejects.toThrow('not found');
    expect(table.create).not.toHaveBeenCalled();
  });
});
