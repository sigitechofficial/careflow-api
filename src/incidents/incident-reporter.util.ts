import { BadRequestException } from '@nestjs/common';

/**
 * Who reported an incident. STAFF is anyone employed (carer, senior, office, manager); the others are
 * people outside the workforce, recorded by the office.
 */
export const INCIDENT_REPORTER_TYPES = [
  'STAFF',
  'SERVICE_USER',
  'FAMILY',
  'PROFESSIONAL',
  'PUBLIC',
  'ANONYMOUS',
] as const;
export type IncidentReporterType = (typeof INCIDENT_REPORTER_TYPES)[number];

/** How the report reached the organisation. CARER_APP is set by the app, never chosen in the office. */
export const INCIDENT_REPORT_CHANNELS = ['CARER_APP', 'PHONE', 'EMAIL', 'IN_PERSON', 'LETTER', 'OTHER'] as const;
export type IncidentReportChannel = (typeof INCIDENT_REPORT_CHANNELS)[number];

export const REPORTER_TYPE_LABEL: Record<IncidentReporterType, string> = {
  STAFF: 'Staff member',
  SERVICE_USER: 'Service user',
  FAMILY: 'Family or representative',
  PROFESSIONAL: 'Professional',
  PUBLIC: 'Member of the public',
  ANONYMOUS: 'Anonymous',
};

export const REPORT_CHANNEL_LABEL: Record<IncidentReportChannel, string> = {
  CARER_APP: 'Carer app',
  PHONE: 'Phone',
  EMAIL: 'Email',
  IN_PERSON: 'In person',
  LETTER: 'Letter',
  OTHER: 'Other',
};

export type ReporterInput = {
  reporterType?: string | null;
  reporterEmployeeId?: string | null;
  reporterServiceUserId?: string | null;
  reporterName?: string | null;
  reporterRelationship?: string | null;
  reporterOrganisation?: string | null;
  reporterContact?: string | null;
  reportChannel?: string | null;
  reporterWantsUpdate?: boolean | null;
};

export type ReporterFields = {
  reporterType: IncidentReporterType;
  reporterEmployeeId: string | null;
  reporterServiceUserId: string | null;
  reporterName: string | null;
  reporterRelationship: string | null;
  reporterOrganisation: string | null;
  reporterContact: string | null;
  reportChannel: IncidentReportChannel | null;
  reporterWantsUpdate: boolean;
};

const clean = (v: string | null | undefined) => v?.trim() || null;

/**
 * Checks an office-recorded reporter and keeps only the fields that belong to its type, so a
 * stale name or contact from another choice on the form is never saved.
 * - STAFF: a staff member (reporterEmployeeId) is required.
 * - SERVICE_USER: the service user (reporterServiceUserId) is required.
 * - FAMILY / PROFESSIONAL: a name is required; relationship / role, organisation and contact optional.
 * - PUBLIC: name and contact are optional (people may not give them).
 * - ANONYMOUS: nothing about the person is kept, and nobody can be updated.
 * Older clients that send only reporterEmployeeId are STAFF.
 */
export function normaliseReporter(input: ReporterInput): ReporterFields {
  const type = (input.reporterType ?? 'STAFF') as IncidentReporterType;
  if (!INCIDENT_REPORTER_TYPES.includes(type)) {
    throw new BadRequestException('Choose who reported the incident');
  }
  const channel = clean(input.reportChannel) as IncidentReportChannel | null;
  if (channel && (!INCIDENT_REPORT_CHANNELS.includes(channel) || channel === 'CARER_APP')) {
    throw new BadRequestException('Choose how the incident was reported');
  }
  const none: ReporterFields = {
    reporterType: type,
    reporterEmployeeId: null,
    reporterServiceUserId: null,
    reporterName: null,
    reporterRelationship: null,
    reporterOrganisation: null,
    reporterContact: null,
    reportChannel: channel,
    reporterWantsUpdate: false,
  };
  switch (type) {
    case 'STAFF':
      if (!input.reporterEmployeeId) throw new BadRequestException('Choose the staff member who reported it');
      return { ...none, reporterEmployeeId: input.reporterEmployeeId };
    case 'SERVICE_USER':
      if (!input.reporterServiceUserId) throw new BadRequestException('Choose the service user who reported it');
      return { ...none, reporterServiceUserId: input.reporterServiceUserId, reporterWantsUpdate: Boolean(input.reporterWantsUpdate) };
    case 'FAMILY':
    case 'PROFESSIONAL': {
      const name = clean(input.reporterName);
      if (!name) throw new BadRequestException('Enter the name of the person who reported it');
      return {
        ...none,
        reporterName: name,
        reporterRelationship: clean(input.reporterRelationship),
        reporterOrganisation: type === 'PROFESSIONAL' ? clean(input.reporterOrganisation) : null,
        reporterContact: clean(input.reporterContact),
        reporterWantsUpdate: Boolean(input.reporterWantsUpdate),
      };
    }
    case 'PUBLIC':
      return {
        ...none,
        reporterName: clean(input.reporterName),
        reporterContact: clean(input.reporterContact),
        reporterWantsUpdate: Boolean(input.reporterWantsUpdate) && Boolean(clean(input.reporterContact)),
      };
    case 'ANONYMOUS':
      return none;
  }
}

/** One line for lists and exports, e.g. "Family or representative: Sarah Jones (Daughter)". */
export function reporterSummary(r: {
  type: IncidentReporterType;
  name: string | null;
  relationship?: string | null;
  organisation?: string | null;
}): string {
  if (r.type === 'ANONYMOUS') return 'Anonymous';
  const extra = [r.relationship, r.organisation].filter(Boolean).join(', ');
  const who = r.name ? `${r.name}${extra ? ` (${extra})` : ''}` : 'Name not given';
  return r.type === 'STAFF' ? who : `${REPORTER_TYPE_LABEL[r.type]}: ${who}`;
}
