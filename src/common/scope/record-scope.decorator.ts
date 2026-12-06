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
 * Adding a record type (RP-40 billing: invoice runs, payments, funding contracts): add a `kind` here
 * and a branch resolver in `RecordScopeGuard.check`, backed by an `OrgScopeService` assertion the
 * service also calls. `organisation` (with the area's organisation permission, e.g.
 * `billing.scope.organisation`) and `branchList` already cover organisation-wide records and lists.
 */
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
  /** A list filtered by `locationId`: a branch-limited user must name one of their branches. */
  | { kind: 'branchList'; key?: string }
  /**
   * The record or action covers the whole organisation (e.g. connecting a mailbox, invoice runs).
   * Only company-wide users, or holders of `permission` when given, may use it; others get 403.
   */
  | { kind: 'organisation'; permission?: string; message?: string }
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

/** The route's service filters by scope itself; `reason` names where. */
export const ScopedInService = (reason: string) => RecordScope({ kind: 'filteredInService', reason });

/** Organisation-wide record or action: company-wide users, or holders of `permission`. */
export const OrganisationScope = (permission?: string, message?: string) =>
  RecordScope({ kind: 'organisation', permission, message });
