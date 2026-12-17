import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { IncidentPrivacyLevel } from '@prisma/client';
import { INCIDENT_PRIVACY_RANK } from './incident-workflow.util';
import {
  hasIncidentPermission,
  maxViewablePrivacyRank,
  type IncidentAccessUser,
} from './incident-access.util';

/**
 * I-7: how an incident gets its privacy level. Automatic levels come from Settings › Care policies ›
 * Incidents; office staff with "incidents.set_privacy" can choose one, never above what they can
 * view themselves. Who can open each level is a role permission (incident-access.util).
 */
export const INCIDENT_SET_PRIVACY_PERMISSION = 'incidents.set_privacy';

export type AutomaticPrivacyRules = {
  /** INCIDENT_PRIVACY_STAFF_ALLEGATION */
  staffAllegation: IncidentPrivacyLevel;
  /** INCIDENT_PRIVACY_SAFEGUARDING_STAFF */
  safeguardingWithStaff: IncidentPrivacyLevel;
};

export const DEFAULT_PRIVACY_RULES: AutomaticPrivacyRules = {
  staffAllegation: IncidentPrivacyLevel.RESTRICTED,
  safeguardingWithStaff: IncidentPrivacyLevel.RESTRICTED,
};

export function higherPrivacy(
  a: IncidentPrivacyLevel,
  b: IncidentPrivacyLevel,
): IncidentPrivacyLevel {
  return INCIDENT_PRIVACY_RANK[a] >= INCIDENT_PRIVACY_RANK[b] ? a : b;
}

type PrivacyFacts = {
  categoryKey: string | null | undefined;
  categoryDetails: unknown;
  /** Staff affected or involved. */
  employeeIds: (string | null | undefined)[];
  /** The staff member who reported it: reporting alone does not make them "involved". */
  reporterEmployeeId?: string | null;
  /** Carer app: "not sure who" may be a colleague, so it counts as an allegation against staff. */
  unknownMayBeStaff?: boolean;
};

export function isStaffAllegation(
  facts: Pick<PrivacyFacts, 'categoryDetails' | 'unknownMayBeStaff'>,
): boolean {
  const kind = (
    facts.categoryDetails as { allegedPerson?: { kind?: string } } | null
  )?.allegedPerson?.kind;
  return (
    kind === 'STAFF' || (kind === 'UNKNOWN' && Boolean(facts.unknownMayBeStaff))
  );
}

/** The level an incident gets from the settings alone. */
export function automaticPrivacyLevel(
  facts: PrivacyFacts,
  rules: AutomaticPrivacyRules,
): IncidentPrivacyLevel {
  let level: IncidentPrivacyLevel = IncidentPrivacyLevel.NORMAL;
  const allegation = isStaffAllegation(facts);
  if (allegation) level = higherPrivacy(level, rules.staffAllegation);
  const staffInvolved =
    allegation ||
    facts.employeeIds.some(
      (id) => Boolean(id) && id !== facts.reporterEmployeeId,
    );
  if (facts.categoryKey === 'SAFEGUARDING' && staffInvolved) {
    level = higherPrivacy(level, rules.safeguardingWithStaff);
  }
  return level;
}

/** Refuses a privacy change this user may not make. `from` is NORMAL for a new incident. */
export function assertCanSetPrivacy(
  user: IncidentAccessUser,
  from: IncidentPrivacyLevel,
  to: IncidentPrivacyLevel,
): void {
  if (from === to) return;
  if (!hasIncidentPermission(user, INCIDENT_SET_PRIVACY_PERMISSION)) {
    throw new ForbiddenException(
      'You do not have permission to set the privacy of an incident',
    );
  }
  const clearance = maxViewablePrivacyRank(user);
  if (INCIDENT_PRIVACY_RANK[to] > clearance) {
    throw new ForbiddenException(
      'You can only choose a privacy level you can view yourself. Ask the Registered Manager to set it.',
    );
  }
  if (
    INCIDENT_PRIVACY_RANK[to] < INCIDENT_PRIVACY_RANK[from] &&
    clearance < INCIDENT_PRIVACY_RANK.HIGHLY_CONFIDENTIAL
  ) {
    throw new ForbiddenException(
      'Only someone who can view highly confidential incidents can lower the privacy',
    );
  }
}

/**
 * The level after a correction. The settings apply only when the correction itself brings the
 * incident under them (e.g. a staff member is now alleged): an existing level is otherwise kept, so
 * changing a setting never changes old incidents. An allegation against staff is never Normal.
 */
export function correctedPrivacyLevel(input: {
  current: IncidentPrivacyLevel;
  requested?: IncidentPrivacyLevel;
  automaticBefore: IncidentPrivacyLevel;
  automaticAfter: IncidentPrivacyLevel;
  staffAllegation: boolean;
}): IncidentPrivacyLevel {
  const {
    current,
    requested,
    automaticBefore,
    automaticAfter,
    staffAllegation,
  } = input;
  if (
    requested === IncidentPrivacyLevel.NORMAL &&
    requested !== current &&
    staffAllegation
  ) {
    throw new BadRequestException(
      'An allegation against a staff member must be at least Restricted',
    );
  }
  let level = requested ?? current;
  if (
    INCIDENT_PRIVACY_RANK[automaticAfter] >
    INCIDENT_PRIVACY_RANK[automaticBefore]
  ) {
    level = higherPrivacy(level, automaticAfter);
  }
  return staffAllegation
    ? higherPrivacy(level, IncidentPrivacyLevel.RESTRICTED)
    : level;
}
