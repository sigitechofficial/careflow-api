import { BadRequestException } from '@nestjs/common';
import { ChargeCard, ChargeCardAssignmentLevel, Prisma } from '@prisma/client';

type Tx = Prisma.TransactionClient;

export const CHARGE_CARD_ASSIGNMENT_LEVEL_PRIORITY: Record<ChargeCardAssignmentLevel, number> = {
  FUNDING_CONTRACT: 1,
  SERVICE_USER: 2,
  FUNDER: 3,
  CARE_PACKAGE: 4,
  BRANCH_REGION: 5,
  SERVICE_TYPE: 6,
  GROUP_HOUSEHOLD: 7,
  ORGANISATION_DEFAULT: 8,
};

export const chargeCardListInclude = {
  // RP-07: the current rate version (earlier versions are history, read by date when pricing).
  rules: { where: { supersededAt: null }, orderBy: { sortOrder: 'asc' as const } },
  _count: {
    select: {
      defaultFunders: true,
      defaultServiceUsers: true,
      defaultFundings: true,
    },
  },
} as const;

export type ServiceUserChargeContext = {
  serviceUserId: string;
  locationId: string | null;
  fundingId: string | null;
  funderId: string | null;
  packageName: string | null;
  householdKey: string | null;
  serviceTypeKey: string | null;
};

export type ChargeCardAssignmentTarget = Pick<
  ChargeCard,
  'assignmentLevel' | 'assignmentTargetId' | 'assignmentTargetKey'
>;

export type ChargeCardBulkAssignTarget =
  | { entity: 'funder'; where: Prisma.FunderWhereInput }
  | { entity: 'serviceUser'; where: Prisma.ServiceUserWhereInput }
  | { entity: 'serviceUserFunding'; where: Prisma.ServiceUserFundingWhereInput }
  | { entity: 'none' };

export async function assertDefaultChargeCard(
  tx: Tx,
  defaultChargeCardId: string | null | undefined,
) {
  if (!defaultChargeCardId) return;
  const card = await tx.chargeCard.findFirst({
    where: { id: defaultChargeCardId, deletedAt: null },
    select: { id: true },
  });
  if (!card) throw new BadRequestException('Selected charge card was not found');
}

export function normalizeChargeCardAssignmentInput(input: {
  assignmentLevel?: ChargeCardAssignmentLevel;
  assignmentTargetId?: string | null;
  assignmentTargetKey?: string | null;
}): { assignmentTargetId: string | null; assignmentTargetKey: string | null } {
  const level = input.assignmentLevel ?? 'ORGANISATION_DEFAULT';
  if (level === 'ORGANISATION_DEFAULT') {
    return { assignmentTargetId: null, assignmentTargetKey: null };
  }
  if (level === 'CARE_PACKAGE' || level === 'SERVICE_TYPE' || level === 'GROUP_HOUSEHOLD') {
    const key = input.assignmentTargetKey?.trim() || null;
    if (!key) {
      throw new BadRequestException('A target value is required for this attach-to level');
    }
    return { assignmentTargetId: null, assignmentTargetKey: key };
  }
  const targetId = input.assignmentTargetId?.trim() || null;
  if (!targetId) {
    throw new BadRequestException('Select the funder, service user, branch, or funding contract');
  }
  return { assignmentTargetId: targetId, assignmentTargetKey: null };
}

export async function resolveChargeAssignmentLabel(
  tx: Tx,
  level: ChargeCardAssignmentLevel,
  assignmentTargetId: string | null,
  assignmentTargetKey: string | null,
): Promise<string | null> {
  switch (level) {
    case 'FUNDER': {
      if (!assignmentTargetId) return null;
      const row = await tx.funder.findUnique({ where: { id: assignmentTargetId }, select: { name: true } });
      return row?.name ?? null;
    }
    case 'SERVICE_USER': {
      if (!assignmentTargetId) return null;
      const row = await tx.serviceUser.findUnique({
        where: { id: assignmentTargetId },
        select: { firstName: true, lastName: true, preferredName: true },
      });
      if (!row) return null;
      return row.preferredName?.trim() || `${row.firstName} ${row.lastName}`.trim();
    }
    case 'FUNDING_CONTRACT': {
      if (!assignmentTargetId) return null;
      const row = await tx.serviceUserFunding.findUnique({
        where: { id: assignmentTargetId },
        select: { packageName: true, fundingReference: true },
      });
      return row?.packageName?.trim() || row?.fundingReference?.trim() || null;
    }
    case 'BRANCH_REGION': {
      if (!assignmentTargetId) return null;
      const row = await tx.location.findUnique({ where: { id: assignmentTargetId }, select: { name: true } });
      return row?.name ?? null;
    }
    case 'CARE_PACKAGE':
      return assignmentTargetKey ? `Package: ${assignmentTargetKey}` : null;
    case 'SERVICE_TYPE':
      return assignmentTargetKey ? `Service type: ${assignmentTargetKey}` : null;
    case 'GROUP_HOUSEHOLD':
      return assignmentTargetKey ? `Household: ${assignmentTargetKey}` : null;
    case 'ORGANISATION_DEFAULT':
      return 'Organisation default';
    default:
      return null;
  }
}

