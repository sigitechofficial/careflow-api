/**
 * "WHERE, not WHAT" permissions: they widen a branch-limited user's reach to every branch for one
 * area, without granting any action. Company-wide roles (no branch restriction) never need them.
 *
 * - `billing.scope.organisation` (RP-40): invoice runs, payments, organisation billing configuration
 *   (organisation funders, organisation / funder / service-type charge cards) — records that cover
 *   every branch.
 * - `payroll.scope.organisation` (SI-10): pay runs and organisation pay configuration (pay cards,
 *   mileage rates, wage types).
 */
export const BILLING_ORGANISATION_SCOPE_PERMISSION = 'billing.scope.organisation';
export const PAYROLL_ORGANISATION_SCOPE_PERMISSION = 'payroll.scope.organisation';

export const BILLING_ORGANISATION_RECORD_MESSAGE =
  'This billing record covers every branch. Your access is limited to your own branches; an administrator can grant organisation-wide billing access.';

export const ORGANISATION_CONFIGURATION_MESSAGE =
  'This setting applies to every branch. Your access is limited to your own branches; an administrator can change it, or grant you organisation-wide access.';
