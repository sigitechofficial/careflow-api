import { Prisma } from '@prisma/client';

/** A referee the candidate gave when applying. */
export type CandidateReferee = {
  name: string;
  /** How they know the candidate, e.g. "Line manager". */
  relationship: string;
  organisation: string | null;
  email: string;
  phone: string | null;
};

/** Applications ask for two referees (Reference 1 and Reference 2 checks). */
export const REFEREES_REQUIRED = 2;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function text(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
}

/**
 * Reads the referees sent with an application (a JSON array). Returns the tidied list,
 * or the problems to show the applicant.
 */
export function parseRefereesInput(raw: string | undefined): { referees: CandidateReferee[]; problems: string[] } {
  let parsed: unknown;
  try {
    parsed = raw ? JSON.parse(raw) : [];
  } catch {
    return { referees: [], problems: ['Your referees could not be read. Please try again.'] };
  }
  const list = Array.isArray(parsed) ? parsed.slice(0, REFEREES_REQUIRED) : [];
  const problems: string[] = [];
  const referees: CandidateReferee[] = [];
  for (let i = 0; i < REFEREES_REQUIRED; i++) {
    const r = (list[i] ?? {}) as Record<string, unknown>;
    const label = `Referee ${i + 1}`;
    const referee: CandidateReferee = {
      name: text(r.name, 200) ?? '',
      relationship: text(r.relationship, 200) ?? '',
      organisation: text(r.organisation, 200),
      email: (text(r.email, 200) ?? '').toLowerCase(),
      phone: text(r.phone, 40),
    };
    if (!referee.name) problems.push(`${label}: enter their name.`);
    if (!referee.relationship) problems.push(`${label}: tell us how they know you.`);
    if (!EMAIL.test(referee.email)) problems.push(`${label}: enter a valid email address.`);
    referees.push(referee);
  }
  if (problems.length === 0 && referees[0].email === referees[1].email) {
    problems.push('Please give two different referees.');
  }
  return { referees, problems };
}

/** The saved referees (empty for candidates who applied before referees were asked for). */
export function parseReferees(value: Prisma.JsonValue | null | undefined): CandidateReferee[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((r): r is Prisma.JsonObject => !!r && typeof r === 'object' && !Array.isArray(r))
    .map((r) => ({
      name: text(r.name, 200) ?? '',
      relationship: text(r.relationship, 200) ?? '',
      organisation: text(r.organisation, 200),
      email: text(r.email, 200) ?? '',
      phone: text(r.phone, 40),
    }))
    .filter((r) => r.name);
}

/** One line for the reference check's "Referee name, organisation and contact" field. */
export function refereeSummary(r: CandidateReferee): string {
  const who = [r.relationship, r.organisation].filter(Boolean).join(', ');
  return [`${r.name}${who ? ` (${who})` : ''}`, r.email, r.phone].filter(Boolean).join(' · ');
}
