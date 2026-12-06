import type { Prisma } from '@prisma/client';

/**
 * Funders are organisation payers (councils, NHS, …) plus one private payer account per self-funding
 * person (`Funder.privateClientServiceUserId`, made when their accepted quote is carried into billing).
 * A private payer account belongs to that person's record only: it is left out of Settings → Funders,
 * every funder picker and every funder lookup made for anyone else.
 */
export const ORGANISATION_FUNDERS: Prisma.FunderWhereInput = { privateClientServiceUserId: null };

/** Organisation funders, plus the private payer account of this one person (their own Funding tab). */
export function fundersVisibleFor(serviceUserId?: string | null): Prisma.FunderWhereInput {
  if (!serviceUserId) return ORGANISATION_FUNDERS;
  return { OR: [{ privateClientServiceUserId: null }, { privateClientServiceUserId: serviceUserId }] };
}

/** Can this funder be used on this person's funding line? (Another person's payer account cannot.) */
export function funderUsableFor(
  funder: { privateClientServiceUserId: string | null },
  serviceUserId: string,
): boolean {
  return funder.privateClientServiceUserId == null || funder.privateClientServiceUserId === serviceUserId;
}
