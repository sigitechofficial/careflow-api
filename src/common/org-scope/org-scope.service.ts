import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { APPROVAL_KIND_INFO } from '../../approvals/approval-policy';
import type { RequestUser } from '../decorators/current-user.decorator';
import {
  isCompanyWideRoles,
  resolveScopeType,
  type OrgScope,
} from './org-scope.types';
import {
  BILLING_ORGANISATION_SCOPE_PERMISSION,
  ORGANISATION_CONFIGURATION_MESSAGE,
  PAYROLL_ORGANISATION_SCOPE_PERMISSION,
} from '../scope/organisation-scope-permissions';
import { bookedOnlyException } from '../../employee-app/carer-visible-people';

/** Reading or changing a record: organisation configuration is readable by every branch, changed only organisation-wide. */
export type RecordAccess = 'read' | 'write';

/**
 * Who owns a billing / pay configuration record (RP-40, RP-58): one person, one branch, one member of
 * staff, or the whole organisation.
 */
export type RecordOwner =
  | { kind: 'serviceUser'; id: string }
  | { kind: 'location'; id: string }
  | { kind: 'employee'; id: string }
  | { kind: 'organisation' };

/** Merge a Prisma where fragment into `where.AND` without clobbering existing filters. */
export function andWhereFragment(
  where: object,
  fragment: object | undefined,
): void {
  if (!fragment) return;
  const target = where as { AND?: unknown };
  const existing = target.AND;
  target.AND = [
    ...(Array.isArray(existing) ? existing : existing ? [existing] : []),
    fragment,
  ];
}

/**
 * Scope scheduled jobs by branch Location ids.
 * Prefer schedule-area location; fall back to service-user home location
 * (seed/migrated jobs often lack scheduleArea).
 */
export function scheduledJobLocationIdsScope(
  locationIds: string[],
): Prisma.ScheduledJobWhereInput {
  return {
    OR: [
      { scheduleArea: { locationId: { in: locationIds } } },
      { serviceUser: { locationId: { in: locationIds } } },
    ],
  };
}

@Injectable()
export class OrgScopeService {
  constructor(private readonly prisma: PrismaService) {}

  /** Build scope from an authenticated staff RequestUser (JWT context). */
  fromRequestUser(user: RequestUser): OrgScope {
    const roles = user.roles ?? [];
    const roleKeys = user.roleKeys ?? [];
    const scopeType = resolveScopeType(roleKeys);
    const platformWide = scopeType === 'platform';
    const companyWide = scopeType === 'company' || platformWide;
    return {
      platformWide,
      companyWide,
      locationIds: user.assignedLocationIds ?? null,
      scopeType,
      roles,
      roleKeys,
      permissions: user.permissions ?? [],
      userId: user.id,
      serviceUserIds: user.bookedServiceUserIds ?? null,
    };
  }

  /**
   * Office users whose new, not-yet-assigned staff a branch-limited view may see: anyone assigned to
   * one of these branches (UserLocation), plus the viewer themselves. A new starter with no branch
   * yet is visible to the office that added them, never to other branches.
   */
  async unassignedStaffCreatorIds(locationIds: string[], viewerUserId?: string | null): Promise<string[]> {
    const ids = new Set<string>();
    if (viewerUserId) ids.add(viewerUserId);
    if (locationIds.length) {
      const rows = await this.prisma.userLocation.findMany({
        where: { locationId: { in: locationIds } },
        select: { userId: true },
      });
      for (const row of rows) ids.add(row.userId);
    }
    return [...ids];
  }

  /**
   * Intersect a client-requested location filter with the user's scope.
   * Returns undefined when unrestricted and no client filter.
   * Returns [] when the intersection is empty (caller should short-circuit).
   */
  resolveListLocationIds(
    scope: OrgScope,
    requestedLocationId?: string | null,
    requestedLocationIds?: string[] | null,
  ): string[] | undefined {
    const requested = normalizeRequestedIds(requestedLocationId, requestedLocationIds);
    if (scope.locationIds === null) {
      return requested;
    }
    const allowed = new Set(scope.locationIds);
    if (!requested?.length) {
      return [...allowed];
    }
    return requested.filter((id) => allowed.has(id));
  }

