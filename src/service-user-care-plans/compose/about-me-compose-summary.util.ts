export type AboutMeComposeSummary = {
  whatMattersMost: string | null;
  peopleImportant: string | null;
  howToSupport: string | null;
  communication: string | null;
  personalCare: string | null;
  domesticSupport: string | null;
  foodPreferences: string | null;
  routineSummary: string | null;
  triggersCalm: string | null;
  lifeHistoryInterests: string | null;
  meaningfulActivities: string | null;
  goodDay: string | null;
  nightSupport: string | null;
  /** About Me profile only — the IA no longer asks it (ADL / Practical Task cover the task). */
  shopping?: string | null;
};

const ABOUT_ME_REF_TYPE = 'SU_ABOUT_ME_V1';

function readString(obj: Record<string, unknown>, key: string): string | null {
  const v = obj[key];
  if (typeof v !== 'string') return null;
  const trimmed = v.trim();
  return trimmed || null;
}

function joinNonEmpty(parts: Array<string | null>): string | null {
  const lines = parts.filter(Boolean) as string[];
  return lines.length > 0 ? lines.join('\n') : null;
}

const ROUTINE_DAY_ORDER = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const ROUTINE_SLOT_ORDER = ['getUp', 'breakfast', 'lunch', 'afternoon', 'teaTime', 'bedtime'];
const ROUTINE_SLOT_LABELS: Record<string, string> = {
  getUp: 'Get up',
  breakfast: 'Breakfast',
  lunch: 'Lunch',
  afternoon: 'Afternoon',
  teaTime: 'Tea time',
  bedtime: 'Bedtime',
};

function capitalise(text: string): string {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

/** `teaTime` → "Tea time" for any slot key not in the known list. */
function routineSlotLabel(slot: string): string {
  return ROUTINE_SLOT_LABELS[slot] ?? capitalise(slot.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase());
}

function routineDaysLabel(days: string[]): string {
  const key = days.join(',');
  if (key === 'monday,tuesday,wednesday,thursday,friday') return 'Weekdays';
  if (key === 'saturday,sunday') return 'Weekends';
  return days.map(capitalise).join(', ');
}

function orderedKeys(keys: string[], order: string[]): string[] {
  const rank = (k: string) => {
    const i = order.indexOf(k);
    return i === -1 ? order.length : i;
  };
  return [...keys].sort((a, b) => rank(a) - rank(b));
}

/**
 * About Me weekly routine → one readable line per time of day. A slot that is the same
 * every day is written once; otherwise each different answer is prefixed with its days.
 * Every filled slot is kept (no line cap).
 */
function summarizeRoutine(routine: unknown): string | null {
  if (!routine || typeof routine !== 'object' || Array.isArray(routine)) return null;
  const byDay = routine as Record<string, unknown>;
  const days = orderedKeys(Object.keys(byDay), ROUTINE_DAY_ORDER);

  const slotKeys = new Set<string>();
  for (const day of days) {
    const slots = byDay[day];
    if (slots && typeof slots === 'object' && !Array.isArray(slots)) {
      for (const slot of Object.keys(slots)) slotKeys.add(slot);
    }
  }

  const lines: string[] = [];
  for (const slot of orderedKeys([...slotKeys], ROUTINE_SLOT_ORDER)) {
    const daysByText = new Map<string, string[]>();
    for (const day of days) {
      const slots = byDay[day];
      if (!slots || typeof slots !== 'object' || Array.isArray(slots)) continue;
      const raw = (slots as Record<string, unknown>)[slot];
      const text = typeof raw === 'string' ? raw.trim() : '';
      if (!text) continue;
      daysByText.set(text, [...(daysByText.get(text) ?? []), day.toLowerCase()]);
    }
    if (daysByText.size === 0) continue;

    const label = routineSlotLabel(slot);
    const filledDays = [...daysByText.values()].flat();
    const everyDay = daysByText.size === 1 && ROUTINE_DAY_ORDER.every((d) => filledDays.includes(d));
    if (everyDay) {
      lines.push(`${label}: ${[...daysByText.keys()][0]}`);
      continue;
    }
    for (const [text, textDays] of daysByText) {
      lines.push(`${label} (${routineDaysLabel(textDays)}): ${text}`);
    }
  }
  return lines.length > 0 ? lines.join('\n') : null;
}

export function parseAboutMeReferenceJson(raw: string | null | undefined): AboutMeComposeSummary | null {
  if (!raw?.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return null;

    const likes = readString(parsed, 'foodDrinksLike');
    const dislikes = readString(parsed, 'foodDrinksDontLike');
    const foodParts = [likes, dislikes ? `Dislikes: ${dislikes}` : null].filter(Boolean);

    const unhappy = readString(parsed, 'whatMakesMeUnhappy');
    const badDay = readString(parsed, 'whatMakesABadDay');
    const calmParts = [
      readString(parsed, 'whatMakesMeHappy'),
      unhappy ? `Avoid: ${unhappy}` : null,
      badDay ? `Bad day triggers: ${badDay}` : null,
    ].filter(Boolean);

    return {
      whatMattersMost: readString(parsed, 'whatIsMostImportantToMe'),
      peopleImportant: readString(parsed, 'peopleImportantToMe') ?? readString(parsed, 'familyAndFriends'),
      howToSupport: readString(parsed, 'howAndWhenToSupportMe'),
      communication: readString(parsed, 'howICommunicate'),
      personalCare: readString(parsed, 'personalHygiene'),
      domesticSupport: readString(parsed, 'domesticSupport'),
      foodPreferences: foodParts.length > 0 ? foodParts.join('\n') : null,
      routineSummary: summarizeRoutine(parsed.routine),
      triggersCalm: calmParts.length > 0 ? calmParts.join('\n') : null,
      lifeHistoryInterests: joinNonEmpty([
        readString(parsed, 'myOccupation'),
        readString(parsed, 'whereIAmFrom'),
        readString(parsed, 'hobbiesAndInterests'),
        readString(parsed, 'whatILikeToTalkAbout'),
      ]),
      meaningfulActivities: joinNonEmpty([
        readString(parsed, 'favouriteActivities'),
        readString(parsed, 'tvProgrammes'),
        readString(parsed, 'favouriteRooms'),
      ]),
      goodDay: readString(parsed, 'whatMakesAGoodDay'),
      nightSupport: readString(parsed, 'nightSupport'),
      shopping: readString(parsed, 'shoppingArrangements'),
    };
  } catch {
    return null;
  }
}

export function loadAboutMeFromReferences(
  references: Array<{ referenceType: string; referenceValue: string | null }>,
): AboutMeComposeSummary | null {
  const row = references.find((r) => r.referenceType === ABOUT_ME_REF_TYPE && r.referenceValue?.trim());
  return parseAboutMeReferenceJson(row?.referenceValue ?? null);
}
