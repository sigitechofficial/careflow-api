import { SetMetadata } from '@nestjs/common';

/**
 * Declarative branch scope for routes (RP-38, RP-39, RP-02, RP-45).
 *
 * Permissions say WHAT a user may do; a record-scope rule says WHERE. Every route that names a
 * branch-owned record declares how the record's branch is found, and `RecordScopeGuard` enforces it
 * before the handler runs, with the organisation's existing scope model (`OrgScopeService`):
 *
 *  - company-wide users (no branch restriction) pass every rule;
 *  - a branch-limited user reaches only records of the branches they are assigned to, and gets 404
 *    for anything else, so the existence of another branch's record is not revealed;
 *  - a branch role with no branch assignment reaches nothing (fail closed).
 *
 * Services check again with the same `OrgScopeService` assertions (defence in depth); the rule on the
 * route is what the RP-45 meta-test (`record-scope.routes.spec.ts`) requires on every route that takes
 * a record id under the service-user, CRM and referral-inbox paths.
 *
 * Usage: list the guard after authentication and permissions, then declare the rule(s):
 *
 *   @UseGuards(JwtAuthGuard, PermissionsGuard, RecordScopeGuard)
 *   @ServiceUserScope('id')
 *   @Controller('service-users/:id/initial-assessments')
 *
 * A rule on a method replaces the class rule for that method. Rules in one declaration are all
 * enforced (AND), e.g. the record itself plus a target branch named in the body.
 *
 * Adding a record type: add a `kind` here and a branch resolver in `RecordScopeGuard.check`, backed by
 * an `OrgScopeService` assertion the service also calls. `organisation` (with the area's organisation
 * permission, e.g. `billing.scope.organisation`) and `branchList` cover organisation-wide records and
 * lists. Billing (RP-40, RP-58): invoice runs and payments are `organisation`; configuration records
 * (funders, charge cards, pay cards) are owned by what they belong to — a person, a branch, a member of
 * staff or the organisation — and organisation configuration is readable by every branch
 * (`access: 'read'`) but changed only organisation-wide (`access: 'write'`).
 */
import type { RecordAccess } from '../org-scope/org-scope.service';

export type RecordScopeSource = 'params' | 'query' | 'body';