  /**
   * An organisation-wide record or action: company-wide users, or a branch-limited user holding one of
   * `permissions` (e.g. `billing.scope.organisation`). Others get 403 (the record is not branch data, so
   * there is nothing to hide by answering 404).
   */
  assertOrganisationAccess(scope: OrgScope, permissions: string[], message?: string): void {
    if (scope.locationIds === null) return;
    if (permissions.some((p) => scope.permissions.includes(p))) return;
    throw new ForbiddenException(message ?? ORGANISATION_CONFIGURATION_MESSAGE);
  }

  /** True for company-wide users and holders of one of `permissions`. */
  hasOrganisationAccess(scope: OrgScope, permissions: string[]): boolean {
    return scope.locationIds === null || permissions.some((p) => scope.permissions.includes(p));
  }

  /**
   * Enforce a record owner: a person -> their branches (404 outside); a branch -> that branch (404
   * outside); a member of staff -> their branches (404); the organisation -> readable by everyone, and
   * changed only by company-wide users or holders of `organisationPermissions` (403).
   */
  async assertRecordOwnerInScope(
    scope: OrgScope,
    owner: RecordOwner,
    access: RecordAccess,
    organisationPermissions: string[],
  ): Promise<void> {
    if (scope.locationIds === null) return;
    switch (owner.kind) {
      case 'serviceUser':
        return this.assertServiceUserInScope(scope, owner.id);
      case 'location':
        return this.assertLocationAccess(scope, owner.id);
      case 'employee':
        return this.assertEmployeeInScope(scope, owner.id);
      case 'organisation':
        if (access === 'read') return;
        return this.assertOrganisationAccess(scope, organisationPermissions);
    }
  }

  /**
   * RP-58: a funder is either an organisation payer (council, NHS...: organisation configuration) or the
   * private payer account of one person (`privateClientServiceUserId`: that person's personal data).
   */
  async funderOwner(funderId: string): Promise<RecordOwner> {
    const funder = await this.prisma.funder.findFirst({
      where: { id: funderId, deletedAt: null },
      select: { privateClientServiceUserId: true },
    });
    if (!funder) throw new NotFoundException('Funder not found');
    return funder.privateClientServiceUserId
      ? { kind: 'serviceUser', id: funder.privateClientServiceUserId }
      : { kind: 'organisation' };
  }

  /** RP-58: a private payer account -> its person's branches (404); an organisation funder -> organisation rule. */
  async assertFunderInScope(scope: OrgScope, funderId: string, access: RecordAccess): Promise<void> {
    if (scope.locationIds === null) return;
    const owner = await this.funderOwner(funderId);
    await this.assertRecordOwnerInScope(scope, owner, access, [BILLING_ORGANISATION_SCOPE_PERMISSION]);
  }

  /**
   * RP-40: who a charge card belongs to, from what it is attached to. A card for one person, one of
   * their funding lines or their private payer account is that person's; a branch card is the branch's;
   * organisation default, organisation-funder, care-package, service-type and household cards price
   * people in every branch, so they are organisation configuration.
   */
  async chargeCardAssignmentOwner(assignment: {
    assignmentLevel: string;
    assignmentTargetId: string | null;
  }): Promise<RecordOwner> {
    const target = assignment.assignmentTargetId;
    switch (assignment.assignmentLevel) {
      case 'SERVICE_USER':
        return target ? { kind: 'serviceUser', id: target } : { kind: 'organisation' };
      case 'FUNDING_CONTRACT': {
        if (!target) return { kind: 'organisation' };
        const line = await this.prisma.serviceUserFunding.findFirst({
          where: { id: target },
          select: { serviceUserId: true },
        });
        if (!line) throw new NotFoundException('Funding line not found');
        return { kind: 'serviceUser', id: line.serviceUserId };
      }
      case 'FUNDER':
        return target ? this.funderOwner(target) : { kind: 'organisation' };
      case 'BRANCH_REGION':
        return target ? { kind: 'location', id: target } : { kind: 'organisation' };
      default:
        return { kind: 'organisation' };
    }
  }

