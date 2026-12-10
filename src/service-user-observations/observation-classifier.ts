/**
 * Server-side grading of observations (RC15, OB1/OB2/OB8). The app's flags are never
 * trusted for escalation: the server grades the reading from the organisation's
 * thresholds (and the client's own), and NEWS2 from the RCP bands.
 */

export type ObservationSeverity = 'NORMAL' | 'WARNING' | 'CRITICAL';

export type ThresholdRow = {
  field: string;
  normalLow: number | null;
  normalHigh: number | null;
  criticalLow: number | null;
  criticalHigh: number | null;
  /** OB-V1: outside this the reading isn't possible (refused before saving). */
  acceptedLow?: number | null;
  acceptedHigh?: number | null;
};

export type FieldGrade = {
  field: string;
  value: number;
  severity: ObservationSeverity;
  /** Which limit was crossed, for the alert text: "≤ 91", "> 38". */
  crossed: string | null;
};

const SEVERITY_ORDER: Record<ObservationSeverity, number> = {
  NORMAL: 0,
  WARNING: 1,
  CRITICAL: 2,
};

export function worstSeverity(
  list: ObservationSeverity[],
): ObservationSeverity {
  return list.reduce<ObservationSeverity>(
    (worst, s) => (SEVERITY_ORDER[s] > SEVERITY_ORDER[worst] ? s : worst),
    'NORMAL',
  );
}

/** Inclusive critical limits; normal range inclusive at both ends. */
export function gradeValue(value: number, t: ThresholdRow): FieldGrade {
  if (t.criticalLow != null && value <= t.criticalLow) {
    return {
      field: t.field,
      value,
      severity: 'CRITICAL',
      crossed: `≤ ${t.criticalLow}`,
    };
  }
  if (t.criticalHigh != null && value >= t.criticalHigh) {
    return {
      field: t.field,
      value,
      severity: 'CRITICAL',
      crossed: `≥ ${t.criticalHigh}`,
    };
  }
  if (t.normalLow != null && value < t.normalLow) {
    return {
      field: t.field,
      value,
      severity: 'WARNING',
      crossed: `< ${t.normalLow}`,
    };
  }
  if (t.normalHigh != null && value > t.normalHigh) {
    return {
      field: t.field,
      value,
      severity: 'WARNING',
      crossed: `> ${t.normalHigh}`,
    };
  }
  return { field: t.field, value, severity: 'NORMAL', crossed: null };
}

function num(v: unknown): number | null {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  if (!v.trim()) return null;
  const n = Number(v.trim());
  return Number.isFinite(n) ? n : null;
}

/**
 * The numbers a reading carries, by threshold field. Blood pressure may arrive as
 * payload { systolic, diastolic }, as value / secondaryValue, or as "120/80".
 */
export function readingFields(input: {
  typeCode: string;
  numericValue: number | null;
  value?: unknown;
  secondaryValue?: unknown;
  payload?: Record<string, unknown>;
}): Record<string, number> {
  const payload = input.payload ?? {};
  if (input.typeCode.toUpperCase() === 'BLOOD_PRESSURE') {
    let systolic =
      num(payload.systolic) ?? input.numericValue ?? num(input.value);
    let diastolic = num(payload.diastolic) ?? num(input.secondaryValue);
    if (
      (systolic == null || diastolic == null) &&
      typeof input.value === 'string' &&
      input.value.includes('/')
    ) {
      const [s, d] = input.value.split('/');
      systolic = systolic ?? num(s);
      diastolic = diastolic ?? num(d);
    }
    const out: Record<string, number> = {};
    if (systolic != null) out.systolic = systolic;
    if (diastolic != null) out.diastolic = diastolic;
    return out;
  }
  const value = input.numericValue ?? num(input.value);
  return value != null ? { value } : {};
}

/** Grades each field that has a threshold; fields without one stay NORMAL. */
export function gradeReading(
  fields: Record<string, number>,
  thresholds: ThresholdRow[],
): { severity: ObservationSeverity; grades: FieldGrade[] } {
  const grades: FieldGrade[] = [];
  for (const [field, value] of Object.entries(fields)) {
    const t = thresholds.find((row) => row.field === field);
    if (t) grades.push(gradeValue(value, t));
  }
  return { severity: worstSeverity(grades.map((g) => g.severity)), grades };
}

// ─── NEWS2 (Royal College of Physicians, 2017) ──────────────────────────────────

export type News2Band = 'LOW' | 'URGENT' | 'EMERGENCY';