export type RecordScopeRule =
  /** A service user (home branch or any active assignment branch). */
  | { kind: 'serviceUser'; source?: RecordScopeSource; key: string; optional?: boolean }
  /** A CRM enquiry (its branch, or recorded by the user). */
  | { kind: 'enquiry'; source?: RecordScopeSource; key: string; optional?: boolean }
  /** A referral inbox email (its branch, or its mailbox's default branch until placed). */
  | { kind: 'referralEmail'; source?: RecordScopeSource; key: string; optional?: boolean }
  /** A branch (Location) named in the request, e.g. the branch a record is moved to. 404 when outside scope. */
  | { kind: 'location'; source?: RecordScopeSource; key: string; optional?: boolean }
  /** A member of staff (employee): their employment branches; unassigned new starters by who added them. */
  | { kind: 'employee'; source?: RecordScopeSource; key: string; optional?: boolean }
  /** A staff document (employee or HR document) by id: scoped through its employee. */
  | { kind: 'employeeDocument'; source?: RecordScopeSource; key: string; optional?: boolean }
  /** A body map record / marker by id: scoped through its service user. */
  | { kind: 'bodyMapRecord'; source?: RecordScopeSource; key: string; optional?: boolean }
  | { kind: 'bodyMapMarker'; source?: RecordScopeSource; key: string; optional?: boolean }
  /** A service user area (round) named in the request; scoped through its schedule area's branch. */
  | { kind: 'serviceUserArea'; source?: RecordScopeSource; key: string; optional?: boolean }
  /**
   * RP-58: a funder. A private payer account belongs to its person (service-user branch check, 404
   * outside scope); an organisation funder is organisation configuration: readable by every branch,
   * changed only by company-wide users or holders of `billing.scope.organisation` (403).
   */
  | { kind: 'funder'; source?: RecordScopeSource; key: string; optional?: boolean; access: RecordAccess }
  /**
   * RP-40: a charge card, owned by what it is attached to (a person, one of their funding lines or
   * their payer account → that person; a branch → that branch; otherwise the organisation, as funders).
   */
  | { kind: 'chargeCard'; source?: RecordScopeSource; key: string; optional?: boolean; access: RecordAccess }
  /**
   * RP-40: a pay card (an individual worker's → that worker; a branch's → that branch; otherwise
   * organisation pay configuration, changed only with `payroll.scope.organisation`).
   */
  | { kind: 'payCard'; source?: RecordScopeSource; key: string; optional?: boolean; access: RecordAccess }
  /**
   * RP-37: a financial approval request by id: a person's -> their branches, a branch's -> that branch
   * (404 outside); an organisation-wide one -> the kind's organisation permission (403).
   */
  | { kind: 'approvalRequest'; source?: RecordScopeSource; key: string; optional?: boolean }
  /** RP-40: a carer's funder-specific pay card assignment by id: scoped through the carer. */
  | { kind: 'employeeFunderPayAssignment'; source?: RecordScopeSource; key: string; optional?: boolean }
  /**
   * A list filtered by `locationId`: a branch-limited user must name one of their branches, unless they
   * hold `organisationPermission` (e.g. `billing.scope.organisation`), which lets them list every branch.
   */
  | { kind: 'branchList'; key?: string; organisationPermission?: string }
  /**
   * Organisation reference data every branch reads to do its work (bank holidays, mileage rates, wage
   * types, organisation charge / pay cards in pickers). `reason` says why reading it across branches is
   * right; changing it is declared separately with `organisation`.
   */
  | { kind: 'organisationReference'; reason: string }
  /**
   * The record or action covers the whole organisation (e.g. connecting a mailbox, invoice runs).
   * Only company-wide users, or holders of `permission` when given, may use it; others get 403.
   */
  | { kind: 'organisation'; permission?: string | string[]; message?: string }
  /**
   * A collection route whose service filters rows by `OrgScopeService` (lists, summaries, creates
   * that resolve the branch themselves). `reason` says where, so the declaration can be reviewed.
   */
  | { kind: 'filteredInService'; reason: string };

export const RECORD_SCOPE_KEY = 'recordScope';

export const RecordScope = (...rules: RecordScopeRule[]) => SetMetadata(RECORD_SCOPE_KEY, rules);

/** The route names a service user in `params[param]` (default `id`). */
export const ServiceUserScope = (param = 'id') => RecordScope({ kind: 'serviceUser', key: param });

/** The route names a member of staff in `params[param]`. */
export const EmployeeScope = (param = 'id') => RecordScope({ kind: 'employee', key: param });

/** The route names a CRM enquiry in `params[param]`. */
export const EnquiryScope = (param = 'id') => RecordScope({ kind: 'enquiry', key: param });

/** The route names a referral inbox email in `params[param]`. */
export const ReferralEmailScope = (param = 'id') => RecordScope({ kind: 'referralEmail', key: param });

/** RP-58: the route names a funder in `params[param]`. */
export const FunderScope = (access: RecordAccess, param = 'id') => RecordScope({ kind: 'funder', key: param, access });

/** RP-40: the route names a charge card in `params[param]`. */
export const ChargeCardScope = (access: RecordAccess, param = 'id') =>
  RecordScope({ kind: 'chargeCard', key: param, access });

/** RP-40: the route names a pay card in `params[param]`. */
export const PayCardScope = (access: RecordAccess, param = 'id') => RecordScope({ kind: 'payCard', key: param, access });

/** Organisation reference data read by every branch; `reason` says why. */
export const OrganisationReference = (reason: string) => RecordScope({ kind: 'organisationReference', reason });

/** The route's service filters by scope itself; `reason` names where. */
export const ScopedInService = (reason: string) => RecordScope({ kind: 'filteredInService', reason });

/** Organisation-wide record or action: company-wide users, or holders of `permission`. */
export const OrganisationScope = (permission?: string | string[], message?: string) =>
  RecordScope({ kind: 'organisation', permission, message });

/** RP-37: the route names a financial approval request in `params[param]`. */
export const ApprovalRequestScope = (param = 'id') => RecordScope({ kind: 'approvalRequest', key: param });