  async assertChargeCardInScope(scope: OrgScope, chargeCardId: string, access: RecordAccess): Promise<void> {
    if (scope.locationIds === null) return;
    const card = await this.prisma.chargeCard.findFirst({
      where: { id: chargeCardId, deletedAt: null },
      select: { assignmentLevel: true, assignmentTargetId: true },
    });
    if (!card) throw new NotFoundException('Charge card not found');
    const owner = await this.chargeCardAssignmentOwner(card);
    await this.assertRecordOwnerInScope(scope, owner, access, [BILLING_ORGANISATION_SCOPE_PERMISSION]);
  }

  /** The charge-card owner a create or re-attach would give the card (checked as a write). */
  async assertChargeCardAssignmentInScope(
    scope: OrgScope,
    assignment: { assignmentLevel: string; assignmentTargetId: string | null },
  ): Promise<void> {
    if (scope.locationIds === null) return;
    const owner = await this.chargeCardAssignmentOwner(assignment);
    await this.assertRecordOwnerInScope(scope, owner, 'write', [BILLING_ORGANISATION_SCOPE_PERMISSION]);
  }

  /**
   * RP-40: who a pay card belongs to. An individual worker's card is that worker's; a branch card the
   * branch's; role, employment-type, worker-type, client/funder and organisation default cards pay
   * carers in every branch, so they are organisation pay configuration (`payroll.scope.organisation`).
   */
  payCardAssignmentOwner(assignment: { assignmentLevel: string; assignmentTargetId: string | null }): RecordOwner {
    const target = assignment.assignmentTargetId;
    if (assignment.assignmentLevel === 'INDIVIDUAL' && target) return { kind: 'employee', id: target };
    if (assignment.assignmentLevel === 'BRANCH' && target) return { kind: 'location', id: target };
    return { kind: 'organisation' };
  }

  async assertPayCardInScope(scope: OrgScope, payCardId: string, access: RecordAccess): Promise<void> {
    if (scope.locationIds === null) return;
    const card = await this.prisma.payCard.findFirst({
      where: { id: payCardId, deletedAt: null },
      select: { assignmentLevel: true, assignmentTargetId: true },
    });
    if (!card) throw new NotFoundException('Pay card not found');
    await this.assertRecordOwnerInScope(scope, this.payCardAssignmentOwner(card), access, [
      PAYROLL_ORGANISATION_SCOPE_PERMISSION,
    ]);
  }

  async assertPayCardAssignmentInScope(
    scope: OrgScope,
    assignment: { assignmentLevel: string; assignmentTargetId: string | null },
  ): Promise<void> {
    if (scope.locationIds === null) return;
    await this.assertRecordOwnerInScope(scope, this.payCardAssignmentOwner(assignment), 'write', [
      PAYROLL_ORGANISATION_SCOPE_PERMISSION,
    ]);
  }

  /** A carer's funder-specific pay card assignment: scoped through the carer. */
  async assertEmployeeFunderPayAssignmentInScope(scope: OrgScope, assignmentId: string): Promise<void> {
    if (scope.locationIds === null) return;
    const row = await this.prisma.employeeFunderPayAssignment.findFirst({
      where: { id: assignmentId, deletedAt: null },
      select: { employeeId: true },
    });
    if (!row) throw new NotFoundException('Pay card assignment not found');
    await this.assertEmployeeInScope(scope, row.employeeId);
  }

  /** Throws NotFoundException when location is outside scope (IDOR-safe). */
  assertLocationAccess(scope: OrgScope, locationId: string | null | undefined): void {
    if (!locationId) return;
    if (scope.locationIds === null) return;
    if (!scope.locationIds.includes(locationId)) {
      throw new NotFoundException('Resource not found');
    }
  }

  /** True when any of the location ids intersect the user's scope. */
  locationsInScope(scope: OrgScope, locationIds: Array<string | null | undefined>): boolean {
    if (scope.locationIds === null) return true;
    const allowed = new Set(scope.locationIds);
    return locationIds.some((id) => id != null && allowed.has(id));
  }

