/**
 * BM-R3 (run 19): how serious a pressure-area entry is, from everything the carer said, not only the
 * separate "Blanching" answer. The sub-type already says it ("Non-blanching redness", "Suspected
 * pressure damage", "Pressure ulcer", a category or grade), and an answer that contradicts it must not
 * lower the escalation.
 */
export type PressureDamageLevel =
  | 'NONE'
  | 'REDNESS'
  | 'NON_BLANCHING'
  | 'DAMAGE';

const RANK: Record<PressureDamageLevel, number> = {
  NONE: 0,
  REDNESS: 1,
  NON_BLANCHING: 2,
  DAMAGE: 3,
};

/** Settings value → the lowest level that counts as new pressure damage. */
export const PRESSURE_DAMAGE_THRESHOLD: Record<string, PressureDamageLevel> = {
  ANY_REDNESS: 'REDNESS',
  NON_BLANCHING: 'NON_BLANCHING',
  DAMAGE_ONLY: 'DAMAGE',
};

function norm(v: unknown): string {
  return typeof v === 'string'
    ? v.trim().toLowerCase().replace(/[_-]+/g, ' ')
    : '';
}

function levelFromSubType(subType: string): PressureDamageLevel {
  if (!subType) return 'NONE';
  if (
    /\bulcer\b|\bcategory\b|\bgrade\b|\bstage\b|suspected (pressure|deep tissue)|pressure damage|\bsdti\b|unstageable/.test(
      subType,
    )
  ) {
    return 'DAMAGE';
  }
  if (/non ?blanching/.test(subType)) return 'NON_BLANCHING';
  if (/redness|\bred\b|heel|sacral|concern/.test(subType)) return 'REDNESS';
  return 'NONE';
}

function blanchingAnswer(
  blanching: string,
  nonBlanching: string,
): 'BLANCHING' | 'NON_BLANCHING' | null {
  if (nonBlanching === 'yes' || /non ?blanching/.test(blanching))
    return 'NON_BLANCHING';
  if (nonBlanching === 'no' || blanching === 'blanching' || blanching === 'yes')
    return 'BLANCHING';
  return null;
}

export type PressureDamageAssessment = {
  level: PressureDamageLevel;
  /** Answers that disagree with the sub-type; kept on the record and shown to the office. */
  contradictions: string[];
};

export function assessPressureDamage(input: {
  subType?: string | null;
  blanching?: string | null;
  nonBlanching?: string | null;
  skinIntact?: string | null;
}): PressureDamageAssessment {
  const fromSub = levelFromSubType(norm(input.subType));
  const answer = blanchingAnswer(
    norm(input.blanching),
    norm(input.nonBlanching),
  );
  const skinBroken = norm(input.skinIntact) === 'no';
  let level = fromSub;
  if (answer === 'NON_BLANCHING' && RANK[level] < RANK.NON_BLANCHING)
    level = 'NON_BLANCHING';
  if (skinBroken && RANK[level] >= RANK.REDNESS) level = 'DAMAGE';
  if (level === 'NONE' && answer) level = 'REDNESS';

  const contradictions: string[] = [];
  if (answer === 'BLANCHING' && RANK[fromSub] >= RANK.NON_BLANCHING) {
    contradictions.push(
      `"Blanching" was answered for "${input.subType?.trim()}"`,
    );
  }
  return { level, contradictions };
}

export function isNewPressureDamage(
  level: PressureDamageLevel,
  thresholdSetting: string,
): boolean {
  const threshold =
    PRESSURE_DAMAGE_THRESHOLD[thresholdSetting] ?? 'NON_BLANCHING';
  return RANK[level] >= RANK[threshold];
}

export const PRESSURE_DAMAGE_LABEL: Record<PressureDamageLevel, string> = {
  NONE: 'No pressure damage',
  REDNESS: 'Redness',
  NON_BLANCHING: 'Non-blanching redness',
  DAMAGE: 'Pressure damage',
};
