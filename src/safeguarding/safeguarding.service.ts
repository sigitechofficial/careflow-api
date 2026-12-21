import {
  BadRequestException,
  Injectable,
  NotFoundException, Optional } from '@nestjs/common';
import { NotificationsService } from '../notifications/notifications.service';
import { SAFEGUARDING_MISSED_VISIT_KIND } from '../notifications/notification-kinds';
import {
  AllocationStatus,
  AuditEventType,
  CqcNotificationStatus,
  EcmMissedClassification,
  IncidentPrivacyLevel,
  Prisma,
  SafeguardingCategory,
  SafeguardingReferralDecision,
  SafeguardingRisk,
  SafeguardingStatus,
  ScheduledJobStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { yearInTimeZone } from '../common/utils/uk-date-label.util';
import { loadOperationalTimeZone } from '../visit-tasks/visit-task-window.util';
import { auditSnapshot } from '../common/utils/audit-snapshot.util';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import {
  OrgScopeService,
  andWhereFragment,
  scheduledJobLocationIdsScope,
} from '../common/org-scope/org-scope.service';
import { MissedVisitDecisionDto } from './dto/missed-visit-decision.dto';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { CreateSafeguardingDto } from './dto/create-safeguarding.dto';
import { UpdateSafeguardingDto } from './dto/update-safeguarding.dto';
import { TransitionSafeguardingDto } from './dto/transition-safeguarding.dto';
import { SafeguardingNoteDto } from './dto/note-safeguarding.dto';
import { ListSafeguardingQueryDto } from './dto/list-safeguarding-query.dto';
import {
  nextSafeguardingStatus,
  safeguardingActionLabel,
} from './safeguarding-workflow.util';
import {
  safeguardingCategoryForIncident,
  safeguardingRiskForSeverity,
} from './safeguarding-from-incident.util';
import { CarePolicyService } from '../care-policies/care-policy.service';

/** SG-1: event on a case when an incident is linked to it. */
const INCIDENT_LINKED_EVENT = 'Incident linked';

const incidentCasePrefix = (reference: string) => `From incident ${reference}`;
/** I-7: what a case says about an incident its readers may not be able to open. */
const confidentialCaseDescription = (reference: string) =>
  `${incidentCasePrefix(reference)}. The incident is confidential: the details are on its record, for people who can open it.`;

const INCIDENT_FOR_CASE_SELECT = {
  id: true,
  referenceNumber: true,
  description: true,
  severity: true,
  privacyLevel: true,
  occurredAt: true,
  locationId: true,
  primaryServiceUserId: true,
  safeguardingCaseId: true,
  deletedAt: true,
  category: { select: { key: true, label: true } },
  subtype: { select: { key: true, label: true } },
} satisfies Prisma.IncidentSelect;

type Tx = Prisma.TransactionClient;
type EventRow = Prisma.SafeguardingEventGetPayload<object>;
type CaseRow = Prisma.SafeguardingCaseGetPayload<{ include: { events: true } }>;
type PlainRow = Prisma.SafeguardingCaseGetPayload<object>;
type NameMaps = {
  users: Map<string, string | null>;
  serviceUsers: Map<string, string | null>;
  locations: Map<string, string>;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const dayStart = (d: Date) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());

function fullName(p: { firstName?: string | null; lastName?: string | null }): string | null {
  const n = [p.firstName, p.lastName].filter(Boolean).join(' ').trim();
  return n || null;
}

export type SafeguardingCheck = { key: string; label: string; ok: boolean | null };

/**
 * What CQC looks for in a safeguarding record, checked from the case itself.
 * `ok: null` means the check does not apply to this case.
 */
export function safeguardingChecks(row: PlainRow, now = new Date()): SafeguardingCheck[] {
  const closed = row.status === SafeguardingStatus.CLOSED;
  const laMade = row.laReferral === SafeguardingReferralDecision.MADE;
  const cqcMade = row.cqcNotified === SafeguardingReferralDecision.MADE;
  return [
    {
      key: 'logged',
      label: 'Logged with the person, date, category and who raised it',
      ok: !!((row.aboutServiceUserId || row.personDescription) && row.raisedAt && row.category && row.raisedByRole),
    },
    { key: 'laDecision', label: 'Local Authority referral decision recorded', ok: row.laReferral !== SafeguardingReferralDecision.PENDING },
    {
      key: 'laPrompt',
      label: 'Referral made promptly (same or next day)',
      ok: laMade ? !!row.laReferredAt && dayStart(row.laReferredAt) - dayStart(row.raisedAt) <= DAY_MS : null,
    },
    { key: 'laRef', label: 'LA reference number recorded', ok: laMade ? !!row.laReference : null },
    { key: 'cqcDecision', label: 'CQC notification decision recorded', ok: row.cqcNotified !== SafeguardingReferralDecision.PENDING },
    { key: 'cqcRef', label: 'CQC reference number recorded', ok: cqcMade ? !!row.cqcReference : null },
    { key: 'lead', label: 'Case lead allocated', ok: !!row.leadUserId },
    { key: 'safety', label: 'Immediate safety recorded', ok: !!(row.personSafe && (row.safetyMeasures || row.immediateAction)) },
    { key: 'voice', label: 'Voice of the person recorded (wishes and capacity)', ok: !!(row.personWants && row.capacity) },
    {
      key: 'review',
      label: 'Review date set and not passed',
      ok: closed ? null : !!row.reviewDate && dayStart(row.reviewDate) >= dayStart(now),
    },
    { key: 'closure', label: 'Closure outcome and lessons learned recorded', ok: closed ? !!(row.outcome && row.lessonsLearned) : null },
  ];
}

export function checkScore(checks: SafeguardingCheck[]) {
  const applicable = checks.filter(c => c.ok !== null);
  const passed = applicable.filter(c => c.ok).length;
  return { passed, of: applicable.length, pct: applicable.length ? Math.round((passed / applicable.length) * 100) : null };
}

export type SafeguardingAlert = { text: string; tone: 'bad' | 'warn' };

/** What needs attention on a case now (shown on the list and the case). */
export function safeguardingAlerts(row: PlainRow, now = new Date()): SafeguardingAlert[] {
  const out: SafeguardingAlert[] = [];
  if (row.status === SafeguardingStatus.CLOSED) {
    if (!row.lessonsLearned) out.push({ text: 'Closed without lessons learned', tone: 'warn' });
    return out;
  }
  if (row.laReferral === SafeguardingReferralDecision.PENDING) {
    out.push({ text: 'Local Authority referral decision pending', tone: 'bad' });
  }
  if (row.cqcNotified === SafeguardingReferralDecision.PENDING) {
    out.push({ text: 'CQC notification decision pending', tone: 'bad' });
  }
  if (!row.leadUserId) out.push({ text: 'No case lead allocated', tone: 'warn' });
  if (!row.reviewDate) out.push({ text: 'No review date set', tone: 'warn' });
  else if (dayStart(row.reviewDate) < dayStart(now)) out.push({ text: 'Review date has passed', tone: 'warn' });
  return out;
}

/** What the missed-visit review list (and a case raised from a visit) shows about the visit. */
const MISSED_VISIT_JOB_SELECT = {
  id: true,
  status: true,
  jobName: true,
  priority: true,
  scheduledStartDateTime: true,
  scheduledEndDateTime: true,
  estimatedDurationMinutes: true,
  address: true,
  postcode: true,
  metadata: true,
  ecmEvaluation: { select: { missedClassification: true } },
  serviceUserId: true,
  serviceUser: {
    select: {
      firstName: true,
      lastName: true,
      preferredName: true,
      serviceUserNumber: true,
      location: { select: { name: true } },
    },
  },
  allocations: {
    where: {
      deletedAt: null,
      isActive: true,
      status: { notIn: [AllocationStatus.CANCELLED, AllocationStatus.UNALLOCATED] },
    },
    orderBy: { isLeadCarer: 'desc' },
    select: {
      isLeadCarer: true,
      employee: { select: { personalDetail: { select: { firstName: true, lastName: true } } } },
    },
  },
} satisfies Prisma.ScheduledJobSelect;

/** A carer who still holds the visit (not taken off it). */
export const HOLDS_VISIT_WHERE = {
  deletedAt: null,
  isActive: true,
  status: { notIn: [AllocationStatus.CANCELLED, AllocationStatus.UNALLOCATED] },
} satisfies Prisma.JobAllocationWhereInput;

type MissedVisitJobRow = Prisma.ScheduledJobGetPayload<{ select: typeof MISSED_VISIT_JOB_SELECT }>;

function mapMissedVisitJob(j: MissedVisitJobRow) {
  const meta = jobMeta(j.metadata);
  const su = j.serviceUser;
  const start = j.scheduledStartDateTime;
  const end = j.scheduledEndDateTime;
  return {
    scheduledJobId: j.id,
    serviceUserId: j.serviceUserId,
    serviceUserName: su ? fullName({ firstName: su.preferredName || su.firstName, lastName: su.lastName }) : null,
    serviceUserNumber: su?.serviceUserNumber ?? null,
    branchName: su?.location?.name ?? null,
    visitName: j.jobName || null,
    priority: j.priority,
    scheduledStart: start.toISOString(),
    scheduledEnd: end ? end.toISOString() : null,
    durationMinutes:
      j.estimatedDurationMinutes ?? (end ? Math.round((end.getTime() - start.getTime()) / 60_000) : null),
    address:
      (j.address && j.postcode && j.address.includes(j.postcode)
        ? j.address
        : [j.address, j.postcode].filter(Boolean).join(', ')) || null,
    carers: j.allocations.map(a => ({
      name: fullName(a.employee?.personalDetail ?? {}) ?? 'Unnamed carer',
      isLead: a.isLeadCarer,
    })),
    source: missedVisitSource(j.status, j.ecmEvaluation?.missedClassification, j.allocations.length),
    reason: typeof meta.missedReasonLabel === 'string' ? meta.missedReasonLabel : null,
    reasonNotes: typeof meta.missedReasonNotes === 'string' ? meta.missedReasonNotes : null,
  };
}

/** The visit a case was raised from, read from its "Raised from missed visit" timeline note. */
function sourceVisitId(events: Array<{ action: string; note: string | null }>): string | null {
  const ev = events.find(e => e.action === MISSED_VISIT_EVENT);
  return ev?.note?.match(VISIT_REF_PATTERN)?.[1] ?? null;
}

function mapEvent(row: EventRow, names: NameMaps) {
  return {
    id: row.id,
    action: row.action,
    // The visit id is kept in the stored note (it links the case to the visit); the case page shows the visit instead.
    note: row.action === MISSED_VISIT_EVENT && row.note ? row.note.replace(VISIT_REF_PATTERN, '').trim() : row.note,
    userId: row.userId,
    userName: row.userId ? names.users.get(row.userId) ?? null : null,
    at: row.at.toISOString(),
  };
}

function mapCase(row: CaseRow | PlainRow, names: NameMaps) {
  const events = 'events' in row && Array.isArray(row.events) ? row.events : [];
  const checks = safeguardingChecks(row);
  return {
    id: row.id,
    referenceNumber: row.referenceNumber,
    status: row.status,
    category: row.category,
    riskLevel: row.riskLevel,
    aboutServiceUserId: row.aboutServiceUserId,
    serviceUserName: row.aboutServiceUserId ? names.serviceUsers.get(row.aboutServiceUserId) ?? null : null,
    personDescription: row.personDescription,
    locationId: row.locationId,
    locationName: row.locationId ? names.locations.get(row.locationId) ?? null : null,
    handlerEmployeeId: row.handlerEmployeeId,
    leadUserId: row.leadUserId,
    leadName: row.leadUserId ? names.users.get(row.leadUserId) ?? null : null,
    raisedByRole: row.raisedByRole,
    raisedAt: row.raisedAt.toISOString(),
    description: row.description,
    immediateAction: row.immediateAction,
    laReferral: row.laReferral,
    laReference: row.laReference,
    laReferredAt: row.laReferredAt?.toISOString() ?? null,
    cqcNotified: row.cqcNotified,
    cqcReference: row.cqcReference,
    outcome: row.outcome,
    lessonsLearned: row.lessonsLearned,
    closedAt: row.closedAt?.toISOString() ?? null,
    reviewDate: row.reviewDate?.toISOString() ?? null,
    reviewOverdue:
      row.status !== SafeguardingStatus.CLOSED && !!row.reviewDate && dayStart(row.reviewDate) < dayStart(new Date()),
    reportedToManagerAt: row.reportedToManagerAt?.toISOString() ?? null,
    personSafe: row.personSafe,
    safetyMeasures: row.safetyMeasures,
    personWords: row.personWords,
    evidence: row.evidence,
    personWants: row.personWants,
    capacity: row.capacity,
    agencies: row.agencies,
    agenciesOther: row.agenciesOther,
    meetingHeld: row.meetingHeld,
    meetingDate: row.meetingDate?.toISOString() ?? null,
    protectionPlan: row.protectionPlan,
    checks,
    checkScore: checkScore(checks),
    alerts: safeguardingAlerts(row),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    events: [...events]
      .sort((a, b) => a.at.getTime() - b.at.getTime())
      .map(e => mapEvent(e, names)),
  };
}

/** Plain-text fields copied as-is from the DTO (empty string clears). */
const CQC_NOT_REQUIRED_EVENT = 'CQC notification decided not required';
/** Timeline action on a concern raised from a missed visit. */
const MISSED_VISIT_EVENT = 'Raised from missed visit';
/** "Visit ID: <uuid>" line in that event's note. */
const VISIT_REF_PATTERN = /\n?Visit ID: ([0-9a-f-]{36})/i;
/** How far back missed visits are offered for a safeguarding decision. */
const MISSED_VISIT_LOOKBACK_DAYS = 30;
/** How far back visits whose time passed without a check-in are offered (unconfirmed, so kept short). */
const OVERDUE_VISIT_LOOKBACK_DAYS = 7;
/** Rota statuses of a visit that was never started, completed, missed or cancelled. */
const NOT_DELIVERED_STATUSES: ScheduledJobStatus[] = [
  ScheduledJobStatus.UNALLOCATED,
  ScheduledJobStatus.ALLOCATED,
  ScheduledJobStatus.NEEDS_ATTENTION,
];

/**
 * Visits that belong on the missed-visit review list (any branch): marked missed or ECM-confirmed missed in
 * the last MISSED_VISIT_LOOKBACK_DAYS, or never started/closed with the time passed and no check-in in the
 * last OVERDUE_VISIT_LOOKBACK_DAYS. Whether a decision was made is in metadata, so callers filter that.
 */
export function missedVisitReviewWhere(now: Date): Prisma.ScheduledJobWhereInput {
  return {
    deletedAt: null,
    isActive: true,
    scheduledStartDateTime: { gte: new Date(now.getTime() - MISSED_VISIT_LOOKBACK_DAYS * 86_400_000) },
    OR: [
      { status: ScheduledJobStatus.MISSED },
      { ecmEvaluation: { missedClassification: EcmMissedClassification.CONFIRMED_MISSED } },
      {
        status: { in: NOT_DELIVERED_STATUSES },
        scheduledStartDateTime: { gte: new Date(now.getTime() - OVERDUE_VISIT_LOOKBACK_DAYS * 86_400_000) },
        AND: [
          {
            OR: [
              { scheduledEndDateTime: { lt: now } },
              { scheduledEndDateTime: null, scheduledStartDateTime: { lt: now } },
            ],
          },
          // No check-in recorded (no ECM evaluation yet, or one without a check-in).
          { OR: [{ ecmEvaluation: { is: null } }, { ecmEvaluation: { is: { actualCheckInAt: null } } }] },
        ],
      },
    ],
  };
}

export type MissedVisitSource = 'MARKED_MISSED' | 'ECM_CONFIRMED' | 'NOT_ALLOCATED' | 'NOT_CHECKED_IN';

/**
 * Why a visit is on the missed-visit review list. With no carer allocated nobody could check in, so the
 * visit was not covered: that is a different problem from a carer who did not check in (SG-4).
 */
export function missedVisitSource(
  status: ScheduledJobStatus,
  ecm: EcmMissedClassification | null | undefined,
  carerCount: number,
): MissedVisitSource {
  if (status === ScheduledJobStatus.MISSED) return 'MARKED_MISSED';
  if (ecm === EcmMissedClassification.CONFIRMED_MISSED) return 'ECM_CONFIRMED';
  if (carerCount === 0) return 'NOT_ALLOCATED';
  return 'NOT_CHECKED_IN';
}

export function jobMeta(metadata: Prisma.JsonValue | null): Record<string, unknown> {
  return metadata && typeof metadata === 'object' && !Array.isArray(metadata)
    ? (metadata as Record<string, unknown>)
    : {};
}

const TEXT_FIELDS = [
  'personDescription',
  'raisedByRole',
  'immediateAction',
  'laReference',
  'cqcReference',
  'outcome',
  'lessonsLearned',
  'personSafe',
  'safetyMeasures',
  'personWords',
  'evidence',
  'personWants',
  'capacity',
  'agenciesOther',
  'meetingHeld',
  'protectionPlan',
] as const;

/** Which timeline label a changed field belongs to. */
const FIELD_GROUP: Record<string, string> = {
  category: 'Concern',
  description: 'Concern',
  personDescription: 'Concern',
  raisedByRole: 'Concern',
  aboutServiceUserId: 'Concern',
  immediateAction: 'Immediate safety',
  reportedToManagerAt: 'Immediate safety',
  personSafe: 'Immediate safety',
  safetyMeasures: 'Immediate safety',
  riskLevel: 'Risk & referrals',
  laReferral: 'Risk & referrals',
  laReference: 'Risk & referrals',
  laReferredAt: 'Risk & referrals',
  cqcNotified: 'Risk & referrals',
  cqcReference: 'Risk & referrals',
  agencies: 'Multi-agency',
  agenciesOther: 'Multi-agency',
  meetingHeld: 'Multi-agency',
  meetingDate: 'Multi-agency',
  protectionPlan: 'Multi-agency',
  personWords: 'Voice of the person',
  evidence: 'Voice of the person',
  personWants: 'Voice of the person',
  capacity: 'Voice of the person',
  outcome: 'Outcome',
  lessonsLearned: 'Outcome',
  locationId: 'Branch',
};

@Injectable()
export class SafeguardingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
    private readonly orgScope: OrgScopeService,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly carePolicies?: CarePolicyService,
  ) {}

  /**
   * SG-2: what must be filled in to raise a concern (Settings › Care policies › "Required fields
   * when raising a safeguarding concern"). What the concern is is always required.
   */
  async raiseRequirements(): Promise<{
    data: {
      rule: string;
      person: boolean;
      category: boolean;
      riskLevel: boolean;
    };
  }> {
    const rule = this.carePolicies
      ? await this.carePolicies.value<string>('SAFEGUARDING_RAISE_REQUIRED')
      : 'PERSON_CATEGORY_RISK';
    return {
      data: {
        rule,
        person: rule === 'PERSON_CATEGORY_RISK',
        category: rule !== 'DESCRIPTION_ONLY',
        riskLevel: rule !== 'DESCRIPTION_ONLY',
      },
    };
  }

  /** SG-2: refuse a concern missing a field the setting requires (office wording). */
  private async assertRaiseRequirements(input: {
    category?: SafeguardingCategory | null;
    riskLevel?: SafeguardingRisk | null;
    hasPerson: boolean;
  }): Promise<void> {
    const { data: req } = await this.raiseRequirements();
    const missing = [
      req.person && !input.hasPerson
        ? 'who the concern is about (a name or initials, or link a service user)'
        : null,
      req.category && !input.category ? 'the category' : null,
      req.riskLevel && !input.riskLevel ? 'the risk level' : null,
    ].filter((x): x is string => Boolean(x));
    if (missing.length) {
      throw new BadRequestException(
        `To raise a safeguarding concern, add ${missing.join(', ')}.`,
      );
    }
  }

  /* ─── helpers ───────────────────────────────────────────────────────── */

  private parseDate(value: string | null | undefined): Date | null | undefined {
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) throw new BadRequestException('Invalid date');
    return d;
  }

  /**
   * Cases the actor may see: their branches' cases plus any they recorded themselves
   * (so a concern raised without a branch is never lost to its author). Company-wide users see all,
   * optionally narrowed by the header branch.
   */
  private scopeWhere(actor: RequestUser, requestedLocationId?: string): Prisma.SafeguardingCaseWhereInput {
    const scope = this.orgScope.fromRequestUser(actor);
    const ids = this.orgScope.resolveListLocationIds(scope, requestedLocationId);
    const where: Prisma.SafeguardingCaseWhereInput = { deletedAt: null };
    if (!ids) return where;
    if (scope.locationIds === null) {
      andWhereFragment(where, { locationId: { in: ids } });
      return where;
    }
    andWhereFragment(where, {
      OR: [...(ids.length ? [{ locationId: { in: ids } }] : []), { recordedById: actor.id }],
    });
    return where;
  }

  /**
   * A CQC decision must match what happened: "made" only once a CQC notification linked to the case
   * has been submitted (submitting one sets it on the case), and "not required" only with a reason.
   * Returns the reason to keep on the case timeline, or null.
   */
  private async assertCqcDecision(
    caseId: string | null,
    decision: SafeguardingReferralDecision,
    reason: string | undefined,
  ): Promise<string | null> {
    if (decision === SafeguardingReferralDecision.MADE) {
      const submitted = caseId
        ? await this.prisma.cqcNotification.findFirst({
            where: {
              safeguardingCaseId: caseId,
              status: { in: [CqcNotificationStatus.SUBMITTED, CqcNotificationStatus.ACKNOWLEDGED] },
            },
            select: { id: true },
          })
        : null;
      if (!submitted) {
        throw new BadRequestException(
          'Record the notification in CQC notifications, linked to this case, and mark it submitted. The case then shows CQC notified.',
        );
      }
    }
    if (decision === SafeguardingReferralDecision.NOT_REQUIRED) {
      const why = reason?.trim() ?? '';
      if (why.length < 3) {
        throw new BadRequestException('Give the reason CQC does not need to be notified');
      }
      return why;
    }
    return null;
  }

  private async getInScope(actor: RequestUser, id: string, tx: Tx = this.prisma) {
    const row = await tx.safeguardingCase.findFirst({ where: { ...this.scopeWhere(actor), id } });
    if (!row) throw new NotFoundException('Safeguarding case not found');
    return row;
  }

  /** The service user must be in the actor's scope; returns their branch. */
  private async serviceUserBranch(actor: RequestUser, serviceUserId: string): Promise<string | null> {
    const su = await this.prisma.serviceUser.findFirst({
      where: { id: serviceUserId, deletedAt: null },
      select: { id: true, locationId: true },
    });
    if (!su) throw new NotFoundException('Service user not found');
    await this.orgScope.assertServiceUserInScope(this.orgScope.fromRequestUser(actor), serviceUserId);
    return su.locationId;
  }

  /** Validate a requested branch; default to the actor's only branch when none is given. */
  private resolveLocationId(actor: RequestUser, requested: string | null | undefined): string | null | undefined {
    const scope = this.orgScope.fromRequestUser(actor);
    if (requested) {
      this.orgScope.assertLocationAccess(scope, requested);
      return requested;
    }
    if (requested === undefined && scope.locationIds?.length === 1) return scope.locationIds[0];
    return requested;
  }

  private async assertLead(leadUserId: string | null | undefined) {
    if (!leadUserId) return;
    const u = await this.prisma.user.findFirst({ where: { id: leadUserId, deletedAt: null }, select: { id: true } });
    if (!u) throw new BadRequestException('Case lead not found');
  }

  private async nameMaps(rows: Array<CaseRow | PlainRow>): Promise<NameMaps> {
    const userIds = new Set<string>();
    const suIds = new Set<string>();
    const locIds = new Set<string>();
    for (const r of rows) {
      if (r.leadUserId) userIds.add(r.leadUserId);
      if (r.aboutServiceUserId) suIds.add(r.aboutServiceUserId);
      if (r.locationId) locIds.add(r.locationId);
      if ('events' in r && Array.isArray(r.events)) r.events.forEach(e => e.userId && userIds.add(e.userId));
    }
    const [users, sus, locs] = await Promise.all([
      userIds.size
        ? this.prisma.user.findMany({ where: { id: { in: [...userIds] } }, select: { id: true, firstName: true, lastName: true } })
        : [],
      suIds.size
        ? this.prisma.serviceUser.findMany({
            where: { id: { in: [...suIds] } },
            select: { id: true, firstName: true, lastName: true, preferredName: true },
          })
        : [],
      locIds.size ? this.prisma.location.findMany({ where: { id: { in: [...locIds] } }, select: { id: true, name: true } }) : [],
    ]);
    return {
      users: new Map((users ?? []).map(u => [u.id, fullName(u)])),
      serviceUsers: new Map(
        (sus ?? []).map(s => [s.id, fullName({ firstName: s.preferredName || s.firstName, lastName: s.lastName })]),
      ),
      locations: new Map((locs ?? []).map(l => [l.id, l.name])),
    };
  }

  private async present(rows: Array<CaseRow | PlainRow>) {
    const names = await this.nameMaps(rows);
    return rows.map(r => mapCase(r, names));
  }

  private async presentOne(row: CaseRow | PlainRow) {
    const [data] = await this.present([row]);
    return data;
  }

  /* ─── reads ─────────────────────────────────────────────────────────── */

  async list(actor: RequestUser, query: ListSafeguardingQueryDto) {
    const where = this.scopeWhere(actor, query.locationId);
    andWhereFragment(where, {
      ...(query.status ? { status: query.status } : {}),
      ...(query.category ? { category: query.category } : {}),
      ...(query.riskLevel ? { riskLevel: query.riskLevel } : {}),
      ...(query.aboutServiceUserId ? { aboutServiceUserId: query.aboutServiceUserId } : {}),
    });
    const search = query.search?.trim();
    if (search) {
      const contains = { contains: search, mode: 'insensitive' as const };
      andWhereFragment(where, {
        OR: [
          { referenceNumber: contains },
          { personDescription: contains },
          { description: contains },
          { laReference: contains },
        ],
      });
    }
    const rows = await this.prisma.safeguardingCase.findMany({ where, orderBy: { createdAt: 'desc' } });
    return { data: await this.present(rows) };
  }

  /** Counts, attention list and records-audit score for the list page and dashboards. */
  async summary(actor: RequestUser, locationId?: string) {
    const rows = await this.prisma.safeguardingCase.findMany({
      where: this.scopeWhere(actor, locationId),
      orderBy: { raisedAt: 'desc' },
    });
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const byStatus: Record<string, number> = {};
    const byRisk: Record<string, number> = {};
    let open = 0;
    let highRisk = 0;
    let laPending = 0;
    let cqcPending = 0;
    let reviewsOverdue = 0;
    let noLead = 0;
    let newThisMonth = 0;
    let passed = 0;
    let of = 0;
    const alerts: Array<
      SafeguardingAlert & {
        caseId: string;
        referenceNumber: string;
        personName: string | null;
        status: SafeguardingStatus;
        riskLevel: SafeguardingRisk;
        raisedAt: string;
      }
    > = [];
    const names = await this.nameMaps(rows.filter(r => safeguardingAlerts(r, now).length > 0));

    for (const r of rows) {
      byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
      byRisk[r.riskLevel] = (byRisk[r.riskLevel] ?? 0) + 1;
      if (r.raisedAt >= monthStart) newThisMonth++;
      const score = checkScore(safeguardingChecks(r, now));
      passed += score.passed;
      of += score.of;
      for (const a of safeguardingAlerts(r, now)) {
        alerts.push({
          ...a,
          caseId: r.id,
          referenceNumber: r.referenceNumber,
          personName:
            (r.aboutServiceUserId ? names.serviceUsers.get(r.aboutServiceUserId) : null) ?? r.personDescription ?? null,
          status: r.status,
          riskLevel: r.riskLevel,
          raisedAt: r.raisedAt.toISOString(),
        });
      }
      if (r.status === SafeguardingStatus.CLOSED) continue;
      open++;
      if (r.riskLevel === SafeguardingRisk.HIGH) highRisk++;
      if (r.laReferral === SafeguardingReferralDecision.PENDING) laPending++;
      if (r.cqcNotified === SafeguardingReferralDecision.PENDING) cqcPending++;
      if (!r.leadUserId) noLead++;
      if (r.reviewDate && dayStart(r.reviewDate) < dayStart(now)) reviewsOverdue++;
    }
    alerts.sort((a, b) => (a.tone === b.tone ? 0 : a.tone === 'bad' ? -1 : 1));

    return {
      data: {
        total: rows.length,
        open,
        byStatus,
        byRisk,
        highRisk,
        laPending,
        cqcPending,
        reviewsOverdue,
        noLead,
        newThisMonth,
        auditPct: of ? Math.round((passed / of) * 100) : null,
        alerts,
      },
    };
  }

  async getById(actor: RequestUser, id: string) {
    const row = await this.prisma.safeguardingCase.findFirst({
      where: { ...this.scopeWhere(actor), id },
      include: { events: true },
    });
    if (!row) throw new NotFoundException('Safeguarding case not found');
    const jobId = sourceVisitId(row.events);
    const job = jobId
      ? await this.prisma.scheduledJob.findFirst({ where: { id: jobId }, select: MISSED_VISIT_JOB_SELECT })
      : null;
    // SG-1: the incidents this case was opened from or linked to.
    const incidents = await this.prisma.incident.findMany({
      where: { safeguardingCaseId: row.id, deletedAt: null },
      orderBy: { occurredAt: 'asc' },
      select: {
        id: true,
        referenceNumber: true,
        status: true,
        occurredAt: true,
      },
    });
    return {
      data: {
        ...(await this.presentOne(row)),
        sourceVisit: job ? mapMissedVisitJob(job) : null,
        incidents,
      },
    };
  }

  /** Office users who can lead a case (same pool as CRM owners). */
  async leads() {
    const users = await this.prisma.user.findMany({
      where: { deletedAt: null, isActive: true, userRoles: { some: {} } },
      select: { id: true, firstName: true, lastName: true, email: true },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    });
    return { data: users.map(u => ({ id: u.id, name: fullName(u) || u.email })) };
  }

  /* ─── writes ────────────────────────────────────────────────────────── */

  async create(actor: RequestUser, dto: CreateSafeguardingDto, meta?: RequestAuditMeta) {
    const userId = actor.id;
    const suBranch = dto.aboutServiceUserId ? await this.serviceUserBranch(actor, dto.aboutServiceUserId) : undefined;
    const locationId = dto.locationId
      ? this.resolveLocationId(actor, dto.locationId)
      : suBranch ?? this.resolveLocationId(actor, undefined) ?? null;
    await this.assertLead(dto.leadUserId);
    const raisedAt = this.parseDate(dto.raisedAt) ?? new Date();
    const cqcNotified = dto.cqcNotified ?? SafeguardingReferralDecision.PENDING;
    const cqcDecisionNote = await this.assertCqcDecision(null, cqcNotified, dto.cqcDecisionReason);
    await this.assertRaiseRequirements({
      category: dto.category,
      riskLevel: dto.riskLevel,
      hasPerson: Boolean(
        dto.aboutServiceUserId || dto.personDescription?.trim(),
      ),
    });

    return this.prisma.$transaction(async tx => {
      // Reference numbers run per organisation year, not the server's (RC17).
      const year = yearInTimeZone(new Date(), await loadOperationalTimeZone(this.prisma));
      const seq = await tx.safeguardingNumberSequence.upsert({
        where: { year },
        create: { year, lastValue: 1 },
        update: { lastValue: { increment: 1 } },
      });
      const referenceNumber = `SG-${year}-${String(seq.lastValue).padStart(4, '0')}`;

      const created = await tx.safeguardingCase.create({
        data: {
          referenceNumber,
          category: dto.category ?? SafeguardingCategory.OTHER,
          riskLevel: dto.riskLevel ?? 'MEDIUM',
          aboutServiceUserId: dto.aboutServiceUserId ?? null,
          personDescription: dto.personDescription ?? null,
          locationId: locationId ?? null,
          handlerEmployeeId: dto.handlerEmployeeId ?? null,
          leadUserId: dto.leadUserId ?? null,
          raisedByRole: dto.raisedByRole ?? null,
          raisedAt,
          description: dto.description,
          immediateAction: dto.immediateAction ?? null,
          reviewDate: this.parseDate(dto.reviewDate) ?? null,
          laReferral: dto.laReferral ?? SafeguardingReferralDecision.PENDING,
          cqcNotified,
          recordedById: userId,
          events: {
            create: [
              { action: 'Concern raised', userId },
              ...(cqcDecisionNote ? [{ action: CQC_NOT_REQUIRED_EVENT, note: cqcDecisionNote, userId }] : []),
            ],
          },
        },
        include: { events: true },
      });

      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.SAFEGUARDING,
        action: AuditAction.SAFEGUARDING_RAISED,
        eventType: AuditEventType.CREATE,
        recordType: 'SafeguardingCase',
        recordId: created.id,
        description: `Safeguarding concern ${referenceNumber} raised`,
        newValues: auditSnapshot({ referenceNumber, category: created.category, riskLevel: created.riskLevel }),
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });

      return { message: 'Safeguarding concern raised', data: await this.presentOne(created) };
    });
  }

  /* ─── incidents (SG-1) ────────────────────────────────────────────────── */

  /**
   * Open a Safeguarding register case for an incident and link them (one case per incident: an
   * incident already linked returns its case). The case takes the incident's person, branch,
   * description, severity (as risk) and safeguarding type (as category). `userId` null: opened
   * automatically (Settings › Care policies › INCIDENT_SAFEGUARDING_CASE "Automatically").
   */
  async openFromIncident(
    incidentId: string,
    userId: string | null,
    meta?: RequestAuditMeta,
  ): Promise<{ id: string; referenceNumber: string; created: boolean }> {
    const incident = await this.prisma.incident.findFirst({
      where: { id: incidentId, deletedAt: null },
      select: INCIDENT_FOR_CASE_SELECT,
    });
    if (!incident) throw new NotFoundException('Incident not found');
    if (incident.safeguardingCaseId) {
      const existing = await this.prisma.safeguardingCase.findFirst({
        where: { id: incident.safeguardingCaseId, deletedAt: null },
        select: { id: true, referenceNumber: true },
      });
      if (existing) return { ...existing, created: false };
    }
    const timeZone = await loadOperationalTimeZone(this.prisma);
    const what = [incident.category?.label, incident.subtype?.label]
      .filter(Boolean)
      .join(' — ');
    // The register is read by more people than a confidential incident (I-7): the case points to it.
    const description =
      incident.privacyLevel === IncidentPrivacyLevel.NORMAL
        ? `${incidentCasePrefix(incident.referenceNumber)}${what ? ` (${what})` : ''}: ${incident.description}`
        : confidentialCaseDescription(incident.referenceNumber);
    const linkNote = `Incident ${incident.referenceNumber}${userId ? '' : ' (opened automatically)'}`;

    return this.prisma.$transaction(async (tx) => {
      // Re-checked inside the transaction: two saves of one incident open one case.
      const locked = await tx.incident.findFirst({
        where: { id: incidentId },
        select: { safeguardingCaseId: true },
      });
      if (locked?.safeguardingCaseId) {
        const existing = await tx.safeguardingCase.findFirst({
          where: { id: locked.safeguardingCaseId, deletedAt: null },
          select: { id: true, referenceNumber: true },
        });
        if (existing) return { ...existing, created: false };
      }
      const year = yearInTimeZone(new Date(), timeZone);
      const seq = await tx.safeguardingNumberSequence.upsert({
        where: { year },
        create: { year, lastValue: 1 },
        update: { lastValue: { increment: 1 } },
      });
      const referenceNumber = `SG-${year}-${String(seq.lastValue).padStart(4, '0')}`;
      const created = await tx.safeguardingCase.create({
        data: {
          referenceNumber,
          category: safeguardingCategoryForIncident({
            categoryKey: incident.category?.key,
            subtypeKey: incident.subtype?.key,
          }),
          riskLevel: safeguardingRiskForSeverity(incident.severity),
          aboutServiceUserId: incident.primaryServiceUserId ?? null,
          locationId: incident.locationId ?? null,
          raisedByRole: 'Incident',
          raisedAt: incident.occurredAt ?? new Date(),
          description,
          recordedById: userId,
          events: {
            create: [
              { action: 'Concern raised', userId },
              { action: INCIDENT_LINKED_EVENT, note: linkNote, userId },
            ],
          },
        },
        select: {
          id: true,
          referenceNumber: true,
          category: true,
          riskLevel: true,
        },
      });
      await tx.incident.update({
        where: { id: incidentId },
        data: { safeguardingCaseId: created.id },
      });
      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.SAFEGUARDING,
        action: AuditAction.SAFEGUARDING_RAISED,
        eventType: AuditEventType.CREATE,
        recordType: 'SafeguardingCase',
        recordId: created.id,
        description: `Safeguarding concern ${referenceNumber} raised from incident ${incident.referenceNumber}`,
        newValues: auditSnapshot({
          referenceNumber,
          category: created.category,
          riskLevel: created.riskLevel,
          incidentId,
        }),
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });
      return { id: created.id, referenceNumber, created: true };
    });
  }

  /**
   * I-7: an incident became confidential after its case was opened. The text copied from it is
   * replaced by a pointer. `hidden` false: the office wrote the case text itself, so it is left alone.
   */
  async hideConfidentialIncidentText(
    incidentId: string,
  ): Promise<{ referenceNumber: string; hidden: boolean } | null> {
    const incident = await this.prisma.incident.findFirst({
      where: { id: incidentId, deletedAt: null },
      select: INCIDENT_FOR_CASE_SELECT,
    });
    if (!incident?.safeguardingCaseId || incident.privacyLevel === IncidentPrivacyLevel.NORMAL) {
      return null;
    }
    const kase = await this.prisma.safeguardingCase.findFirst({
      where: { id: incident.safeguardingCaseId, deletedAt: null },
      select: { id: true, referenceNumber: true, description: true },
    });
    if (!kase) return null;
    const pointer = confidentialCaseDescription(incident.referenceNumber);
    if (kase.description === pointer) {
      return { referenceNumber: kase.referenceNumber, hidden: true };
    }
    const copied =
      kase.description.startsWith(incidentCasePrefix(incident.referenceNumber)) &&
      kase.description.endsWith(incident.description);
    if (!copied) return { referenceNumber: kase.referenceNumber, hidden: false };
    await this.prisma.safeguardingCase.update({
      where: { id: kase.id },
      data: {
        description: pointer,
        events: {
          create: [
            {
              action: 'Incident details hidden',
              note: `Incident ${incident.referenceNumber} is now confidential`,
            },
          ],
        },
      },
    });
    return { referenceNumber: kase.referenceNumber, hidden: true };
  }

  /** SG-1: link an incident to a case already on the register (in the user's branches, not closed). */
  async linkIncident(
    actor: RequestUser,
    incidentId: string,
    caseId: string,
    meta?: RequestAuditMeta,
  ): Promise<{ id: string; referenceNumber: string }> {
    const incident = await this.prisma.incident.findFirst({
      where: { id: incidentId, deletedAt: null },
      select: { id: true, referenceNumber: true, safeguardingCaseId: true },
    });
    if (!incident) throw new NotFoundException('Incident not found');
    const target = await this.getInScope(actor, caseId);
    if (target.status === SafeguardingStatus.CLOSED) {
      throw new BadRequestException(
        `${target.referenceNumber} is closed. Choose an open case or open a new one.`,
      );
    }
    if (incident.safeguardingCaseId === target.id) {
      return { id: target.id, referenceNumber: target.referenceNumber };
    }
    if (incident.safeguardingCaseId) {
      throw new BadRequestException(
        'This incident is already linked to another safeguarding case.',
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.incident.update({
        where: { id: incidentId },
        data: { safeguardingCaseId: target.id },
      });
      await tx.safeguardingEvent.create({
        data: {
          caseId: target.id,
          action: INCIDENT_LINKED_EVENT,
          note: `Incident ${incident.referenceNumber}`,
          userId: actor.id,
        },
      });
      await this.audit.logAudit({
        tx,
        userId: actor.id,
        module: AuditModule.SAFEGUARDING,
        action: AuditAction.SAFEGUARDING_UPDATED,
        eventType: AuditEventType.UPDATE,
        recordType: 'SafeguardingCase',
        recordId: target.id,
        description: `Incident ${incident.referenceNumber} linked to ${target.referenceNumber}`,
        newValues: auditSnapshot({ incidentId }),
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });
    });
    return { id: target.id, referenceNumber: target.referenceNumber };
  }

  /** SG-1: open cases about this person (or in this branch) an incident can be linked to. */
  async openCasesForIncident(actor: RequestUser, incidentId: string) {
    const incident = await this.prisma.incident.findFirst({
      where: { id: incidentId, deletedAt: null },
      select: { primaryServiceUserId: true },
    });
    if (!incident) throw new NotFoundException('Incident not found');
    const rows = await this.prisma.safeguardingCase.findMany({
      where: {
        ...this.scopeWhere(actor),
        status: { not: SafeguardingStatus.CLOSED },
        ...(incident.primaryServiceUserId
          ? { aboutServiceUserId: incident.primaryServiceUserId }
          : {}),
      },
      orderBy: { raisedAt: 'desc' },
      take: 50,
      select: {
        id: true,
        referenceNumber: true,
        category: true,
        status: true,
        raisedAt: true,
      },
    });
    return { data: rows };
  }

  /* ─── missed visits awaiting a safeguarding decision ─────────────────── */

  /**
   * Missed visits (marked missed, or confirmed missed by ECM) in the last
   * MISSED_VISIT_LOOKBACK_DAYS, plus visits whose time passed with no check-in and that were never
   * started or closed (last OVERDUE_VISIT_LOOKBACK_DAYS), that nobody has decided on yet (branch-scoped).
   */
  async listMissedVisits(actor: RequestUser, locationId?: string) {
    const scope = this.orgScope.fromRequestUser(actor);
    const where = missedVisitReviewWhere(new Date());
    andWhereFragment(where, this.orgScope.scheduledJobScopeWhere(scope));
    if (locationId) {
      this.orgScope.assertLocationAccess(scope, locationId);
      andWhereFragment(where, scheduledJobLocationIdsScope([locationId]));
    }

    const jobs = await this.prisma.scheduledJob.findMany({
      where,
      orderBy: { scheduledStartDateTime: 'desc' },
      take: 200,
      select: MISSED_VISIT_JOB_SELECT,
    });

    const data = jobs
      .filter(j => !jobMeta(j.metadata).safeguardingDecision)
      .map(mapMissedVisitJob);
    return { data };
  }

  /** The safeguarding decision recorded on a visit (for the visit page), or null when none was made. */
  async getMissedVisitDecision(actor: RequestUser, scheduledJobId: string) {
    await this.orgScope.assertScheduledJobInScope(this.orgScope.fromRequestUser(actor), scheduledJobId);
    const job = await this.prisma.scheduledJob.findFirst({
      where: { id: scheduledJobId, deletedAt: null },
      select: { metadata: true },
    });
    if (!job) throw new NotFoundException('Visit not found');
    const m = jobMeta(job.metadata);
    if (m.safeguardingDecision !== 'RAISED' && m.safeguardingDecision !== 'NOT_REQUIRED') return { data: null };

    const caseId = typeof m.safeguardingCaseId === 'string' ? m.safeguardingCaseId : null;
    const decidedById = typeof m.safeguardingDecidedById === 'string' ? m.safeguardingDecidedById : null;
    const [kase, user] = await Promise.all([
      caseId
        ? this.prisma.safeguardingCase.findFirst({
            where: { id: caseId, deletedAt: null },
            select: { id: true, referenceNumber: true, status: true },
          })
        : null,
      decidedById
        ? this.prisma.user.findFirst({ where: { id: decidedById }, select: { firstName: true, lastName: true } })
        : null,
    ]);
    return {
      data: {
        decision: m.safeguardingDecision,
        caseId: kase?.id ?? null,
        referenceNumber: kase?.referenceNumber ?? null,
        caseStatus: kase?.status ?? null,
        note: typeof m.safeguardingDecisionNote === 'string' ? m.safeguardingDecisionNote : null,
        decidedAt: typeof m.safeguardingDecidedAt === 'string' ? m.safeguardingDecidedAt : null,
        decidedByName: user ? fullName(user) : null,
      },
    };
  }

  /** Raise a concern for a missed visit, or record that none is needed. */
  async decideMissedVisit(
    actor: RequestUser,
    scheduledJobId: string,
    dto: MissedVisitDecisionDto,
    meta?: RequestAuditMeta,
  ) {
    await this.orgScope.assertScheduledJobInScope(this.orgScope.fromRequestUser(actor), scheduledJobId);
    const job = await this.prisma.scheduledJob.findFirst({
      where: { id: scheduledJobId, deletedAt: null },
      select: {
        id: true,
        status: true,
        serviceUserId: true,
        scheduledStartDateTime: true,
        metadata: true,
        ecmEvaluation: { select: { missedClassification: true } },
        _count: { select: { allocations: { where: HOLDS_VISIT_WHERE } } },
      },
    });
    if (!job) throw new NotFoundException('Visit not found');
    const source = missedVisitSource(job.status, job.ecmEvaluation?.missedClassification, job._count.allocations);
    const jm = jobMeta(job.metadata);
    if (jm.safeguardingDecision) throw new BadRequestException('A decision has already been recorded for this visit');

    let caseId: string | null = null;
    if (dto.decision === 'RAISE') {
      // SG-2: the person is the visit's service user; category and risk come from the confirm form.
      await this.assertRaiseRequirements({
        category: dto.category,
        riskLevel: dto.riskLevel,
        hasPerson: true,
      });
      const raised = await this.raiseForMissedVisit({
        category: dto.category ?? SafeguardingCategory.NEGLECT,
        riskLevel: dto.riskLevel ?? SafeguardingRisk.MEDIUM,
        note: dto.note?.trim() || null,
        scheduledJobId,
        serviceUserId: job.serviceUserId,
        scheduledStart: job.scheduledStartDateTime,
        reasonLabel:
          typeof jm.missedReasonLabel === 'string'
            ? jm.missedReasonLabel
            : source === 'NOT_CHECKED_IN'
              ? 'Visit time passed with no check-in'
              : source === 'NOT_ALLOCATED'
                ? 'No carer was allocated, so the visit was not covered'
                : null,
        reasonNotes: typeof jm.missedReasonNotes === 'string' ? jm.missedReasonNotes : null,
        userId: actor.id,
      });
      caseId = raised.id;
    }

    const note = dto.note?.trim() || null;
    await this.prisma.scheduledJob.update({
      where: { id: scheduledJobId },
      data: {
        metadata: {
          ...jm,
          safeguardingDecision: dto.decision === 'RAISE' ? 'RAISED' : 'NOT_REQUIRED',
          safeguardingCaseId: caseId,
          safeguardingDecisionNote: note,
          safeguardingDecidedById: actor.id,
          safeguardingDecidedAt: new Date().toISOString(),
        } as Prisma.InputJsonValue,
      },
    });

    // The "decision needed" alert is answered: it is resolved for every safeguarding manager.
    await this.notifications
      ?.resolve({
        subjectType: 'ScheduledJob',
        subjectId: scheduledJobId,
        kinds: [SAFEGUARDING_MISSED_VISIT_KIND],
        reason: dto.decision === 'RAISE' ? 'Safeguarding concern raised' : 'Reviewed: no safeguarding concern needed',
        resolvedById: actor.id,
      })
      .catch(() => 0);

    if (dto.decision === 'NOT_REQUIRED') {
      await this.audit.logAudit({
        userId: actor.id,
        module: AuditModule.SAFEGUARDING,
        action: AuditAction.SAFEGUARDING_UPDATED,
        eventType: AuditEventType.UPDATE,
        recordType: 'ScheduledJob',
        recordId: scheduledJobId,
        description: 'Missed visit reviewed: no safeguarding concern needed',
        newValues: auditSnapshot({ safeguardingDecision: 'NOT_REQUIRED', note }),
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });
    }

    return {
      message: dto.decision === 'RAISE' ? 'Safeguarding concern raised' : 'Marked as not a safeguarding concern',
      data: { scheduledJobId, decision: dto.decision, caseId },
    };
  }

  /**
   * Raise a safeguarding concern for a missed visit (one concern per visit; an existing one is returned).
   * The person's branch is used; the case starts as RAISED / NEGLECT for the team to triage.
   */
  private async raiseForMissedVisit(input: {
    category: SafeguardingCategory;
    riskLevel: SafeguardingRisk;
    note: string | null;
    scheduledJobId: string;
    serviceUserId: string;
    scheduledStart: Date;
    reasonLabel: string | null;
    reasonNotes: string | null;
    userId: string | null;
  }): Promise<{ id: string }> {
    const visitRef = `Visit ID: ${input.scheduledJobId}`;
    const already = await this.prisma.safeguardingEvent.findFirst({
      where: { action: MISSED_VISIT_EVENT, note: { contains: visitRef }, case: { deletedAt: null } },
      select: { caseId: true },
    });
    if (already) return { id: already.caseId };

    const su = await this.prisma.serviceUser.findFirst({
      where: { id: input.serviceUserId, deletedAt: null },
      select: { locationId: true },
    });
    if (!su) throw new NotFoundException('Service user not found');

    // Visit time in the organisation's zone (RC17).
    const when = input.scheduledStart.toLocaleString('en-GB', {
      timeZone: await loadOperationalTimeZone(this.prisma),
      dateStyle: 'medium',
      timeStyle: 'short',
    });
    const reason = [input.reasonLabel, input.reasonNotes].filter(Boolean).join(' — ');
    const description = `Visit on ${when} was missed${reason ? ` (${reason})` : ''}. Check the person is safe and whether care needs were left unmet.${input.note ? `\n\nNote: ${input.note}` : ''}`;
    const userId = input.userId?.trim() || null;

    return this.prisma.$transaction(async tx => {
      // Reference numbers run per organisation year, not the server's (RC17).
      const year = yearInTimeZone(new Date(), await loadOperationalTimeZone(this.prisma));
      const seq = await tx.safeguardingNumberSequence.upsert({
        where: { year },
        create: { year, lastValue: 1 },
        update: { lastValue: { increment: 1 } },
      });
      const referenceNumber = `SG-${year}-${String(seq.lastValue).padStart(4, '0')}`;

      const created = await tx.safeguardingCase.create({
        data: {
          referenceNumber,
          category: input.category,
          riskLevel: input.riskLevel,
          aboutServiceUserId: input.serviceUserId,
          locationId: su.locationId ?? null,
          raisedByRole: 'Missed visit',
          raisedAt: new Date(),
          description,
          recordedById: userId,
          events: {
            create: [
              { action: 'Concern raised', userId },
              { action: MISSED_VISIT_EVENT, note: `${description}\n${visitRef}`, userId },
            ],
          },
        },
      });

      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.SAFEGUARDING,
        action: AuditAction.SAFEGUARDING_RAISED,
        eventType: AuditEventType.CREATE,
        recordType: 'SafeguardingCase',
        recordId: created.id,
        description: `Safeguarding concern ${referenceNumber} raised from a missed visit`,
        newValues: auditSnapshot({ referenceNumber, category: created.category, scheduledJobId: input.scheduledJobId }),
      });

      return created;
    });
  }

  async update(actor: RequestUser, id: string, dto: UpdateSafeguardingDto, meta?: RequestAuditMeta) {
    const userId = actor.id;
    const before = await this.getInScope(actor, id);
    const suBranch = dto.aboutServiceUserId ? await this.serviceUserBranch(actor, dto.aboutServiceUserId) : undefined;
    const locationId =
      dto.locationId === undefined ? undefined : this.resolveLocationId(actor, dto.locationId ?? null);
    if (dto.leadUserId !== undefined) await this.assertLead(dto.leadUserId);

    const data: Prisma.SafeguardingCaseUpdateInput = {};
    const changed = new Set<string>();
    const set = (key: string, value: unknown) => {
      (data as Record<string, unknown>)[key] = value;
      if (FIELD_GROUP[key]) changed.add(FIELD_GROUP[key]);
    };

    if (dto.category !== undefined) set('category', dto.category);
    if (dto.riskLevel !== undefined) set('riskLevel', dto.riskLevel);
    if (dto.description !== undefined) {
      if (!dto.description.trim()) throw new BadRequestException('A description is required');
      set('description', dto.description);
    }
    if (dto.laReferral !== undefined) set('laReferral', dto.laReferral);
    let cqcDecisionNote: string | null = null;
    if (dto.cqcNotified !== undefined) {
      // The form sends the decision on every save: check it only when it changes.
      if (dto.cqcNotified !== before.cqcNotified) {
        cqcDecisionNote = await this.assertCqcDecision(id, dto.cqcNotified, dto.cqcDecisionReason);
      }
      set('cqcNotified', dto.cqcNotified);
    }
    if (dto.handlerEmployeeId !== undefined) set('handlerEmployeeId', dto.handlerEmployeeId ?? null);
    for (const key of TEXT_FIELDS) {
      const v = (dto as Record<string, unknown>)[key];
      if (v !== undefined) set(key, typeof v === 'string' ? v.trim() || null : null);
    }
    if (dto.agencies !== undefined) {
      set('agencies', [...new Set(dto.agencies.map(a => a.trim()).filter(Boolean))]);
    }
    for (const key of ['laReferredAt', 'reportedToManagerAt', 'meetingDate'] as const) {
      const d = this.parseDate((dto as Record<string, string | null | undefined>)[key]);
      if (d !== undefined) set(key, d);
    }
    if (dto.aboutServiceUserId !== undefined) {
      set('aboutServiceUserId', dto.aboutServiceUserId ?? null);
      if (suBranch && locationId === undefined && !before.locationId) set('locationId', suBranch);
    }
    if (locationId !== undefined) set('locationId', locationId);

    const events: Prisma.SafeguardingEventCreateWithoutCaseInput[] = [];
    if (dto.leadUserId !== undefined && (dto.leadUserId ?? null) !== before.leadUserId) {
      data.leadUserId = dto.leadUserId ?? null;
      const lead = dto.leadUserId
        ? await this.prisma.user.findFirst({ where: { id: dto.leadUserId }, select: { firstName: true, lastName: true } })
        : null;
      events.push({ action: lead ? `Case lead: ${fullName(lead) ?? 'assigned'}` : 'Case lead removed', userId });
    }
    const reviewDate = this.parseDate(dto.reviewDate);
    if (reviewDate !== undefined && reviewDate?.getTime() !== before.reviewDate?.getTime()) {
      data.reviewDate = reviewDate;
      events.push({
        action: reviewDate ? `Review date set: ${reviewDate.toISOString().slice(0, 10)}` : 'Review date cleared',
        userId,
      });
    }
    if (cqcDecisionNote) events.push({ action: CQC_NOT_REQUIRED_EVENT, note: cqcDecisionNote, userId });
    if (changed.size) events.push({ action: 'Details updated', note: [...changed].join(', '), userId });

    return this.prisma.$transaction(async tx => {
      const updated = await tx.safeguardingCase.update({
        where: { id },
        data: { ...data, ...(events.length ? { events: { create: events } } : {}) },
        include: { events: true },
      });

      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.SAFEGUARDING,
        action: AuditAction.SAFEGUARDING_UPDATED,
        eventType: AuditEventType.UPDATE,
        recordType: 'SafeguardingCase',
        recordId: id,
        description: `Safeguarding concern ${updated.referenceNumber} updated`,
        metadata: { sections: [...changed], ...(cqcDecisionNote ? { cqcDecisionReason: cqcDecisionNote } : {}) },
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });

      return { message: 'Safeguarding concern updated', data: await this.presentOne(updated) };
    });
  }

  async transition(actor: RequestUser, id: string, dto: TransitionSafeguardingDto, meta?: RequestAuditMeta) {
    const userId = actor.id;
    return this.prisma.$transaction(async tx => {
      const before = await this.getInScope(actor, id, tx);

      const nextStatus = nextSafeguardingStatus(before.status, dto.action);
      if (!nextStatus) {
        throw new BadRequestException(`Cannot ${dto.action} a case that is ${before.status}`);
      }

      const data: Prisma.SafeguardingCaseUpdateInput = { status: nextStatus };

      if (dto.action === 'REFER') {
        data.laReferral = SafeguardingReferralDecision.MADE;
        if (!before.laReferredAt) data.laReferredAt = new Date();
      }

      if (dto.action === 'CLOSE') {
        const outcome = dto.outcome ?? before.outcome;
        if (!outcome) throw new BadRequestException('An outcome is required to close a case');
        if (
          before.laReferral === SafeguardingReferralDecision.PENDING ||
          before.cqcNotified === SafeguardingReferralDecision.PENDING
        ) {
          throw new BadRequestException(
            'Record the Local Authority and CQC referral decisions before closing',
          );
        }
        // An investigation that was started must be completed before the case closes.
        const investigation = await tx.safeguardingInvestigation.findUnique({
          where: { caseId: id },
          select: { investigationStatus: true },
        });
        if (investigation && investigation.investigationStatus !== 'COMPLETED') {
          throw new BadRequestException('Complete the investigation before closing the case');
        }
        data.outcome = outcome;
        if (dto.lessonsLearned !== undefined) data.lessonsLearned = dto.lessonsLearned;
        data.closedAt = new Date();
      }

      const label = safeguardingActionLabel(dto.action);
      const updated = await tx.safeguardingCase.update({
        where: { id },
        data: {
          ...data,
          events: { create: { action: label, note: dto.note ?? null, userId } },
        },
        include: { events: true },
      });

      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.SAFEGUARDING,
        action: AuditAction.SAFEGUARDING_STATUS_CHANGED,
        eventType: AuditEventType.UPDATE,
        recordType: 'SafeguardingCase',
        recordId: id,
        description: `Safeguarding concern ${updated.referenceNumber}: ${label}`,
        oldValues: auditSnapshot({ status: before.status }),
        newValues: auditSnapshot({ status: updated.status }),
        metadata: { action: dto.action },
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });

      return { message: `Case ${label.toLowerCase()}`, data: await this.presentOne(updated) };
    });
  }

  async addNote(actor: RequestUser, id: string, dto: SafeguardingNoteDto, meta?: RequestAuditMeta) {
    const userId = actor.id;
    return this.prisma.$transaction(async tx => {
      const existing = await this.getInScope(actor, id, tx);

      await tx.safeguardingEvent.create({
        data: { caseId: id, action: 'Note', note: dto.note, userId },
      });
      const updated = await tx.safeguardingCase.findFirstOrThrow({
        where: { id },
        include: { events: true },
      });

      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.SAFEGUARDING,
        action: AuditAction.SAFEGUARDING_NOTE_ADDED,
        eventType: AuditEventType.UPDATE,
        recordType: 'SafeguardingCase',
        recordId: id,
        description: `Note added to safeguarding concern ${existing.referenceNumber}`,
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });

      return { message: 'Note added', data: await this.presentOne(updated) };
    });
  }

  async remove(actor: RequestUser, id: string, meta?: RequestAuditMeta) {
    const userId = actor.id;
    return this.prisma.$transaction(async tx => {
      const before = await this.getInScope(actor, id, tx);

      await tx.safeguardingCase.update({
        where: { id },
        data: { deletedAt: new Date(), deletedById: userId, isActive: false },
      });

      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.SAFEGUARDING,
        action: AuditAction.SAFEGUARDING_DELETED,
        eventType: AuditEventType.DELETE,
        recordType: 'SafeguardingCase',
        recordId: id,
        description: `Safeguarding concern ${before.referenceNumber} deleted`,
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });

      return { message: 'Safeguarding concern deleted', data: { id } };
    });
  }
}