  async assertEmployeeInScope(scope: OrgScope, employeeId: string): Promise<void> {
    if (scope.locationIds === null) return;

    const employee = await this.prisma.employee.findFirst({
      where: { id: employeeId, deletedAt: null },
      select: {
        createdById: true,
        employment: {
          select: {
            locationId: true,
            baseLocationId: true,
            accessAllZones: true,
            floorLocations: { select: { locationId: true } },
          },
        },
      },
    });
    if (!employee) {
      throw new NotFoundException('Employee not found');
    }
    const employment = employee.employment;

    // Not assigned to any branch yet (new starter): visible to the office that added them.
    const unassigned =
      !employment ||
      (!employment.accessAllZones &&
        !employment.locationId &&
        !employment.baseLocationId &&
        employment.floorLocations.length === 0);
    if (unassigned) {
      const creatorId = employee.createdById;
      if (creatorId) {
        const allowedCreators = await this.unassignedStaffCreatorIds(scope.locationIds, scope.userId);
        if (allowedCreators.includes(creatorId)) return;
      }
      throw new NotFoundException('Employee not found');
    }

    if (employment.accessAllZones) {
      throw new NotFoundException('Employee not found');
    }

    const ids = [
      employment.locationId,
      employment.baseLocationId,
      ...employment.floorLocations.map((f) => f.locationId),
    ];
    if (!this.locationsInScope(scope, ids)) {
      throw new NotFoundException('Employee not found');
    }
  }

  /**
   * The service-user filter for a cross-person list (review queues, analytics). `null` is an
   * organisation-level system caller (set-up checklist, reminder jobs) and is not filtered; a signed-in
   * user is limited to people in their branches (home or assignment); no branches = nobody.
   */
  serviceUserAudienceWhere(actor: RequestUser | null): Prisma.ServiceUserWhereInput | undefined {
    if (actor === null) return undefined;
    return this.serviceUserScopeWhere(this.fromRequestUser(actor)) as Prisma.ServiceUserWhereInput | undefined;
  }

  /** A body map record by id: scoped through its service user. */
  async assertBodyMapRecordInScope(scope: OrgScope, recordId: string): Promise<void> {
    if (scope.locationIds === null) return;
    const row = await this.prisma.bodyMapRecord.findFirst({ where: { id: recordId }, select: { serviceUserId: true } });
    if (!row) throw new NotFoundException('Body map record not found');
    await this.assertServiceUserInScope(scope, row.serviceUserId);
  }

  /** A body map marker by id: scoped through its record's service user. */
  async assertBodyMapMarkerInScope(scope: OrgScope, markerId: string): Promise<void> {
    if (scope.locationIds === null) return;
    const row = await this.prisma.bodyMapMarker.findFirst({
      where: { id: markerId },
      select: { bodyMapRecord: { select: { serviceUserId: true } } },
    });
    if (!row) throw new NotFoundException('Body map marker not found');
    await this.assertServiceUserInScope(scope, row.bodyMapRecord.serviceUserId);
  }

  /** A staff document (EmployeeDocument, incl. HR documents) by id: scoped through its employee. */
  async assertEmployeeDocumentInScope(scope: OrgScope, documentId: string): Promise<void> {
    if (scope.locationIds === null) return;
    const doc = await this.prisma.employeeDocument.findFirst({
      where: { id: documentId, deletedAt: null },
      select: { employeeId: true },
    });
    if (!doc) throw new NotFoundException('Document not found');
    await this.assertEmployeeInScope(scope, doc.employeeId);
  }

