import { Prisma } from '@prisma/client';
import { htmlToPlain } from '../referral-mailbox/referral-reply-mime.util';

/** The service user's About Me profile: one JSON `ServiceUserReference` row (see the admin's service-user-about-me.ts). */
export const ABOUT_ME_REF_TYPE = 'SU_ABOUT_ME_V1';

const ROUTINE_DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;
const ROUTINE_SLOTS = ['getUp', 'breakfast', 'lunch', 'afternoon', 'teaTime', 'bedtime'] as const;

/** About Me profile text fields an IA answer can fill (`prefillKey` = `aboutMe_<field>`). */
const ABOUT_ME_FIELDS = new Set([
  'whatIsMostImportantToMe',
  'peopleImportantToMe',
  'externalAboutMeUrl',
  'howICommunicate',
  'myWellness',
  'whatMakesAGoodDay',
  'whatMakesMeHappy',
  'whatMakesMeUnhappy',
  'whatMakesABadDay',
  'howAndWhenToSupportMe',
  'alsoWorthKnowing',
  'supportedToWriteThisBy',
  'hobbiesAndInterests',
  'religiousSpiritualPreferences',
  'whereIAmFrom',
  'whatILikeToTalkAbout',
  'familyAndFriends',
  'myChildhood',
  'myEducation',
  'myOccupation',
  'myAdulthood',
  'lifeHistoryFavourites',
  'personalHygiene',
  'domesticSupport',
  'shoppingArrangements',
  'nightSupport',
  'supportOther',
  'foodDrinksLike',
  'foodDrinksDontLike',
  'favouriteItems',
  'tvProgrammes',
  'favouriteActivities',
  'favouriteRooms',
  'favouriteOther',
  'identificationCharacteristics',
]);

/**
 * IA questions that ask two profile fields at once (prefilled with both joined). The answer goes to the
 * first field and the second is cleared, so the next prefill does not repeat the text.
 */
const MERGED_KEYS: Record<string, [string, string]> = {
  peopleAndFamily: ['peopleImportantToMe', 'familyAndFriends'],
  happyGoodDay: ['whatMakesMeHappy', 'whatMakesAGoodDay'],
  unhappyBadDay: ['whatMakesMeUnhappy', 'whatMakesABadDay'],
};

export type AboutMeJson = Record<string, unknown> & {
  version: 1;
  routine: Record<string, Record<string, string>>;
};

export function aboutMePrefillKey(metadata: Prisma.JsonValue | null | undefined): string | null {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  const key = (metadata as Record<string, unknown>).prefillKey;
  return typeof key === 'string' && key.startsWith('aboutMe_') ? key : null;
}

/** §1.4 question that holds the About Me "personal hygiene" field (it has no prefill key in the template). */
export const ABOUT_ME_HYGIENE_QUESTION_TEXT = 'Bathing / shower and dressing preferences';

/** The About Me field an IA question is linked to: its `prefillKey`, or the §1.4 hygiene question. */
export function aboutMeKeyForQuestion(q: { metadata: Prisma.JsonValue | null; questionText?: string | null }): string | null {
  const key = aboutMePrefillKey(q.metadata);
  if (key) return key;
  return q.questionText?.trim() === ABOUT_ME_HYGIENE_QUESTION_TEXT ? 'aboutMe_personalHygiene' : null;
}

/** Labels of the §12 Practical tasks lines kept in the About Me "domestic support" text (the admin splits on them). */
export const DOMESTIC_LAUNDRY_LABEL = 'Laundry:';
export const DOMESTIC_CLEANING_LABEL = 'Cleaning and housework:';

/**
 * About Me "domestic support" from the Practical tasks laundry and cleaning answers. Cleaning alone is
 * kept as written (unlabelled profile text is read back as cleaning); with laundry both are labelled.
 */