export type News2Params = {
  respirationRate: number;
  oxygenSaturation: number;
  onOxygen: boolean;
  systolic: number;
  pulse: number;
  /** ACVPU: A = alert; C (new confusion), V, P, U all score 3. */
  consciousness: string;
  temperature: number;
};

export type News2Score = {
  total: number;
  scores: Record<
    | 'respirationRate'
    | 'oxygenSaturation'
    | 'airOrOxygen'
    | 'systolic'
    | 'pulse'
    | 'consciousness'
    | 'temperature',
    number
  >;
  /** Any single parameter scoring 3 (urgent response even when the total is low). */
  singleParameter3: boolean;
  band: News2Band;
  scale: 1 | 2;
};

export function parseNews2Payload(
  payload: Record<string, unknown>,
): News2Params | null {
  const rr = num(payload.respirationRate);
  const spo2 = num(payload.oxygenSaturation);
  const sys = num(payload.systolic);
  const pulse = num(payload.pulse);
  const temp = num(payload.temperature);
  const air =
    typeof payload.airOrOxygen === 'string'
      ? payload.airOrOxygen.trim().toUpperCase()
      : '';
  const con =
    typeof payload.consciousness === 'string'
      ? payload.consciousness.trim().toUpperCase()
      : '';
  if (
    rr == null ||
    spo2 == null ||
    sys == null ||
    pulse == null ||
    temp == null ||
    !air ||
    !con
  ) {
    return null;
  }
  return {
    respirationRate: rr,
    oxygenSaturation: spo2,
    onOxygen: air === 'OXYGEN',
    systolic: sys,
    pulse,
    consciousness: con,
    temperature: temp,
  };
}

function spo2Scale1(spo2: number): number {
  return spo2 <= 91 ? 3 : spo2 <= 93 ? 2 : spo2 <= 95 ? 1 : 0;
}

/** Scale 2 (prescribed target 88–92 %): only high SpO2 *on oxygen* scores. */
function spo2Scale2(spo2: number, onOxygen: boolean): number {
  if (spo2 <= 83) return 3;
  if (spo2 <= 85) return 2;
  if (spo2 <= 87) return 1;
  if (spo2 <= 92 || !onOxygen) return 0;
  if (spo2 <= 94) return 1;
  if (spo2 <= 96) return 2;
  return 3;
}

export function scoreNews2(
  p: News2Params,
  opts: { scale2?: boolean } = {},
): News2Score {
  const rr = p.respirationRate;
  const scores = {
    respirationRate:
      rr <= 8 ? 3 : rr <= 11 ? 1 : rr <= 20 ? 0 : rr <= 24 ? 2 : 3,
    oxygenSaturation: opts.scale2
      ? spo2Scale2(p.oxygenSaturation, p.onOxygen)
      : spo2Scale1(p.oxygenSaturation),
    airOrOxygen: p.onOxygen ? 2 : 0,
    systolic:
      p.systolic <= 90
        ? 3
        : p.systolic <= 100
          ? 2
          : p.systolic <= 110
            ? 1
            : p.systolic <= 219
              ? 0
              : 3,
    pulse:
      p.pulse <= 40
        ? 3
        : p.pulse <= 50
          ? 1
          : p.pulse <= 90
            ? 0
            : p.pulse <= 110
              ? 1
              : p.pulse <= 130
                ? 2
                : 3,
    consciousness: p.consciousness === 'A' ? 0 : 3,
    temperature:
      p.temperature <= 35.0
        ? 3
        : p.temperature <= 36.0
          ? 1
          : p.temperature <= 38.0
            ? 0
            : p.temperature <= 39.0
              ? 1
              : 2,
  };
  const total = Object.values(scores).reduce((a, b) => a + b, 0);
  const singleParameter3 = Object.values(scores).some((s) => s === 3);
  const band: News2Band =
    total >= 7
      ? 'EMERGENCY'
      : total >= 5 || singleParameter3
        ? 'URGENT'
        : 'LOW';
  return { total, scores, singleParameter3, band, scale: opts.scale2 ? 2 : 1 };
}

/** NEWS2 band as a reading severity: emergency/urgent are critical; any score is worth a look. */
export function news2Severity(score: News2Score): ObservationSeverity {
  if (score.band !== 'LOW') return 'CRITICAL';
  return score.total > 0 ? 'WARNING' : 'NORMAL';
}

/** Guidance shown with the NEWS2 form, generated from the bands (OB3). */
export const NEWS2_GUIDANCE =
  'NEWS2: 0–4 low (keep monitoring, tell the office if worse than usual). ' +
  '5–6, or any single reading scoring 3: urgent, call the office and get a clinical review (GP / 111). ' +
  '7 or more: emergency, call 999.';