export function serviceUserMatchesChargeCard(
  context: ServiceUserChargeContext,
  card: ChargeCardAssignmentTarget,
): boolean {
  switch (card.assignmentLevel) {
    case 'FUNDING_CONTRACT':
      return !!card.assignmentTargetId && context.fundingId === card.assignmentTargetId;
    case 'SERVICE_USER':
      return !!card.assignmentTargetId && context.serviceUserId === card.assignmentTargetId;
    case 'FUNDER':
      return !!card.assignmentTargetId && context.funderId === card.assignmentTargetId;
    case 'CARE_PACKAGE':
      return (
        !!card.assignmentTargetKey &&
        !!context.packageName &&
        context.packageName.toLowerCase() === card.assignmentTargetKey.toLowerCase()
      );
    case 'BRANCH_REGION':
      return !!card.assignmentTargetId && context.locationId === card.assignmentTargetId;
    case 'SERVICE_TYPE':
      return (
        !!card.assignmentTargetKey &&
        !!context.serviceTypeKey &&
        context.serviceTypeKey.toLowerCase() === card.assignmentTargetKey.toLowerCase()
      );
    case 'GROUP_HOUSEHOLD':
      return (
        !!card.assignmentTargetKey &&
        !!context.householdKey &&
        context.householdKey.toLowerCase() === card.assignmentTargetKey.toLowerCase()
      );
    case 'ORGANISATION_DEFAULT':
      return true;
    default:
      return false;
  }
}

export function buildChargeCardBulkAssignTarget(card: ChargeCardAssignmentTarget): ChargeCardBulkAssignTarget {
  const active = { deletedAt: null, isActive: true };

  switch (card.assignmentLevel) {
    case 'FUNDER':
      return {
        entity: 'funder',
        where: { ...active, privateClientServiceUserId: null, id: card.assignmentTargetId ?? undefined },
      };
    case 'SERVICE_USER':
      return {
        entity: 'serviceUser',
        where: { ...active, deletedAt: null, id: card.assignmentTargetId ?? undefined },
      };
    case 'FUNDING_CONTRACT':
      return {
        entity: 'serviceUserFunding',
        where: { deletedAt: null, isActive: true, id: card.assignmentTargetId ?? undefined },
      };
    case 'CARE_PACKAGE':
      return {
        entity: 'serviceUserFunding',
        where: {
          deletedAt: null,
          isActive: true,
          packageName: { equals: card.assignmentTargetKey ?? undefined, mode: 'insensitive' },
        },
      };
    case 'BRANCH_REGION':
      return {
        entity: 'serviceUser',
        where: { deletedAt: null, isActive: true, locationId: card.assignmentTargetId ?? undefined },
      };
    case 'ORGANISATION_DEFAULT':
      return {
        entity: 'serviceUser',
        where: { deletedAt: null, isActive: true },
      };
    case 'SERVICE_TYPE':
    case 'GROUP_HOUSEHOLD':
    default:
      return { entity: 'none' };
  }
}

export function isChargeCardEffective(card: Pick<ChargeCard, 'effectiveFrom' | 'effectiveTo'>, at = new Date()) {
  const day = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  if (card.effectiveFrom > day) return false;
  if (card.effectiveTo && card.effectiveTo < day) return false;
  return true;
}

export function pickBestMatchingChargeCard<T extends ChargeCard>(
  context: ServiceUserChargeContext,
  cards: T[],
  options?: { statuses?: ChargeCard['status'][]; at?: Date },
): T | null {
  const statuses = options?.statuses ?? ['ACTIVE'];
  const at = options?.at ?? new Date();
  const eligible = cards
    .filter(card => statuses.includes(card.status))
    .filter(card => isChargeCardEffective(card, at))
    .filter(card => serviceUserMatchesChargeCard(context, card))
    .sort((a, b) => {
      const priorityDiff =
        CHARGE_CARD_ASSIGNMENT_LEVEL_PRIORITY[a.assignmentLevel] -
        CHARGE_CARD_ASSIGNMENT_LEVEL_PRIORITY[b.assignmentLevel];
      if (priorityDiff !== 0) return priorityDiff;
      return b.updatedAt.getTime() - a.updatedAt.getTime();
    });
  return eligible[0] ?? null;
}

/** Care level → the SERVICE_TYPE key a Complex / Standard care card is attached to. */
export function serviceTypeKeyForCareLevel(careLevel: string | null | undefined): string | null {
  return careLevel === 'COMPLEX' ? 'Complex care' : careLevel === 'STANDARD' ? 'Standard care' : null;
}

