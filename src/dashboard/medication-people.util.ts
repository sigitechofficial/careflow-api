import type { Prisma } from '@prisma/client';

/** One support level per service user on medication (NICE NG67 / IA §9.2 levels). */
export type SupportBucket =
  | 'selfAdministers'
  | 'prompt'
  | 'assist'
  | 'carerAdministers'
  | 'othersProvide';

/** IA §9.2 "Recommended medication support level" option → dashboard bucket. */
const IA_SUPPORT_LEVEL: Record<string, SupportBucket> = {
  level_0: 'selfAdministers',
  level_1a: 'prompt',
  level_1b: 'assist',
  level_2a: 'assist',
  level_2b: 'carerAdministers',
  provided_by_others: 'othersProvide',
};

export type SupportProfileTicks = {
  serviceUserId: string;
  selfAdministersMedication: boolean;
  requiresPrompting: boolean;
  requiresSupervision: boolean;
  requiresCarerAdministration: boolean;
  familyMemberOrCarerSupportsMedication: boolean;
};

export type IaSupportAnswer = {
  textValue: string | null;
  selectedOptions: Prisma.JsonValue;
  submission: { serviceUserId: string };
};

export type SupportLevel = {
  bucket: SupportBucket;
  source: 'assessment' | 'profile';
};

/** First value of an IA answer (text or the first selected option). */
function iaAnswerValue(
  a: Pick<IaSupportAnswer, 'textValue' | 'selectedOptions'>,
): string | null {
  if (a.textValue?.trim()) return a.textValue.trim();
  const opts = a.selectedOptions;
  const list = Array.isArray(opts)
    ? opts
    : opts !== null && opts !== undefined
      ? [opts]
      : [];
  for (const o of list) {
    if (typeof o === 'string' && o.trim()) return o.trim();
    if (
      o &&
      typeof o === 'object' &&
      !Array.isArray(o) &&
      typeof (o as { value?: unknown }).value === 'string'
    ) {
      return String((o as { value: string }).value);
    }
  }
  return null;
}

function profileBucket(p: SupportProfileTicks): SupportBucket | null {
  if (p.requiresCarerAdministration) return 'carerAdministers';
  if (p.requiresSupervision) return 'assist';
  if (p.requiresPrompting) return 'prompt';
  if (p.familyMemberOrCarerSupportsMedication) return 'othersProvide';
  if (p.selfAdministersMedication) return 'selfAdministers';
  return null;
}

/**
 * Support level per service user on medication: the latest IA §9.2 answer (what carers and the
 * medication care plan use), else the Meds-tab ticks for people with no assessment level yet.
 * Someone with neither is missing from the map: never guess a level. Answers and profiles come
 * newest first.
 */
export function resolveSupportLevels(
  onMedIds: ReadonlySet<string>,
  answers: IaSupportAnswer[],
  profiles: SupportProfileTicks[],
): Map<string, SupportLevel> {
  const out = new Map<string, SupportLevel>();
  for (const a of answers) {
    const id = a.submission.serviceUserId;
    if (!onMedIds.has(id) || out.has(id)) continue;
    const raw = iaAnswerValue(a);
    const bucket = raw ? IA_SUPPORT_LEVEL[raw] : undefined;
    if (bucket) out.set(id, { bucket, source: 'assessment' });
  }
  for (const p of profiles) {
    if (!onMedIds.has(p.serviceUserId) || out.has(p.serviceUserId)) continue;
    const bucket = profileBucket(p);
    if (bucket) out.set(p.serviceUserId, { bucket, source: 'profile' });
  }
  return out;
}

export type ReviewState =
  | 'NEVER_REVIEWED'
  | 'OVERDUE'
  | 'DUE_SOON'
  | 'NO_NEXT_DATE'
  | 'UP_TO_DATE';

/** Latest review per person (rows newest first) → where they stand. */
export function reviewState(
  latest: { nextReviewDate: Date | null } | undefined,
  todayStart: Date,
  dueSoonEnd: Date,
): ReviewState {
  if (!latest) return 'NEVER_REVIEWED';
  if (!latest.nextReviewDate) return 'NO_NEXT_DATE';
  if (latest.nextReviewDate < todayStart) return 'OVERDUE';
  return latest.nextReviewDate <= dueSoonEnd ? 'DUE_SOON' : 'UP_TO_DATE';
}

export function latestByServiceUser<T extends { serviceUserId: string }>(
  rowsNewestFirst: T[],
): Map<string, T> {
  const out = new Map<string, T>();
  for (const r of rowsNewestFirst)
    if (!out.has(r.serviceUserId)) out.set(r.serviceUserId, r);
  return out;
}

/** Where to find the IA §9.2 "medication support level" question. */
export const IA_SUPPORT_LEVEL_QUESTION: Prisma.InitialAssessmentQuestionWhereInput =
  {
    OR: [
      { metadata: { path: ['fieldKey'], equals: 'medicationSupportLevel' } },
      {
        questionText: {
          contains: 'medication support level',
          mode: 'insensitive',
        },
      },
    ],
  };
