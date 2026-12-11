import { BodyMapService } from './body-map.service';
import {
  assessPressureDamage,
  isNewPressureDamage,
} from './body-map-pressure-damage.util';
import { cleanBodyMapLocationText } from './body-map-location-text.util';
import { carerMayUpdateBodyMapRecord } from './body-map-carer-updates.util';

describe('pressure damage (BM-R3)', () => {
  it('the sub-type counts even when "Blanching" is answered, and the contradiction is kept', () => {
    const a = assessPressureDamage({
      subType: 'Non-blanching redness',
      blanching: 'Blanching',
    });
    expect(a.level).toBe('NON_BLANCHING');
    expect(a.contradictions).toEqual([
      '"Blanching" was answered for "Non-blanching redness"',
    ]);
    expect(isNewPressureDamage(a.level, 'NON_BLANCHING')).toBe(true);
  });
  it('suspected damage and ulcers are damage; codes work too', () => {
    expect(
      assessPressureDamage({ subType: 'Suspected pressure damage' }).level,
    ).toBe('DAMAGE');
    expect(
      assessPressureDamage({ subType: 'suspected_pressure_damage' }).level,
    ).toBe('DAMAGE');
    expect(
      assessPressureDamage({ subType: 'Pressure ulcer category 2' }).level,
    ).toBe('DAMAGE');
  });
  it('redness that blanches is not new damage at the default level, but is at "any redness"', () => {
    const a = assessPressureDamage({
      subType: 'Redness',
      blanching: 'Blanching',
    });
    expect(a).toEqual({ level: 'REDNESS', contradictions: [] });
    expect(isNewPressureDamage(a.level, 'NON_BLANCHING')).toBe(false);
    expect(isNewPressureDamage(a.level, 'ANY_REDNESS')).toBe(true);
  });
  it('a non-blanching answer or broken skin raises the level', () => {
    expect(
      assessPressureDamage({
        subType: 'Heel concern',
        blanching: 'Non-blanching',
      }).level,
    ).toBe('NON_BLANCHING');
    expect(
      assessPressureDamage({ subType: 'Redness', skinIntact: 'no' }).level,
    ).toBe('DAMAGE');
  });
});

describe('location text (BM-R6)', () => {
  it('drops the generated summary, keeps the carer’s words', () => {
    const known = { bodyPart: 'Sacrum', side: 'CENTRE', bodyView: 'BACK' };
    expect(
      cleanBodyMapLocationText(
        'Back · Sacrum · Centre · Back (48.2%, 51.2%) · sacrum-back',
        known,
      ),
    ).toBeNull();
    expect(
      cleanBodyMapLocationText(
        'Sacrum · just above the crease · sacrum-back',
        known,
      ),
    ).toBe('just above the crease');
    expect(cleanBodyMapLocationText('2cm left of spine', known)).toBe(
      '2cm left of spine',
    );
  });
});

describe('carer updates (BM-R1)', () => {
  it('follows the setting; all records by default', () => {
    expect(carerMayUpdateBodyMapRecord('INJURY', 'ALL')).toBe(true);
    expect(
      carerMayUpdateBodyMapRecord('SAFEGUARDING', 'ALL_EXCEPT_SAFEGUARDING'),
    ).toBe(false);
    expect(carerMayUpdateBodyMapRecord('INJURY', 'WOUND_AND_PRESSURE')).toBe(
      false,
    );
    expect(carerMayUpdateBodyMapRecord('PRESSURE', 'WOUND_AND_PRESSURE')).toBe(
      true,
    );
  });
});

