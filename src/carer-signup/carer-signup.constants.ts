/** Care app login answers for a sign-up that is still waiting for, or was refused, office approval. */
export const SIGNUP_PENDING_CODE = 'ACCOUNT_PENDING_APPROVAL';
export const SIGNUP_DECLINED_CODE = 'ACCOUNT_DECLINED';
export const SIGNUP_PENDING_MESSAGE =
  'Your account is waiting for the office to approve it. You can log in once it is approved.';
export const SIGNUP_DECLINED_MESSAGE = 'Your account request was not approved. Please contact the office.';
/** Care app login while the carer is under an active incident suspension (2 Dec 2026). */
export const ACCOUNT_SUSPENDED_CODE = 'ACCOUNT_SUSPENDED';
export const ACCOUNT_SUSPENDED_MESSAGE = 'Unfortunately your account is suspended. Please contact the office.';
/** Care app login while the office has the carer's app access switched off (not suspended). */
export const APP_ACCESS_BLOCKED_CODE = 'APP_ACCESS_BLOCKED';
export const APP_ACCESS_BLOCKED_MESSAGE = 'Your app access is blocked. Please contact the office.';
