import { MedicationAdministrationStatus } from '@prisma/client';
import { EmployeeAppVisitsService } from './employee-app-visits.service';

/** RT6 (run 27): clock-out counts the visit's doses with the same rule as the MAR list. */
type Gate = (ctx: unknown, dto: unknown) => Promise<void>;
type MedProgress = {
  dueCount: number;
  givenCount: number;
  recordedCount: number;
  notGiven: Array<{ name: string; status: MedicationAdministrationStatus }>;
  notRecorded: string[];
};

function build(med: MedProgress, rule = 'GIVEN') {
  const svc = Object.create(
    EmployeeAppVisitsService.prototype,
  ) as EmployeeAppVisitsService & Record<string, unknown>;
  Object.assign(svc, {
    resolveProgress: jest
      .fn()
      .mockResolvedValue({ tasksDone: 0, tasksTotal: 0 }),
    resolveMedicationProgress: jest.fn().mockResolvedValue(med),
    carePolicies: { value: jest.fn().mockResolvedValue(rule) },
    parseMetadata: () => ({}),
  });
  const gate = (
    svc as unknown as { assertFullDeliveryGates: Gate }
  ).assertFullDeliveryGates.bind(svc);
  return () => gate({ job: { serviceUserId: 'su1', metadata: null } }, {});
}

const amlodipineGivenParacetamolRefused: MedProgress = {
  dueCount: 2,
  givenCount: 1,
  recordedCount: 2,
  notGiven: [
    {
      name: 'Paracetamol 500mg tablets',
      status: MedicationAdministrationStatus.REFUSED,
    },
  ],
  notRecorded: [],
};

describe('clock-out medication rule (RT6)', () => {
  it('a dose with no outcome is outstanding, named, whatever the setting', async () => {
    const run = build(
      {
        ...amlodipineGivenParacetamolRefused,
        recordedCount: 1,
        notGiven: [],
        notRecorded: ['Paracetamol 500mg tablets'],
      },
      'RECORDED',
    );
    await expect(run()).rejects.toMatchObject({
      response: {
        code: 'OUTSTANDING_MEDICATION',
        reason: 'NOT_RECORDED',
        medicines: ['Paracetamol 500mg tablets'],
      },
    });
  });

  it('default "every dose given": a recorded refusal needs Partially met, and the message says why', async () => {
    await expect(
      build(amlodipineGivenParacetamolRefused)(),
    ).rejects.toMatchObject({
      response: {
        code: 'OUTSTANDING_MEDICATION',
        reason: 'NOT_GIVEN',
        message:
          'Every dose is recorded, but not all were given (Paracetamol 500mg tablets: refused). Choose Partially met.',
      },
    });
  });

  it('"every dose recorded": a recorded refusal can close as Fully met', async () => {
    await expect(
      build(amlodipineGivenParacetamolRefused, 'RECORDED')(),
    ).resolves.toBeUndefined();
  });
});
