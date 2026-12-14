import {
  gradeReading,
  gradeValue,
  news2Severity,
  parseNews2Payload,
  readingFields,
  scoreNews2,
  type ThresholdRow,
} from './observation-classifier';
import { calculateNews2Score } from './observation-clinical.catalog';

const SPO2: ThresholdRow = {
  field: 'value',
  normalLow: 96,
  normalHigh: null,
  criticalLow: 91,
  criticalHigh: null,
};
const SYS: ThresholdRow = {
  field: 'systolic',
  normalLow: 111,
  normalHigh: 219,
  criticalLow: 90,
  criticalHigh: 220,
};
const DIA: ThresholdRow = {
  field: 'diastolic',
  normalLow: 60,
  normalHigh: 90,
  criticalLow: 40,
  criticalHigh: 120,
};

const NORMAL_NEWS2 = {
  respirationRate: 16,
  oxygenSaturation: 97,
  airOrOxygen: 'AIR',
  systolic: 120,
  pulse: 70,
  consciousness: 'A',
  temperature: 36.8,
};

describe('observation classifier (RC15)', () => {
  describe('gradeValue', () => {
    it('grades SpO2 88 % as critical (OB1: was stored as "normal" from app bands)', () => {
      expect(gradeValue(88, SPO2)).toMatchObject({
        severity: 'CRITICAL',
        crossed: '≤ 91',
      });
    });
    it('critical limits are inclusive', () => {
      expect(gradeValue(91, SPO2).severity).toBe('CRITICAL');
      expect(gradeValue(220, SYS).severity).toBe('CRITICAL');
    });
    it('outside the normal range is a warning', () => {
      expect(gradeValue(94, SPO2)).toMatchObject({
        severity: 'WARNING',
        crossed: '< 96',
      });
    });
    it('inside the range is normal', () => {
      expect(gradeValue(98, SPO2)).toMatchObject({
        severity: 'NORMAL',
        crossed: null,
      });
    });
  });

  describe('readingFields', () => {
    it('reads blood pressure from the payload', () => {
      expect(
        readingFields({
          typeCode: 'BLOOD_PRESSURE',
          numericValue: null,
          payload: { systolic: 85, diastolic: 50 },
        }),
      ).toEqual({ systolic: 85, diastolic: 50 });
    });
    it('reads blood pressure from value / secondaryValue', () => {
      expect(
        readingFields({
          typeCode: 'BLOOD_PRESSURE',
          numericValue: 130,
          secondaryValue: '85',
        }),
      ).toEqual({
        systolic: 130,
        diastolic: 85,
      });
    });
    it('reads blood pressure from "120/80"', () => {
      expect(
        readingFields({
          typeCode: 'BLOOD_PRESSURE',
          numericValue: null,
          value: '120/80',
        }),
      ).toEqual({
        systolic: 120,
        diastolic: 80,
      });
    });
    it('single readings use the numeric value', () => {
      expect(
        readingFields({ typeCode: 'PULSE', numericValue: null, value: '72' }),
      ).toEqual({ value: 72 });
    });
  });

  it('gradeReading takes the worst field', () => {
    const r = gradeReading({ systolic: 130, diastolic: 125 }, [SYS, DIA]);
    expect(r.severity).toBe('CRITICAL');
    expect(r.grades.find((g) => g.field === 'diastolic')?.crossed).toBe(
      '≥ 120',
    );
  });

  it('fields with no threshold are not graded', () => {
    expect(gradeReading({ value: 5 }, []).severity).toBe('NORMAL');
  });

  describe('NEWS2 (RCP 2017)', () => {
    it('all normal scores 0, band low', () => {
      const s = scoreNews2(parseNews2Payload(NORMAL_NEWS2)!);
      expect(s).toMatchObject({
        total: 0,
        band: 'LOW',
        singleParameter3: false,
      });
      expect(news2Severity(s)).toBe('NORMAL');
    });

    it('a single parameter scoring 3 is urgent even with a low total (OB2)', () => {
      const s = scoreNews2(
        parseNews2Payload({ ...NORMAL_NEWS2, consciousness: 'C' })!,
      );
      expect(s).toMatchObject({
        total: 3,
        band: 'URGENT',
        singleParameter3: true,
      });
      expect(news2Severity(s)).toBe('CRITICAL');
    });

    it('5–6 is urgent, 7+ is emergency', () => {
      const urgent = scoreNews2(
        parseNews2Payload({
          ...NORMAL_NEWS2,
          respirationRate: 22,
          pulse: 115,
          temperature: 38.5,
        })!,
      );
      expect(urgent.total).toBe(5);
      expect(urgent.band).toBe('URGENT');
      const emergency = scoreNews2(
        parseNews2Payload({
          ...NORMAL_NEWS2,
          respirationRate: 26,
          oxygenSaturation: 92,
          airOrOxygen: 'OXYGEN',
        })!,
      );
      expect(emergency.total).toBe(7);
      expect(emergency.band).toBe('EMERGENCY');
    });

    it('Scale 2: 89 % on air scores 0 (it scores 3 on Scale 1)', () => {
      const p = parseNews2Payload({ ...NORMAL_NEWS2, oxygenSaturation: 89 })!;
      expect(scoreNews2(p).scores.oxygenSaturation).toBe(3);
      expect(scoreNews2(p, { scale2: true }).scores.oxygenSaturation).toBe(0);
    });

    it('Scale 2: 97 % on oxygen scores 3', () => {
      const p = parseNews2Payload({
        ...NORMAL_NEWS2,
        oxygenSaturation: 97,
        airOrOxygen: 'OXYGEN',
      })!;
      expect(scoreNews2(p, { scale2: true }).scores.oxygenSaturation).toBe(3);
    });

    it('incomplete payload is not scored', () => {
      expect(
        parseNews2Payload({ ...NORMAL_NEWS2, pulse: undefined }),
      ).toBeNull();
    });

    it('calculateNews2Score delegates to the single scorer', () => {
      expect(calculateNews2Score({ ...NORMAL_NEWS2, consciousness: 'V' })).toBe(
        3,
      );
    });
  });
});