  /**
   * RP-37: an approval request follows its record: a person's request -> that person's branches; a
   * branch's (e.g. a quote) -> that branch (404 outside); an organisation-wide one (invoice run, rate,
   * credit note) -> company-wide users or holders of the kind's organisation permission (403).
   */
  async assertApprovalRequestInScope(scope: OrgScope, requestId: string): Promise<void> {
    const request = await this.prisma.approvalRequest.findUnique({
      where: { id: requestId },
      select: { kind: true, locationId: true, serviceUserId: true },
    });
    if (!request) throw new NotFoundException('Approval request not found');
    if (scope.locationIds === null) return;
    if (request.serviceUserId) return this.assertServiceUserInScope(scope, request.serviceUserId);
    if (request.locationId) return this.assertLocationAccess(scope, request.locationId);
    const permission = APPROVAL_KIND_INFO[request.kind].organisationPermission;
    this.assertOrganisationAccess(
      scope,
      permission ? [permission] : [],
      'This approval covers every branch. Your access is limited to your own branches.',
    );
  }

  async assertServiceUserInScope(
    scope: OrgScope,
    serviceUserId: string,
  ): Promise<void> {
    // SET-2: a carer limited to the people they are booked to visit.
    if (scope.serviceUserIds && !scope.serviceUserIds.includes(serviceUserId))
      throw bookedOnlyException();
    if (scope.locationIds === null) return;

    const su = await this.prisma.serviceUser.findFirst({
      where: { id: serviceUserId, deletedAt: null },
      select: {
        locationId: true,
        assignments: {
          where: { deletedAt: null },
          select: { locationId: true },
        },
      },
    });
    if (!su) throw new NotFoundException('Service user not found');

    const ids = [su.locationId, ...su.assignments.map((a) => a.locationId)];
    if (!this.locationsInScope(scope, ids)) {
      throw new NotFoundException('Service user not found');
    }
  }

  /**
   * Prisma fragment for CRM enquiries in scope. A branch-limited user sees their branches' enquiries
   * plus the ones they recorded themselves (an enquiry taken before a branch is chosen stays with the
   * person who took it). `locationIds` narrows a company-wide user to a header branch.
   */
  enquiryScopeWhere(scope: OrgScope, locationIds?: string[]): Prisma.EnquiryWhereInput | undefined {
    if (scope.locationIds === null) {
      return locationIds ? { locationId: { in: locationIds } } : undefined;
    }
    const ids = locationIds ?? scope.locationIds;
    const or: Prisma.EnquiryWhereInput[] = [];
    if (ids.length) or.push({ locationId: { in: ids } });
    if (scope.userId) or.push({ recordedById: scope.userId });
    return or.length ? { OR: or } : { id: { in: [] } };
  }

  /** Throws NotFoundException when the enquiry does not exist or is outside scope (IDOR-safe). */
  async assertEnquiryInScope(scope: OrgScope, enquiryId: string): Promise<void> {
    const fragment = this.enquiryScopeWhere(scope);
    const row = await this.prisma.enquiry.findFirst({
      where: { id: enquiryId, deletedAt: null, ...(fragment ? { AND: [fragment] } : {}) },
      select: { id: true },
    });
    if (!row) throw new NotFoundException('Enquiry not found');
  }

  /**
   * Prisma fragment for referral inbox emails in scope (RP-02). An email belongs to the branch it was
   * placed in (`locationId`, from the postcode or chosen by staff) or, until it is placed, to its
   * mailbox's default branch. An email with neither is visible only to company-wide users.
   */
  referralEmailScopeWhere(scope: OrgScope): Prisma.ReferralEmailWhereInput | undefined {
    if (scope.locationIds === null) return undefined;
    if (scope.locationIds.length === 0) return { id: { in: [] } };
    const ids = scope.locationIds;
    return {
      OR: [
        { locationId: { in: ids } },
        { locationId: null, mailbox: { defaultLocationId: { in: ids } } },
      ],
    };
  }

  /** Throws NotFoundException when the referral email does not exist or is outside scope (IDOR-safe). */
  async assertReferralEmailInScope(scope: OrgScope, emailId: string): Promise<void> {
    const fragment = this.referralEmailScopeWhere(scope);
    const row = await this.prisma.referralEmail.findFirst({
      where: { id: emailId, ...(fragment ? { AND: [fragment] } : {}) },
      select: { id: true },
    });
    if (!row) throw new NotFoundException('Referral email not found');
  }

