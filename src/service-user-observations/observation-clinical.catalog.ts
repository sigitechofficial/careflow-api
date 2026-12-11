/** Wave-2 clinical observation payloads: NEWS2, wellbeing, ABC, seizure, urinalysis, infection. */
import { parseNews2Payload, scoreNews2 } from './observation-classifier';

const EMPLOYEE_STRUCTURED_PAYLOAD_TYPES = new Set([
  'SLEEP',
  'CONTINENCE',
  'PEG_ENTERAL',
  'SKIN_INTEGRITY',
  'BODY_MAP',
  'BOWEL_MOVEMENT',
  'FALLS',
  'REPOSITIONING',
  'MEALS',
  'NEWS2',
  'WELLBEING',
  'ABC_PATTERNS',
  'SEIZURE_CHART',
  'URINALYSIS',
  'INFECTION',
]);

export function shouldValidateEmployeeObservationPayload(typeCode: string): boolean {
  return EMPLOYEE_STRUCTURED_PAYLOAD_TYPES.has(typeCode.toUpperCase());
}

export type WellbeingScoreInput = { dimensionCode: string; level: number };

const URINE_LABELS: Record<string, string> = {
  CLEAR_PALE: 'Clear / pale',
  CLEAR_YELLOW: 'Clear / yellow',
  CLOUDY: 'Cloudy',
  DARK: 'Dark',
  BLOOD_STAINED: 'Blood stained',
  FOUL_SMELL: 'Foul smell',
  INCONTINENCE: 'Incontinent sample',
  UNKNOWN: 'Unknown',
  OTHER: 'Other',
};

const INFECTION_LABELS: Record<string, string> = {
  COVID_19: 'COVID-19',
  C_DIFF: 'C.diff',
  E_COLI: 'E.coli',
  MRSA: 'MRSA',
  NOROVIRUS: 'Norovirus',
  UTI: 'UTI',
};

export function extractWellbeingScoresFromPayload(payload: unknown): WellbeingScoreInput[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];
  const raw = (payload as Record<string, unknown>).wellbeingScores;
  if (!Array.isArray(raw)) return [];
  const out: WellbeingScoreInput[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const dimensionCode = String(rec.dimensionCode ?? '')
      .trim()
      .toUpperCase();
    const level = typeof rec.level === 'number' ? rec.level : Number(rec.level);
    if (!dimensionCode || !Number.isInteger(level) || level < 1 || level > 5) continue;
    out.push({ dimensionCode, level });
  }
  return out;
}

/** NEWS2 total (RCP 2017), Scale 1. One scorer for the whole API: see observation-classifier.ts. */
export function calculateNews2Score(
  payload: Record<string, unknown>,
  opts: { scale2?: boolean } = {},
): number | null {
  const params = parseNews2Payload(payload);
  return params ? scoreNews2(params, opts).total : null;
}

export function formatClinicalObservationValue(
  typeCode: string | undefined,
  payload: Record<string, unknown>,
  numericValue?: number | null,
): string | null {
  const code = (typeCode ?? '').toUpperCase();
  switch (code) {
    case 'NEWS2': {
      const score = numericValue ?? calculateNews2Score(payload);
      return score != null ? `Score ${score}` : null;
    }
    case 'WELLBEING': {
      const scores = extractWellbeingScoresFromPayload(payload);
      if (!scores.length) return null;
      return scores.map((s) => `${s.dimensionCode} ${s.level}`).join(' · ');
    }
    case 'ABC_PATTERNS': {
      const parts: string[] = [];
      const a = asTrim(payload.antecedent);
      const b = asTrim(payload.behaviour) || asTrim(payload.behavior);
      const c = asTrim(payload.consequences) || asTrim(payload.consequence);
      if (a) parts.push(`A: ${truncate(a, 40)}`);
      if (b) parts.push(`B: ${truncate(b, 40)}`);
      if (c) parts.push(`C: ${truncate(c, 40)}`);
      const abcAction = asTrim(payload.actionTaken);
      if (abcAction) parts.push(`Action: ${truncate(abcAction, 40)}`);
      const risk = asTrim(payload.riskLevel);
      if (risk) parts.push(`Risk: ${risk.replace(/_/g, ' ')}`);
      return parts.length ? parts.join(' · ') : null;
    }
    case 'SEIZURE_CHART': {
      const parts: string[] = [];
      const description = asTrim(payload.description);
      const length = asTrim(payload.lengthOfSeizure);
      if (description) parts.push(truncate(description, 40));
      if (length) parts.push(`${length} min`);
      const type = asTrim(payload.type);
      if (type) parts.push(type.replace(/_/g, ' '));
      const recovery = asTrim(payload.recovery);
      if (recovery) parts.push(recovery.replace(/_/g, ' '));
      const rescue = asTrim(payload.rescueMed);
      if (rescue) parts.push(`Rescue: ${rescue}`);
      const seizureInjury = asTrim(payload.injury);
      if (seizureInjury) parts.push(`Injury: ${seizureInjury}`);
      return parts.length ? parts.join(' · ') : null;
    }
    case 'URINALYSIS': {
      const parts: string[] = [];
      const obs = asTrim(payload.observationOfUrine);
      if (obs) {
        parts.push(
          obs === 'OTHER'
            ? asTrim(payload.observationOfUrineOther) || 'Other'
            : URINE_LABELS[obs] ?? obs.replace(/_/g, ' '),
        );
      }
      const dip = asTrim(payload.dipstick);
      if (dip && dip !== 'NOT_TAKEN') parts.push(`Dipstick: ${dip.replace(/_/g, ' ')}`);
      const urineAction = asTrim(payload.actionTaken);
      if (urineAction) parts.push(`Action: ${urineAction}`);
      return parts.length ? parts.join(' · ') : null;
    }
    case 'INFECTION': {
      const parts: string[] = [];
      const type = asTrim(payload.infectionType);
      if (type) parts.push(INFECTION_LABELS[type] ?? type.replace(/_/g, ' '));
      if (payload.infectionCleared === true) parts.push('Cleared');
      if (payload.hospitalisation === true) parts.push('Hospitalised');
      if (payload.isolationRequired === true) parts.push('Isolation');
      return parts.length ? parts.join(' · ') : null;
    }
    default:
      return null;
  }
}

function toNum(value: unknown): number | null {
  if (typeof value === 'number' && !Number.isNaN(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const n = Number(value);
    return Number.isNaN(n) ? null : n;
  }
  return null;
}

function asTrim(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max)}…`;
}
