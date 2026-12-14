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
 * date of birth or the same postcode. Matches in the actor's branches are listed; matches in
 * other branches are only counted (no personal data across branches).
 */
export type ServiceUserDuplicateCandidate = {
  firstName?: string | null;
  lastName?: string | null;
  dateOfBirth?: Date | string | null;
  postcode?: string | null;
};

export type ServiceUserDuplicateMatch = {
  id: string;
  name: string;
  /** yyyy-mm-dd */
  dateOfBirth: string | null;
  postcode: string | null;
  status: string | null;
};

export type ServiceUserDuplicateResult = {
  /** Matches the actor can see. */
  matches: ServiceUserDuplicateMatch[];
  /** Matches in branches the actor cannot see (counted only). */
  otherBranchMatches: number;
  /** What matched besides the name, for the message. */
  basis: 'date of birth' | 'postcode';
};

export const DUPLICATE_SERVICE_USER_CODE = 'DUPLICATE_SERVICE_USER';

const normPostcode = (p: string | null | undefined) =>
  (p ?? '').replace(/\s+/g, '').toUpperCase() || null;
/** Dates of birth are calendar days stored at UTC midnight, so the UTC day is the day. */
const dayOf = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

export async function findServiceUserDuplicates(
  client: Prisma.TransactionClient,
  orgScope: OrgScopeService,
  actor: RequestUser,
  person: ServiceUserDuplicateCandidate,
): Promise<ServiceUserDuplicateResult | null> {
  const first = person.firstName?.trim();
  const last = person.lastName?.trim();
  if (!first || !last) return null;
  const dob = person.dateOfBirth ? new Date(person.dateOfBirth) : null;
  const postcode = normPostcode(person.postcode);
  if (!dob && !postcode) return null;
  const candidates = await client.serviceUser.findMany({
    where: {
      deletedAt: null,
      firstName: { equals: first, mode: 'insensitive' },
      lastName: { equals: last, mode: 'insensitive' },
    },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      dateOfBirth: true,
      status: { select: { name: true } },
      address: { select: { postcode: true } },
    },
    take: 50,
  });
  const matches = candidates.filter(
    (c) =>
      (dob && dayOf(c.dateOfBirth) === dayOf(dob)) ||
      (postcode && normPostcode(c.address?.postcode) === postcode),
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
    })),
    otherBranchMatches: matches.length - shown.length,
    basis: dob ? 'date of birth' : 'postcode',
  };
}

/** The refusal every person-creating path sends; the client resends with `confirmDuplicate: true`. */
export function duplicateServiceUserConflict(
  found: ServiceUserDuplicateResult,
  extra = '',
) {
  return new ConflictException({
    code: DUPLICATE_SERVICE_USER_CODE,
    message: `A person with this name and ${found.basis} already exists. Open the existing record${extra}, or confirm this is a different person.`,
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