  /**
   * A service user area (round) as a target: its branch is the area's schedule-area branch.
   * Throws NotFoundException when the area does not exist or its branch is outside scope.
   */
  async assertServiceUserAreaInScope(scope: OrgScope, serviceUserAreaId: string | null | undefined): Promise<void> {
    if (!serviceUserAreaId || scope.locationIds === null) return;
    const area = await this.prisma.serviceUserArea.findFirst({
      where: { id: serviceUserAreaId, deletedAt: null },
      select: { scheduleArea: { select: { locationId: true } } },
    });
    const locationId = area?.scheduleArea?.locationId;
    if (!locationId || !scope.locationIds.includes(locationId)) {
      throw new NotFoundException('Service user area not found');
    }
  }

  async assertScheduleAreaInScope(scope: OrgScope, scheduleAreaId: string): Promise<void> {
    if (scope.locationIds === null) return;
    const area = await this.prisma.scheduleArea.findFirst({
      where: { id: scheduleAreaId, deletedAt: null },
      select: { locationId: true },
    });
    if (!area) throw new NotFoundException('Schedule area not found');
    if (!area.locationId || !scope.locationIds.includes(area.locationId)) {
      throw new NotFoundException('Schedule area not found');
    }
  }

  async assertScheduledJobInScope(scope: OrgScope, jobId: string): Promise<void> {
    if (scope.locationIds === null) return;
    const job = await this.prisma.scheduledJob.findFirst({
      where: { id: jobId, deletedAt: null },
      select: {
        scheduleArea: { select: { locationId: true } },
        serviceUser: { select: { locationId: true } },
      },
    });
    if (!job) throw new NotFoundException('Scheduled job not found');
    const ids = [job.scheduleArea?.locationId, job.serviceUser?.locationId];
    if (!this.locationsInScope(scope, ids)) {
      throw new NotFoundException('Scheduled job not found');
    }
  }

  async assertScheduleRunInScope(scope: OrgScope, runId: string): Promise<void> {
    if (scope.locationIds === null) return;
    const run = await this.prisma.scheduleRun.findFirst({
      where: { id: runId, deletedAt: null },
      select: {
        scheduleArea: { select: { locationId: true } },
      },
    });
    if (!run) throw new NotFoundException('Schedule run not found');
    // Runs without an area are company-only (legacy); branch users cannot access.
    if (!run.scheduleArea?.locationId) {
      throw new NotFoundException('Schedule run not found');
    }
    this.assertLocationAccess(scope, run.scheduleArea.locationId);
  }

  async assertScheduledVisitInScope(scope: OrgScope, visitId: string): Promise<void> {
    if (scope.locationIds === null) return;
    const visit = await this.prisma.scheduledVisit.findFirst({
      where: { id: visitId, deletedAt: null },
      select: {
        serviceUser: { select: { locationId: true } },
        scheduledJob: {
          select: {
            scheduleArea: { select: { locationId: true } },
            serviceUser: { select: { locationId: true } },
          },
        },
      },
    });
    if (!visit) throw new NotFoundException('Scheduled visit not found');
    const ids = [
      visit.scheduledJob?.scheduleArea?.locationId,
      visit.scheduledJob?.serviceUser?.locationId,
      visit.serviceUser?.locationId,
    ];
    if (!this.locationsInScope(scope, ids)) {
      throw new NotFoundException('Scheduled visit not found');
    }
  }

  async assertJobAllocationInScope(scope: OrgScope, allocationId: string): Promise<void> {
    if (scope.locationIds === null) return;
    const row = await this.prisma.jobAllocation.findFirst({
      where: { id: allocationId, deletedAt: null },
      select: { scheduledJobId: true },
    });
    if (!row) throw new NotFoundException('Job allocation not found');
    await this.assertScheduledJobInScope(scope, row.scheduledJobId);
  }

