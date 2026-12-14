import { VisitObservationsCatalogService } from './visit-observations-catalog.service';

/** OB-V4 follow-up: the blood sugar definition carries its timing field and the OBS_GLUCOSE_TIMING rule. */
function service(rule: string) {
  const svc = Object.create(
    VisitObservationsCatalogService.prototype,
  ) as VisitObservationsCatalogService;
  const empty = {
    findMany: jest.fn().mockResolvedValue([]),
    findFirst: jest.fn().mockResolvedValue(null),
  };
  const models: Record<string, unknown> = {
    observationType: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 't-bs',
          code: 'BLOOD_SUGAR',
          name: 'Blood sugar',
          unitLabel: 'mmol/L',
          valueKind: 'NUMBER',
          usesNews2: false,
          allowsMultipleReadings: false,
          isActive: true,
          sortOrder: 1,
        },
      ]),
    },
  };
  const prisma = new Proxy(models, {
    get: (t, k: string) => (k in t ? t[k] : empty),
  });
  Object.assign(svc, {
    prisma,
    carePolicies: { value: jest.fn().mockResolvedValue(rule) },
  });
  return svc;
}

type Def = {
  glucoseTiming: { required: boolean; options: unknown[] } | null;
  form: { fields: Array<{ key: string; required: boolean }> };
};
const glucose = (payload: unknown): Def =>
  (payload as { definitionsByTypeCode: Record<string, Def> })
    .definitionsByTypeCode.blood_sugar;

describe('blood sugar timing in the observation definition (OB-V4)', () => {
  it('is required when OBS_GLUCOSE_TIMING says so', async () => {
    const def = glucose(await service('REQUIRED').buildCatalogPayload('su1'));
    expect(def.glucoseTiming).toMatchObject({ required: true });
    expect(def.glucoseTiming?.options).toHaveLength(4);
    expect(def.form.fields.find((f) => f.key === 'timing')).toMatchObject({
      required: true,
    });
  });

  it('is offered but optional when the office makes it optional', async () => {
    const def = glucose(await service('OPTIONAL').buildCatalogPayload('su1'));
    expect(def.glucoseTiming).toMatchObject({ required: false });
    expect(def.form.fields.find((f) => f.key === 'timing')).toMatchObject({
      required: false,
    });
  });
});
