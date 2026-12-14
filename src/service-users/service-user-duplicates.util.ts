import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import {
  andWhereFragment,
  type OrgScopeService,
} from '../common/org-scope/org-scope.service';

/**
 * RP-12 / A4: the one "is this person already on the system?" check. Every path that makes a
 * person record uses it: Add service user, and an enquiry's Start initial assessment,
 * Pre-admission, Convert and Mark as won.
 *
 * A likely duplicate has the same first and last name (case-insensitive) and either the same
 * date of birth or the same postcode. The same NHS number (10 digits, spaces ignored) is a strong
 * match on its own, even when the name or date of birth differs. Matches in the actor's branches
 * are listed; matches in other branches are only counted (no personal data across branches).
 * Staff always confirm: a match never links or merges anything by itself.
 */
export type ServiceUserDuplicateCandidate = {
  firstName?: string | null;
  lastName?: string | null;
  dateOfBirth?: Date | string | null;
  postcode?: string | null;
  nhsNumber?: string | null;
};

/** Why a record matched: shown on each match ("Same NHS number"). */
export type ServiceUserDuplicateReason =
  | 'NHS_NUMBER'
  | 'DATE_OF_BIRTH'
  | 'POSTCODE';

export type ServiceUserDuplicateMatch = {
  id: string;
  name: string;
  /** yyyy-mm-dd */
  dateOfBirth: string | null;
  postcode: string | null;
  status: string | null;
  /** What matched (besides the name, for date of birth and postcode). */
  reasons: ServiceUserDuplicateReason[];
  /** The same NHS number: a strong match even when the name differs. */
  strong: boolean;
};

export type ServiceUserDuplicateResult = {
  /** Matches the actor can see. */
  matches: ServiceUserDuplicateMatch[];
  /** Matches in branches the actor cannot see (counted only). */
  otherBranchMatches: number;
  /** What matched, for the message: the NHS number when any record has it. */
  basis: 'NHS number' | 'date of birth' | 'postcode';
};

export const DUPLICATE_SERVICE_USER_CODE = 'DUPLICATE_SERVICE_USER';

const normPostcode = (p: string | null | undefined) =>
  (p ?? '').replace(/\s+/g, '').toUpperCase() || null;
/** Dates of birth are calendar days stored at UTC midnight, so the UTC day is the day. */
const dayOf = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
/** An NHS number as its 10 digits (spaces and dashes ignored), or null when it is not 10 digits. */
export const normaliseNhsNumber = (
  v: string | null | undefined,
): string | null => {
  const digits = (v ?? '').replace(/[\s-]/g, '');
  return /^\d{10}$/.test(digits) ? digits : null;
};

export const DUPLICATE_REASON_LABEL: Record<
  ServiceUserDuplicateReason,
  string
> = {
  NHS_NUMBER: 'Same NHS number',
  DATE_OF_BIRTH: 'Same name and date of birth',
  POSTCODE: 'Same name and postcode',
};