  /**
   * Prisma fragment for employees whose employment locations intersect scope.
   * When unrestricted, returns undefined (no extra filter).
   */
  employeeEmploymentScopeWhere(
    scope: OrgScope,
  ): { employment: { is: object } } | { id: { in: [] } } | undefined {
    if (scope.locationIds === null) return undefined;
    if (scope.locationIds.length === 0) return { id: { in: [] } };
    const ids = scope.locationIds;
    return {
      employment: {
        is: {
          accessAllZones: false,
          OR: [
            { locationId: { in: ids } },
            { baseLocationId: { in: ids } },
            { floorLocations: { some: { locationId: { in: ids } } } },
          ],
        },
      },
    };
  }

  /** Prisma fragment for service users in scope. */
  serviceUserScopeWhere(
    scope: OrgScope,
  ): Prisma.ServiceUserWhereInput | { id: { in: [] } } | undefined {
    const branch = this.serviceUserBranchWhere(scope);
    // SET-2: a carer limited to the people they are booked to visit.
    if (!scope.serviceUserIds) return branch;
    const only: Prisma.ServiceUserWhereInput = {
      id: { in: scope.serviceUserIds },
    };
    return branch ? { AND: [branch, only] } : only;
  }

  private serviceUserBranchWhere(
    scope: OrgScope,
  ): Prisma.ServiceUserWhereInput | { id: { in: [] } } | undefined {
    if (scope.locationIds === null) return undefined;
    if (scope.locationIds.length === 0) return { id: { in: [] } };
    const ids = scope.locationIds;
    return {
      OR: [
        { locationId: { in: ids } },
        { assignments: { some: { deletedAt: null, locationId: { in: ids } } } },
      ],
    };
  }

  scheduledJobScopeWhere(
    scope: OrgScope,
  ): Prisma.ScheduledJobWhereInput | { id: { in: [] } } | undefined {
    if (scope.locationIds === null) return undefined;
    if (scope.locationIds.length === 0) return { id: { in: [] } };
    return scheduledJobLocationIdsScope(scope.locationIds);
  }

  scheduleAreaScopeWhere(
    scope: OrgScope,
  ): Prisma.ScheduleAreaWhereInput | { id: { in: [] } } | undefined {
    if (scope.locationIds === null) return undefined;
    if (scope.locationIds.length === 0) return { id: { in: [] } };
    return { locationId: { in: scope.locationIds } };
  }

  scheduleRunScopeWhere(
    scope: OrgScope,
  ): Prisma.ScheduleRunWhereInput | { id: { in: [] } } | undefined {
    if (scope.locationIds === null) return undefined;
    if (scope.locationIds.length === 0) return { id: { in: [] } };
    return { scheduleArea: { locationId: { in: scope.locationIds } } };
  }

  jobAllocationScopeWhere(
    scope: OrgScope,
  ): Prisma.JobAllocationWhereInput | { id: { in: [] } } | undefined {
    const jobWhere = this.scheduledJobScopeWhere(scope);
    if (!jobWhere) return undefined;
    if ('id' in jobWhere) {
      return { id: { in: [] } };
    }
    return { scheduledJob: jobWhere };
  }

  scheduledVisitScopeWhere(
    scope: OrgScope,
  ): Prisma.ScheduledVisitWhereInput | { id: { in: [] } } | undefined {
    if (scope.locationIds === null) return undefined;
    if (scope.locationIds.length === 0) return { id: { in: [] } };
    const ids = scope.locationIds;
    return {
      OR: [
        { serviceUser: { locationId: { in: ids } } },
        {
          scheduledJob: {
            OR: [
              { scheduleArea: { locationId: { in: ids } } },
              { serviceUser: { locationId: { in: ids } } },
            ],
          },
        },
      ],
    };
  }

  /**
   * Incidents: direct locationId and/or primary service user's branch.
   * No Prisma relation on Incident→ServiceUser (cross-schema id only), so SU
   * home-branch matching uses a preliminary id lookup when needed.
   */
  async incidentScopeWhere(
    scope: OrgScope,
  ): Promise<Prisma.IncidentWhereInput | { id: { in: [] } } | undefined> {
    if (scope.locationIds === null) return undefined;
    if (scope.locationIds.length === 0) return { id: { in: [] } };
    const ids = scope.locationIds;
    const serviceUsers = await this.prisma.serviceUser.findMany({
      where: { deletedAt: null, locationId: { in: ids } },
      select: { id: true },
    });
    const suIds = serviceUsers.map((s) => s.id);
    return {
      OR: [
        { locationId: { in: ids } },
        ...(suIds.length
            ? [
                { primaryServiceUserId: { in: suIds } },
                { involvedServiceUserIds: { hasSome: suIds } },
              ]
            : []),
      ],
    };
  }