describe('creating a pressure entry (BM-R3, BM-R5)', () => {
  function build(policy: Record<string, string> = {}) {
    const created: Record<string, unknown> = {};
    const raised: Array<Record<string, unknown>> = [];
    const tx = {
      bodyMapRecord: {
        create: jest.fn(({ data }: { data: Record<string, unknown> }) => {
          Object.assign(created, data);
          return { id: 'bm-1', ...data };
        }),
        findUniqueOrThrow: jest.fn(() => ({
          id: 'bm-1',
          ...created,
          firstNoticedAt: new Date(),
          nextReviewAt: null,
          closedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          markers: [
            {
              bodyPart: 'Sacrum',
              side: 'CENTRE',
              bodyView: 'BACK',
              id: 'mk-1',
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          ],
          reviews: [],
          photos: [],
          videos: [],
          links: [],
          createdBy: {
            id: 'carer-user',
            firstName: 'Abeeha',
            lastName: 'Carer',
            email: null,
          },
          recordedByEmployee: null,
          safeguardingCheck: null,
          woundAssessment: null,
          pressureAssessment: null,
          medicationSite: null,
        })),
      },
      bodyMapMarker: {
        create: jest.fn(({ data }: { data: Record<string, unknown> }) => ({
          id: 'mk-1',
          ...data,
        })),
      },
      bodyMapAuditLog: { create: jest.fn() },
      bodyMapPressureAssessment: { create: jest.fn() },
    };
    const prisma = {
      serviceUser: { findFirst: jest.fn().mockResolvedValue({ id: 'su' }) },
      scheduledVisit: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'v1',
          scheduledJobId: 'j1',
          serviceUserId: 'su',
        }),
      },
      scheduledJob: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ id: 'j1', serviceUserId: 'su' }),
      },
      $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const values: Record<string, string> = {
      BODY_MAP_PRESSURE_DAMAGE_FROM: 'NON_BLANCHING',
      BODY_MAP_PRESSURE_DAMAGE_ACTION: 'REVIEW_AND_NOTIFY',
      ...policy,
    };
    const carePolicies = {
      bodyMapReviewDueAt: jest.fn().mockResolvedValue(null),
      value: jest.fn((k: string) => Promise.resolve(values[k])),
    };
    const careAlerts = {
      raise: jest.fn((a: Record<string, unknown>) => {
        raised.push(a);
        return Promise.resolve({ raised: true });
      }),
    };
    const service = new BodyMapService(
      prisma as never,
      {} as never,
      { validateMedicationSiteForRecord: jest.fn() } as never,
      { syncForServiceUser: jest.fn() } as never,
      {} as never,
      careAlerts as never,
      carePolicies as never,
    );
    return { service, created, raised };
  }
  const dto = {
    serviceUserId: 'su',
    recordType: 'PRESSURE',
    subType: 'Non-blanching redness',
    riskLevel: 'LOW',
    bodyPart: 'Sacrum',
    side: 'CENTRE',
    bodyView: 'BACK',
    specificLocation:
      'Back · Sacrum · Centre · Back (48.2%, 51.2%) · sacrum-back',
    xCoordinate: 48,
    yCoordinate: 51,
    description: 'Red area',
    managerReviewRequired: false,
    pressureAssessment: {
      blanching: 'Blanching',
      repositioningRecorded: 'Yes',
    },
    scheduledJobId: 'j1',
    scheduledVisitId: 'v1',
  } as never;

  it('run 19 entry: review required, office told, contradiction flagged, carer named', async () => {
    const { service, created, raised } = build();
    await service.createRecord('carer-user', dto, { actorEmployeeId: 'e1' });
    expect(created).toMatchObject({
      managerReviewRequired: true,
      status: 'AWAITING_REVIEW',
      createdById: 'carer-user',
    });
    expect(created.observationDetails).toMatchObject({
      pressureDamage: { level: 'NON_BLANCHING', newDamage: true },
    });
    expect(raised[0]).toMatchObject({ kind: 'BODY_MAP_PRESSURE_DAMAGE' });
    expect(String(raised[0].detail)).toContain('"Blanching" was answered');
  });

  it('"Manager review only" reviews without telling the office', async () => {
    const { service, created, raised } = build({
      BODY_MAP_PRESSURE_DAMAGE_ACTION: 'REVIEW_ONLY',
    });
    await service.createRecord('carer-user', dto, { actorEmployeeId: 'e1' });
    expect(created).toMatchObject({ managerReviewRequired: true });
    expect(raised.every((r) => r.kind !== 'BODY_MAP_PRESSURE_DAMAGE')).toBe(
      true,
    );
  });
});