export async function findServiceUserDuplicates(
  client: Prisma.TransactionClient,
  orgScope: OrgScopeService,
  actor: RequestUser,
  person: ServiceUserDuplicateCandidate,
): Promise<ServiceUserDuplicateResult | null> {
  const first = person.firstName?.trim();
  const last = person.lastName?.trim();
  const dob = person.dateOfBirth ? new Date(person.dateOfBirth) : null;
  const postcode = normPostcode(person.postcode);
  const nhs = normaliseNhsNumber(person.nhsNumber);
  const byName = Boolean(first && last && (dob || postcode));
  if (!byName && !nhs) return null;
  // Stored NHS numbers may hold spaces ("943 476 5919"): compared as digits only.
  const nhsIds = nhs
    ? (
        await client.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "service_users"."ServiceUser"
          WHERE "deletedAt" IS NULL
            AND regexp_replace(COALESCE("nhsNumber", ''), '[^0-9]', '', 'g') = ${nhs}
          LIMIT 50`
      ).map((r) => r.id)
    : [];
  const or: Prisma.ServiceUserWhereInput[] = [];
  if (byName)
    or.push({
      firstName: { equals: first!, mode: 'insensitive' },
      lastName: { equals: last!, mode: 'insensitive' },
    });
  if (nhsIds.length) or.push({ id: { in: nhsIds } });
  if (!or.length) return null;
  const candidates = await client.serviceUser.findMany({
    where: { deletedAt: null, OR: or },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      dateOfBirth: true,
      status: { select: { name: true } },
      address: { select: { postcode: true } },
    },
    take: 100,
  });
  const nhsSet = new Set(nhsIds);
  const sameName = (c: { firstName: string; lastName: string }) =>
    byName &&
    c.firstName.toLowerCase() === first!.toLowerCase() &&
    c.lastName.toLowerCase() === last!.toLowerCase();
  const matches = candidates
    .map((c) => {
      const reasons: ServiceUserDuplicateReason[] = [];
      if (nhsSet.has(c.id)) reasons.push('NHS_NUMBER');
      if (sameName(c) && dob && dayOf(c.dateOfBirth) === dayOf(dob))
        reasons.push('DATE_OF_BIRTH');
      if (
        sameName(c) &&
        postcode &&
        normPostcode(c.address?.postcode) === postcode
      )
        reasons.push('POSTCODE');
      return { ...c, reasons };
    })
    .filter((c) => c.reasons.length > 0)
    // Strong (NHS number) matches first.
    .sort(
      (a, b) =>
        Number(b.reasons.includes('NHS_NUMBER')) -
        Number(a.reasons.includes('NHS_NUMBER')),
    );
  if (!matches.length) return null;
  const where: Prisma.ServiceUserWhereInput = {
    id: { in: matches.map((m) => m.id) },
  };
  andWhereFragment(
    where,
    orgScope.serviceUserScopeWhere(orgScope.fromRequestUser(actor)),
  );
  const visibleIds = new Set(
    (await client.serviceUser.findMany({ where, select: { id: true } })).map(
      (v) => v.id,
    ),
  );
  const shown = matches.filter((m) => visibleIds.has(m.id));
  return {
    matches: shown.map((m) => ({
      id: m.id,
      name: `${m.firstName} ${m.lastName}`,
      dateOfBirth: dayOf(m.dateOfBirth),
      postcode: m.address?.postcode ?? null,
      status: m.status?.name ?? null,
      reasons: m.reasons,
      strong: m.reasons.includes('NHS_NUMBER'),
    })),
    otherBranchMatches: matches.length - shown.length,
    basis: matches.some((m) => m.reasons.includes('NHS_NUMBER'))
      ? 'NHS number'
      : matches.some((m) => m.reasons.includes('DATE_OF_BIRTH'))
        ? 'date of birth'
        : 'postcode',
  };
}

/** The refusal every person-creating path sends; the client resends with `confirmDuplicate: true`. */
export function duplicateServiceUserConflict(
  found: ServiceUserDuplicateResult,
  extra = '',
) {
  return new ConflictException({
    code: DUPLICATE_SERVICE_USER_CODE,
    message:
      found.basis === 'NHS number'
        ? `A person with the same NHS number already exists (a strong match, even if the name or date of birth differs). Open the existing record${extra}, or confirm this is a different person.`
        : `A person with this name and ${found.basis} already exists. Open the existing record${extra}, or confirm this is a different person.`,
    matches: found.matches,
    otherBranchMatches: found.otherBranchMatches,
  });
}

/** Throws the duplicate refusal unless the client confirmed this is a different person. */
export async function assertNoServiceUserDuplicate(
  client: Prisma.TransactionClient,
  orgScope: OrgScopeService,
  actor: RequestUser,
  person: ServiceUserDuplicateCandidate,
  opts: { confirmDuplicate?: boolean; linkHint?: string } = {},
) {
  if (opts.confirmDuplicate) return;
  const found = await findServiceUserDuplicates(
    client,
    orgScope,
    actor,
    person,
  );
  if (found) throw duplicateServiceUserConflict(found, opts.linkHint ?? '');
}
