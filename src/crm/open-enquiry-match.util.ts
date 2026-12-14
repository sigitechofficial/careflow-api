import { EnquiryStage, Prisma } from '@prisma/client';
import { normaliseNhsNumber } from '../service-users/service-user-duplicates.util';

/**
 * A4b: is this person's referral already in our system? An OPEN enquiry (not won, lost or deleted)
 * for the same person: same name and date of birth, same name and postcode, or the same NHS number
 * (a strong match on its own, whatever the name). Staff decide what to do with a match; nothing is
 * added or merged automatically.
 */
export type OpenEnquiryMatchReason =
  | 'NHS_NUMBER'
  | 'DATE_OF_BIRTH'
  | 'POSTCODE';

export const OPEN_ENQUIRY_MATCH_LABEL: Record<OpenEnquiryMatchReason, string> =
  {
    NHS_NUMBER: 'Same NHS number',
    DATE_OF_BIRTH: 'Same name and date of birth',
    POSTCODE: 'Same name and postcode',
  };

export type OpenEnquiryPerson = {
  firstName?: string | null;
  lastName?: string | null;
  dateOfBirth?: Date | string | null;
  postcode?: string | null;
  nhsNumber?: string | null;
};

export type OpenEnquiryMatch = {
  id: string;
  referenceNumber: string;
  kind: string;
  stage: EnquiryStage;
  name: string;
  /** When it was opened (received, else recorded). */
  openedAt: string;
  referredBy: string | null;
  reasons: OpenEnquiryMatchReason[];
  match: string;
  strong: boolean;
};

const CLOSED: EnquiryStage[] = [EnquiryStage.WON, EnquiryStage.LOST];

export const normalisePostcode = (v: string | null | undefined) =>
  (v ?? '').replace(/\s+/g, '').toUpperCase();

function dayOf(v: Date | string | null | undefined): string | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

/** Why an enquiry row matches the person (empty when it does not). */
export function openEnquiryMatchReasons(
  person: OpenEnquiryPerson,
  row: {
    firstName: string;
    lastName: string;
    dateOfBirth: Date | null;
    postcode: string | null;
    nhsNumber: string | null;
  },
): OpenEnquiryMatchReason[] {
  const reasons: OpenEnquiryMatchReason[] = [];
  const nhs = normaliseNhsNumber(person.nhsNumber);
  if (nhs && normaliseNhsNumber(row.nhsNumber) === nhs)
    reasons.push('NHS_NUMBER');
  const first = person.firstName?.trim().toLowerCase();
  const last = person.lastName?.trim().toLowerCase();
  const sameName = Boolean(
    first &&
    last &&
    row.firstName.trim().toLowerCase() === first &&
    row.lastName.trim().toLowerCase() === last,
  );
  if (sameName) {
    const dob = dayOf(person.dateOfBirth);
    if (dob && dayOf(row.dateOfBirth) === dob) reasons.push('DATE_OF_BIRTH');
    const pc = normalisePostcode(person.postcode);
    if (pc && normalisePostcode(row.postcode) === pc) reasons.push('POSTCODE');
  }
  return reasons;
}

/**
 * Open enquiries for this person, strongest first. `scope` narrows to what the caller may see
 * (the actor's branches); automation passes none.
 */
export async function findOpenEnquiryMatches(
  db: Pick<Prisma.TransactionClient, 'enquiry'>,
  person: OpenEnquiryPerson,
  opts: { scope?: Prisma.EnquiryWhereInput; excludeIds?: string[] } = {},
): Promise<OpenEnquiryMatch[]> {
  const first = person.firstName?.trim();
  const last = person.lastName?.trim();
  const nhs = normaliseNhsNumber(person.nhsNumber);
  const or: Prisma.EnquiryWhereInput[] = [];
  if (first && last) {
    or.push({
      firstName: { equals: first, mode: Prisma.QueryMode.insensitive },
      lastName: { equals: last, mode: Prisma.QueryMode.insensitive },
    });
  }
  if (nhs) or.push({ nhsNumber: nhs });
  if (!or.length) return [];
  const where: Prisma.EnquiryWhereInput = {
    AND: [
      opts.scope ?? {},
      { deletedAt: null, stage: { notIn: CLOSED } },
      ...(opts.excludeIds?.length ? [{ id: { notIn: opts.excludeIds } }] : []),
      { OR: or },
    ],
  };
  const rows = await db.enquiry.findMany({
    where,
    select: {
      id: true,
      referenceNumber: true,
      kind: true,
      stage: true,
      firstName: true,
      lastName: true,
      dateOfBirth: true,
      postcode: true,
      nhsNumber: true,
      receivedAt: true,
      createdAt: true,
      referringOrganisation: true,
      contactName: true,
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: 20,
  });
  return rows
    .map((r) => ({ r, reasons: openEnquiryMatchReasons(person, r) }))
    .filter((x) => x.reasons.length > 0)
    .sort(
      (a, b) =>
        Number(b.reasons.includes('NHS_NUMBER')) -
        Number(a.reasons.includes('NHS_NUMBER')),
    )
    .map(({ r, reasons }) => ({
      id: r.id,
      referenceNumber: r.referenceNumber,
      kind: r.kind,
      stage: r.stage,
      name: `${r.firstName} ${r.lastName}`,
      openedAt: (r.receivedAt ?? r.createdAt).toISOString(),
      referredBy: r.referringOrganisation ?? r.contactName ?? null,
      reasons,
      match: OPEN_ENQUIRY_MATCH_LABEL[reasons[0]],
      strong: reasons.includes('NHS_NUMBER'),
    }));
}

/** "This person's referral is already in our system: ENQ-…, opened 14 Dec 2026, stage Assessment." */
export function openEnquiryNotice(
  m: Pick<OpenEnquiryMatch, 'referenceNumber' | 'openedAt' | 'stage'>,
  formatDay: (iso: string) => string,
): string {
  const stage = STAGE_WORDS[m.stage] ?? m.stage;
  return `This person's referral is already in our system: ${m.referenceNumber}, opened ${formatDay(m.openedAt)}, stage ${stage}.`;
}

const STAGE_WORDS: Partial<Record<EnquiryStage, string>> = {
  [EnquiryStage.NEW]: 'New',
  [EnquiryStage.CONTACTED]: 'Contacted',
  [EnquiryStage.ASSESSMENT]: 'Assessment',
  [EnquiryStage.OFFER]: 'Quote sent',
};

/** "14 Dec 2026" in the organisation's time zone. */
export function formatDayInZone(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone,
  }).format(new Date(iso));
}
