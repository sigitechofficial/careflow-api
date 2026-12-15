import type { Prisma, PrismaClient } from '@prisma/client';

/**
 * SET-2: General settings › Optional › Family Portal decides whether the portal works at all, whether a sharing
 * authorisation must be on file, and which sections the portal shows.
 */
export type PortalSharing = {
  /** Family Portal Enabled. No: portal sign-in, refresh and every portal request are refused; accounts are kept. */
  enabled: boolean;
  /**
   * Sharing authorisation required. Yes: a portal account works only for the person's own email, or for an email
   * that has an active sharing agreement through the Portal channel (Privacy › Sharing).
   */
  sharingAuthRequired: boolean;
  /** Share care plans: the portal lists the person's care plans. */
  shareCarePlans: boolean;
  /** Information shared about completed visits: the visit notes and the medicines given. */
  shareVisitNotes: boolean;
  shareMedicinesGiven: boolean;
};

export const PORTAL_SWITCHED_OFF_MESSAGE =
  'The family portal is switched off by your care provider.';
export const PORTAL_NO_SHARING_AUTHORISATION_MESSAGE =
  'Your care provider has no sharing authorisation on file for this portal account. Please contact them.';

type Db =
  | Pick<PrismaClient, 'organisationGeneralSettings'>
  | Prisma.TransactionClient;

function visitInfoFlag(raw: unknown, key: string): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return true;
  const value = (raw as Record<string, unknown>)[key];
  return typeof value === 'boolean' ? value : true;
}

export async function loadPortalSharing(db: Db): Promise<PortalSharing> {
  const row = await db.organisationGeneralSettings.findFirst({
    select: {
      optionalFamilyPortalEnabled: true,
      optionalFamilySharingAuthRequired: true,
      optionalFamilyShareCarePlans: true,
      optionalFamilyShareVisitInfo: true,
    },
  });
  // No settings row yet: the column defaults (portal on, nothing extra required, everything shared).
  return {
    enabled: row?.optionalFamilyPortalEnabled ?? true,
    sharingAuthRequired: row?.optionalFamilySharingAuthRequired ?? false,
    shareCarePlans: row?.optionalFamilyShareCarePlans ?? true,
    shareVisitNotes: visitInfoFlag(
      row?.optionalFamilyShareVisitInfo,
      'recordedNotes',
    ),
    shareMedicinesGiven: visitInfoFlag(
      row?.optionalFamilyShareVisitInfo,
      'medications',
    ),
  };
}

/** The day as YYYY-MM-DD in UTC, for comparing with sharing agreement dates (stored as dates). */
const dayStart = (d: Date) =>
  new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

/**
 * Whether a portal account email may see this person's record when a sharing authorisation is required: the
 * person's own email, or a contact's email with a live sharing agreement that includes the Portal channel.
 */
export async function hasPortalSharingAuthorisation(
  db: Pick<PrismaClient, 'serviceUser' | 'serviceUserSharingAgreement'>,
  serviceUserId: string,
  accountEmail: string,
  now = new Date(),
): Promise<boolean> {
  const email = accountEmail.trim().toLowerCase();
  const person = await db.serviceUser.findFirst({
    where: { id: serviceUserId },
    select: { email: true },
  });
  if (person?.email && person.email.trim().toLowerCase() === email) return true;
  const today = dayStart(now);
  const agreement = await db.serviceUserSharingAgreement.findFirst({
    where: {
      serviceUserId,
      deletedAt: null,
      stoppedAt: null,
      channels: { has: 'PORTAL' },
      startsOn: { lte: today },
      OR: [{ endsOn: null }, { endsOn: { gte: today } }],
      contact: {
        is: { deletedAt: null, email: { equals: email, mode: 'insensitive' } },
      },
    },
    select: { id: true },
  });
  return Boolean(agreement);
}