/**
 * Attach-to levels that name this person's payer: the funding line itself, the person, the funder,
 * or the funding line's package. A card found only at a broader level (branch, service type,
 * household, organisation default) is a general tariff that happens to match everyone, so it does not
 * show that anyone set up pricing for this payer.
 */
export const PAYER_SPECIFIC_ASSIGNMENT_LEVELS: ReadonlySet<ChargeCardAssignmentLevel> = new Set<ChargeCardAssignmentLevel>([
  'FUNDING_CONTRACT',
  'SERVICE_USER',
  'FUNDER',
  'CARE_PACKAGE',
]);

export type ChargeCardResolutionSource = 'EXPLICIT_FUNDING' | 'EXPLICIT_SERVICE_USER' | 'EXPLICIT_FUNDER' | 'MATCHED' | 'NONE';

export type ChargeCardResolution<T> = {
  source: ChargeCardResolutionSource;
  chargeCard: T | null;
  matchedLevel: ChargeCardAssignmentLevel | null;
  /** The card was chosen for this payer (explicit, or matched at a payer-specific level), not as a general tariff. */
  payerSpecific: boolean;
};

/**
 * The one order in which a charge card is chosen to price a person's visits for one funding line
 * (billing's bill-to resolution, care-start readiness and anything else that asks "which card prices
 * these visits?"): the funding line's own card, the person's card, the funder's card, then the best
 * matching assignment by level priority (funding contract → person → funder → package → branch →
 * service type → household → organisation default).
 *
 * `explicitCardUsable` filters the three explicit cards (billing has always used them as set;
 * readiness passes a status / effective-date check so an expired card does not count).
 */
export function resolveChargeCardForPayer<T extends ChargeCard>(input: {
  serviceUser: { id: string; locationId: string | null; careLevel: string | null; defaultChargeCard: T | null };
  funding: {
    id: string;
    funderId: string | null;
    packageName: string | null;
    defaultChargeCard: T | null;
    funderDefaultChargeCard: T | null;
  } | null;
  cards: T[];
  at?: Date;
  explicitCardUsable?: (card: T) => boolean;
}): ChargeCardResolution<T> {
  const usable = (c: T | null | undefined): c is T => !!c && (input.explicitCardUsable ? input.explicitCardUsable(c) : true);
  if (usable(input.funding?.defaultChargeCard)) {
    return { source: 'EXPLICIT_FUNDING', chargeCard: input.funding!.defaultChargeCard, matchedLevel: null, payerSpecific: true };
  }
  if (usable(input.serviceUser.defaultChargeCard)) {
    return { source: 'EXPLICIT_SERVICE_USER', chargeCard: input.serviceUser.defaultChargeCard, matchedLevel: null, payerSpecific: true };
  }
  if (usable(input.funding?.funderDefaultChargeCard)) {
    return { source: 'EXPLICIT_FUNDER', chargeCard: input.funding!.funderDefaultChargeCard, matchedLevel: null, payerSpecific: true };
  }
  const matched = pickBestMatchingChargeCard(
    {
      serviceUserId: input.serviceUser.id,
      locationId: input.serviceUser.locationId,
      fundingId: input.funding?.id ?? null,
      funderId: input.funding?.funderId ?? null,
      packageName: input.funding?.packageName ?? null,
      householdKey: null,
      serviceTypeKey: serviceTypeKeyForCareLevel(input.serviceUser.careLevel),
    },
    input.cards,
    { at: input.at },
  );
  if (!matched) return { source: 'NONE', chargeCard: null, matchedLevel: null, payerSpecific: false };
  return {
    source: 'MATCHED',
    chargeCard: matched,
    matchedLevel: matched.assignmentLevel,
    payerSpecific: PAYER_SPECIFIC_ASSIGNMENT_LEVELS.has(matched.assignmentLevel),
  };
}

/** Plain-English name of where a resolved card came from (readiness detail, resolve endpoint). */
export function describeChargeCardSource(r: Pick<ChargeCardResolution<unknown>, 'source' | 'matchedLevel'>): string {
  switch (r.source) {
    case 'EXPLICIT_FUNDING':
      return "the funding line's card";
    case 'EXPLICIT_SERVICE_USER':
      return "the person's own card";
    case 'EXPLICIT_FUNDER':
      return "the funder's card";
    case 'MATCHED':
      return {
        FUNDING_CONTRACT: 'attached to this funding line',
        SERVICE_USER: 'attached to this person',
        FUNDER: 'attached to this funder',
        CARE_PACKAGE: "attached to the funding line's package",
        BRANCH_REGION: 'branch card',
        SERVICE_TYPE: 'service type card',
        GROUP_HOUSEHOLD: 'household card',
        ORGANISATION_DEFAULT: 'organisation default',
      }[r.matchedLevel ?? 'ORGANISATION_DEFAULT'];
    default:
      return 'no card';
  }
}