export function composeDomesticSupport(laundry: string, cleaning: string): string {
  if (!laundry) return cleaning;
  return [
    laundry ? `${DOMESTIC_LAUNDRY_LABEL} ${laundry}` : '',
    cleaning ? `${DOMESTIC_CLEANING_LABEL} ${cleaning}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function practicalCareText(meta: unknown, key: 'laundry' | 'cleaning' | 'shopping'): string {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return '';
  const v = (meta as Record<string, unknown>)[key];
  // The Practical tasks boxes are rich text editors; the profile is plain text.
  return typeof v === 'string' ? aboutMeAnswerText(v) : '';
}

/**
 * About Me changes from the §12 Practical tasks notes (submission metadata `practicalCare`): shopping →
 * "shopping arrangements", laundry + cleaning → "domestic support". Only what changed is returned.
 */
export function practicalCareAboutMeChanges(prev: unknown, next: unknown): Array<{ prefillKey: string; text: string }> {
  const changes: Array<{ prefillKey: string; text: string }> = [];
  const shopping = practicalCareText(next, 'shopping');
  if (shopping !== practicalCareText(prev, 'shopping')) {
    changes.push({ prefillKey: 'aboutMe_shoppingArrangements', text: shopping });
  }
  const laundry = practicalCareText(next, 'laundry');
  const cleaning = practicalCareText(next, 'cleaning');
  if (laundry !== practicalCareText(prev, 'laundry') || cleaning !== practicalCareText(prev, 'cleaning')) {
    changes.push({ prefillKey: 'aboutMe_domesticSupport', text: composeDomesticSupport(laundry, cleaning) });
  }
  return changes;
}

/** IA text answers can be rich text; the About Me profile is plain text. */
export function aboutMeAnswerText(textValue: string | null | undefined): string {
  const v = textValue?.trim() ?? '';
  return /<[a-z!/]/i.test(v) ? htmlToPlain(v) : v;
}

/** The stored About Me JSON, or an empty one (missing fields are filled in by the admin when read). */
export function parseAboutMeJson(referenceValue: string | null | undefined): AboutMeJson {
  let parsed: unknown = null;
  try {
    parsed = referenceValue ? JSON.parse(referenceValue) : null;
  } catch {
    parsed = null;
  }
  const base = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? { ...(parsed as Record<string, unknown>) } : {};
  const routineIn = base.routine && typeof base.routine === 'object' ? (base.routine as Record<string, unknown>) : {};
  const routine: Record<string, Record<string, string>> = {};
  for (const day of ROUTINE_DAYS) {
    const row = routineIn[day] && typeof routineIn[day] === 'object' ? (routineIn[day] as Record<string, unknown>) : {};
    routine[day] = {};
    for (const slot of ROUTINE_SLOTS) routine[day][slot] = typeof row[slot] === 'string' ? (row[slot] as string) : '';
  }
  return { ...base, version: 1, routine };
}

/**
 * Writes IA answers into the About Me JSON by their `prefillKey`. Returns whether anything changed.
 * Unknown keys are ignored.
 */
export function applyAboutMeAnswers(about: AboutMeJson, answers: Array<{ prefillKey: string; text: string }>): boolean {
  let changed = false;
  const set = (field: string, value: string) => {
    if ((typeof about[field] === 'string' ? about[field] : '') === value) return;
    about[field] = value;
    changed = true;
  };
  for (const { prefillKey, text } of answers) {
    const key = prefillKey.slice('aboutMe_'.length);
    const routine = /^routine_([a-z]+)_([A-Za-z]+)$/.exec(key);
    if (routine) {
      const [, day, slot] = routine;
      if (!(ROUTINE_DAYS as readonly string[]).includes(day!) || !(ROUTINE_SLOTS as readonly string[]).includes(slot!)) continue;
      if (about.routine[day!]![slot!] !== text) {
        about.routine[day!]![slot!] = text;
        changed = true;
      }
    } else if (MERGED_KEYS[key]) {
      const [into, from] = MERGED_KEYS[key];
      set(into, text);
      set(from, '');
    } else if (ABOUT_ME_FIELDS.has(key)) {
      set(key, text);
    }
  }
  return changed;
}

export function isAboutMeJsonEmpty(about: AboutMeJson): boolean {
  for (const field of ABOUT_ME_FIELDS) {
    const v = about[field];
    if (typeof v === 'string' && v.trim()) return false;
  }
  return !Object.values(about.routine).some(row => Object.values(row).some(v => v.trim()));
}
