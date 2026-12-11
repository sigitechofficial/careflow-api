import { BadRequestException } from '@nestjs/common';
import { gradeReading } from './observation-classifier';
import {
  impossibleReading,
  ObservationThresholdsService,
  validateRange,
} from './observation-thresholds.service';
import { buildObsBoundsFromThresholds } from '../employee-app/employee-app-observations.catalog';

const PULSE = {
  field: 'value',
  normalLow: 51,
  normalHigh: 90,
  criticalLow: 40,
  criticalHigh: 131,
  acceptedLow: 20,
  acceptedHigh: 250,
};
const SPO2 = {
  field: 'value',
  normalLow: 96,
  normalHigh: null,
  criticalLow: 91,
  criticalHigh: null,
  acceptedLow: 50,
  acceptedHigh: 100,
};
const SYS = {
  field: 'systolic',
  normalLow: 100,
  normalHigh: 150,
  criticalLow: 90,
  criticalHigh: 180,
  acceptedLow: 50,
  acceptedHigh: 300,
};
const DIA = {
  field: 'diastolic',
  normalLow: 60,
  normalHigh: 90,
  criticalLow: 40,
  criticalHigh: 120,
  acceptedLow: 20,
  acceptedHigh: 200,
};

describe('accepted range (OB-V1)', () => {
  it('refuses the run 20 readings with a clear message', () => {
    expect(impossibleReading({ value: 120 }, [SPO2], '%')).toBe(
      'Check the reading: 120 % isn’t possible (accepted 50–100 %). Re-take it, or record "Unable to take" with a reason.'.replace(
        '’',
        "'",
      ),
    );
    expect(impossibleReading({ value: 400 }, [PULSE], 'bpm')).toContain(
      '400 bpm',
    );
    expect(
      impossibleReading(
        { value: 0 },
        [{ ...PULSE, acceptedLow: 0.5, acceptedHigh: 50 }],
        'mmol/L',
      ),
    ).toContain('0 mmol/L');
    expect(
      impossibleReading({ systolic: 120, diastolic: 250 }, [SYS, DIA], 'mmHg'),
    ).toContain('Diastolic 250');
  });
  it('a critical but possible reading is saved', () => {
    expect(impossibleReading({ value: 160 }, [PULSE], 'bpm')).toBeNull();
    expect(gradeReading({ value: 160 }, [PULSE]).severity).toBe('CRITICAL');
  });
  it('the service throws OBSERVATION_NOT_POSSIBLE before anything is saved', async () => {
    const prisma = {
      observationThreshold: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            {
              field: 'value',
              serviceUserId: null,
              normalLow: 96,
              normalHigh: null,
              criticalLow: 91,
              criticalHigh: null,
              acceptedLow: 50,
              acceptedHigh: 100,
            },
          ]),
      },
      serviceUserUsualParameter: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
    };
    const svc = new ObservationThresholdsService(prisma as never);
    await expect(
      svc.assertReadingPossible({
        observationTypeId: 't',
        typeCode: 'OXYGEN_SATURATION',
        serviceUserId: 'su',
        unit: '%',
        numericValue: 120,
      }),
    ).rejects.toMatchObject({ response: { code: 'OBSERVATION_NOT_POSSIBLE' } });
  });
  it('a client row without an accepted range keeps the organisation’s', async () => {
    const prisma = {
      observationThreshold: {
        findMany: jest.fn().mockResolvedValue([
          {
            field: 'value',
            serviceUserId: null,
            normalLow: 51,
            normalHigh: 90,
            criticalLow: 40,
            criticalHigh: 131,
            acceptedLow: 20,
            acceptedHigh: 250,
          },
          {
            field: 'value',
            serviceUserId: 'su',
            normalLow: 45,
            normalHigh: 95,
            criticalLow: 35,
            criticalHigh: 140,
            acceptedLow: null,
            acceptedHigh: null,
          },
        ]),
      },
      serviceUserUsualParameter: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
    };
    const rows = await new ObservationThresholdsService(
      prisma as never,
    ).thresholdsFor('t', 'su');
    expect(rows[0]).toMatchObject({
      normalLow: 45,
      criticalHigh: 140,
      acceptedLow: 20,
      acceptedHigh: 250,
    });
  });
});

describe('office range rules', () => {
  it('accepted ≤ critical ≤ normal, so a critical reading can always be saved', () => {
    expect(() =>
      validateRange({
        field: 'value',
        acceptedLow: 50,
        criticalLow: 91,
        normalLow: 96,
        acceptedHigh: 100,
      }),
    ).not.toThrow();
    expect(() =>
      validateRange({ field: 'value', acceptedLow: 95, criticalLow: 91 }),
    ).toThrow(BadRequestException);
    expect(() =>
      validateRange({ field: 'value', normalHigh: 150, criticalHigh: 140 }),
    ).toThrow(BadRequestException);
  });
});

describe('app bands = server thresholds (OB-V2, OB-V3)', () => {
  it('pulse critical is the server’s 131, not an invented band', () => {
    const b = buildObsBoundsFromThresholds({ unit: 'bpm', primary: PULSE });
    expect(b).toMatchObject({
      warningMin: 51,
      warningMax: 90,
      criticalMin: 40,
      criticalMax: 131,
      plausibleMin: 20,
      plausibleMax: 250,
      criticalInclusive: true,
    });
  });
  it('blood pressure label is 100–150, and diastolic comes along', () => {
    const b = buildObsBoundsFromThresholds({
      unit: 'mmHg',
      primary: SYS,
      secondary: {
        key: 'diastolic',
        label: 'Diastolic',
        unit: 'mmHg',
        row: DIA,
      },
    });
    expect(b.normalRangeLabel).toBe('100–150 mmHg');
    expect(b.secondary).toMatchObject({
      criticalMax: 120,
      normalRangeLabel: '60–90 mmHg',
    });
  });
  it('a one-sided normal range is closed with the accepted limit', () => {
    const b = buildObsBoundsFromThresholds({ unit: '%', primary: SPO2 });
    expect(b).toMatchObject({
      warningMin: 96,
      warningMax: 100,
      normalRangeLabel: '96% or more'.replace('%', ' %'),
    });
  });
});