  async assertIncidentInScope(scope: OrgScope, incidentId: string): Promise<void> {
    if (scope.locationIds === null) return;
    const incident = await this.prisma.incident.findFirst({
      where: { id: incidentId, deletedAt: null },
      select: {
        locationId: true,
        primaryServiceUserId: true,
        involvedServiceUserIds: true,
      },
    });
    if (!incident) throw new NotFoundException('Incident not found');

    if (incident.locationId && scope.locationIds.includes(incident.locationId)) {
      return;
    }
    // In scope when any involved service user belongs to one of the user's branches.
    const serviceUserIds = [
      ...new Set(
        [incident.primaryServiceUserId, ...incident.involvedServiceUserIds].filter(
          (id): id is string => Boolean(id),
        ),
      ),
    ];
    if (serviceUserIds.length) {
      const inBranch = await this.prisma.serviceUser.count({
        where: {
          id: { in: serviceUserIds },
          deletedAt: null,
          locationId: { in: scope.locationIds },
        },
      });
      if (inBranch > 0) return;
    }
    throw new NotFoundException('Incident not found');
  }

  /**
   * Shared ECM / scheduling list filter: intersects client location/area/SU
   * with the actor's org scope. Returns `{ empty: true }` when nothing is visible.
   */
  async resolveScheduledJobListFilter(
    actor: RequestUser | undefined,
    query: {
      locationId?: string | null;
      scheduleAreaId?: string | null;
      serviceUserId?: string | null;
    },
  ): Promise<{ empty: true } | { where: Prisma.ScheduledJobWhereInput }> {
    const base: Prisma.ScheduledJobWhereInput = {
      deletedAt: null,
      isActive: true,
    };

    if (!actor) {
      return {
        where: {
          ...base,
          ...(query.scheduleAreaId ? { scheduleAreaId: query.scheduleAreaId } : {}),
          ...(query.locationId
            ? scheduledJobLocationIdsScope([query.locationId])
            : {}),
          ...(query.serviceUserId ? { serviceUserId: query.serviceUserId } : {}),
        },
      };
    }

    const scope = this.fromRequestUser(actor);
    if (scope.locationIds?.length === 0) return { empty: true };

    const locationIds = this.resolveListLocationIds(
      scope,
      query.locationId,
      undefined,
    );
    if (locationIds && locationIds.length === 0) return { empty: true };

    if (query.scheduleAreaId) {
      await this.assertScheduleAreaInScope(scope, query.scheduleAreaId);
    }
    if (query.serviceUserId) {
      await this.assertServiceUserInScope(scope, query.serviceUserId);
    }

    const and: Prisma.ScheduledJobWhereInput[] = [];
    if (locationIds?.length) {
      and.push(scheduledJobLocationIdsScope(locationIds));
    } else {
      const frag = this.scheduledJobScopeWhere(scope);
      if (frag) and.push(frag);
    }

    return {
      where: {
        ...base,
        ...(query.scheduleAreaId ? { scheduleAreaId: query.scheduleAreaId } : {}),
        ...(query.serviceUserId ? { serviceUserId: query.serviceUserId } : {}),
        ...(and.length ? { AND: and } : {}),
      },
    };
  }
}

function normalizeRequestedIds(
  locationId?: string | null,
  locationIds?: string[] | null,
): string[] | undefined {
  const set = new Set<string>();
  if (locationId) set.add(locationId);
  if (locationIds?.length) {
    for (const id of locationIds) {
      if (id) set.add(id);
    }
  }
  return set.size ? [...set] : undefined;
}

export { isCompanyWideRoles, resolveScopeType };
