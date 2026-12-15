/**
 * HR-2: what a vacancy must have before it is on the careers page (Care policies › Recruitment ›
 * Required before publishing a vacancy).
 */
export type VacancyPublishFields = {
  description?: string | null;
  salaryRange?: string | null;
  payMin?: unknown;
  payMax?: unknown;
  locationId?: string | null;
  hiringManagerId?: string | null;
};

const MISSING_TEXT: Record<string, string> = {
  DESCRIPTION: 'a description of the job',
  PAY: 'the pay',
  LOCATION: 'the branch',
  HIRING_MANAGER: 'the hiring manager',
};

const filled = (v: unknown) => (typeof v === 'string' ? v.trim().length > 0 : v != null);

function has(v: VacancyPublishFields, requirement: string): boolean {
  switch (requirement) {
    case 'DESCRIPTION':
      return filled(v.description);
    case 'PAY':
      return filled(v.salaryRange) || filled(v.payMin) || filled(v.payMax);
    case 'LOCATION':
      return filled(v.locationId);
    case 'HIRING_MANAGER':
      return filled(v.hiringManagerId);
    default:
      return true;
  }
}

/** The required items the vacancy does not have, in the setting's order. */
export function missingForPublish(v: VacancyPublishFields, required: readonly string[]): string[] {
  return required.filter((r) => !has(v, r));
}

/** "Before publishing, add a description of the job and the pay." */
export function missingForPublishMessage(missing: readonly string[], when: 'publish' | 'keep'): string {
  const items = missing.map((m) => MISSING_TEXT[m] ?? m.toLowerCase());
  const list = items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : items[0];
  return when === 'publish'
    ? `Before publishing, add ${list}.`
    : `This vacancy is on the careers page, so it needs ${list}. Pause it first to remove ${missing.length > 1 ? 'them' : 'it'}.`;
}
