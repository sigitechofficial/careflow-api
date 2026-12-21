/**
 * NT1: what tapping a carer notification opens, from the push data the sender already sends.
 * One map for every sender, so the inbox row and the push agree.
 */
export type EmployeeNotificationScreen =
  | 'VISIT'
  | 'MESSAGE'
  | 'CARE_PLAN'
  | 'LEARNING'
  | 'POLICY'
  | 'SURVEY'
  | 'SUPERVISION'
  | 'COMPLIANCE'
  | 'NONE';

/** Pushes that are not inbox items: a signed-out notice ends the session itself. */
export const EMPLOYEE_NOTIFICATION_EXCLUDED_TYPES = new Set(['SIGNED_OUT']);

const VISIT_TYPES = new Set([
  'VISIT_ASSIGN',
  'VISIT_CHANGE',
  'VISIT_CALLED_OFF',
  'VISIT_REMOVED',
  'VISIT_START_REMINDER',
  'VISIT_LATE',
  'MANUAL_AUTHORISED',
  'MANUAL_REJECTED',
  'VISIT_COMPLETE',
  'SOS_ACKNOWLEDGED',
]);

export function employeeNotificationOpen(
  data: Record<string, string> | undefined,
): {
  screen: EmployeeNotificationScreen;
  id: string | null;
} {
  const type = data?.type ?? '';
  const pick = (key: string) => (data?.[key] ? String(data[key]) : null);
  if (VISIT_TYPES.has(type)) {
    // A removed or called-off visit may no longer be on the carer's rota; the app shows "no longer yours".
    return { screen: 'VISIT', id: pick('scheduledJobId') };
  }
  switch (type) {
    case 'OFFICE_MESSAGE':
      return { screen: 'MESSAGE', id: null }; // the inbox row itself holds the full message
    case 'CARE_PLAN_UPDATED':
      return { screen: 'CARE_PLAN', id: pick('serviceUserId') };
    case 'LEARNING':
      return { screen: 'LEARNING', id: pick('assignmentId') };
    case 'POLICY_ACKNOWLEDGEMENT':
      return { screen: 'POLICY', id: pick('documentId') };
    case 'SURVEY':
      // The survey form opens by the carer's own recipient token; anonymous surveys send none,
      // so the app opens My surveys.
      return { screen: 'SURVEY', id: pick('token') };
    case 'SUPERVISION_DUE':
      return { screen: 'SUPERVISION', id: pick('reviewTypeId') };
    case 'COMPLIANCE_APPROVED':
    case 'COMPLIANCE_REJECTED':
    case 'COMPLIANCE_EXPIRED':
    case 'COMPLIANCE_EXPIRING':
      return { screen: 'COMPLIANCE', id: pick('employeeComplianceId') };
    default:
      // AREA_PAUSED / AREA_RESUMED, the delivery test, anything new: a record with nothing to open.
      return { screen: 'NONE', id: null };
  }
}
