export enum AllocationWarningType {
  EMPLOYEE_NOT_AVAILABLE = 'EMPLOYEE_NOT_AVAILABLE',
  CAPACITY_EXCEEDED = 'CAPACITY_EXCEEDED',
  /** Over the carer's contracted weekly hours and Settings → Dom Rules asks a manager: not allocated, a request is sent. */
  CAPACITY_NEEDS_APPROVAL = 'CAPACITY_NEEDS_APPROVAL',
  /** The carer has no contracted weekly hours: they can't be given visits until hours are set. */
  CARER_NO_CONTRACTED_HOURS = 'CARER_NO_CONTRACTED_HOURS',
  ROLE_MISMATCH = 'ROLE_MISMATCH',
  BLOCKED_CARER = 'BLOCKED_CARER',
  PREFERRED_CARER_MATCH = 'PREFERRED_CARER_MATCH',
  /** The person asked for a carer of a particular gender (DOM Care) and this carer is not. */
  GENDER_PREFERENCE = 'GENDER_PREFERENCE',
  COMPLIANCE_WARNING = 'COMPLIANCE_WARNING',
  COMPLIANCE_BLOCK = 'COMPLIANCE_BLOCK',
  /** HR profile: Red (not deployable) or left. Cannot be forced. */
  HR_NOT_DEPLOYABLE = 'HR_NOT_DEPLOYABLE',
  /** HR profile: Amber (at risk). */
  HR_AT_RISK = 'HR_AT_RISK',
  TIME_CONFLICT = 'TIME_CONFLICT',
  /** Still clocked in to a visit that should have ended (setting ASSIGN_WHILE_CLOCKED_IN). */
  CARER_STILL_CLOCKED_IN = 'CARER_STILL_CLOCKED_IN',
  EMPLOYEE_ON_HOLIDAY = 'EMPLOYEE_ON_HOLIDAY',
  EMPLOYEE_ON_NCA = 'EMPLOYEE_ON_NCA',
  EMPLOYEE_ON_LEAVE = 'EMPLOYEE_ON_LEAVE',
  EMPLOYEE_ON_PARENTAL_LEAVE = 'EMPLOYEE_ON_PARENTAL_LEAVE',
  TRAVEL_TIME = 'TRAVEL_TIME',
  MEDICATION_NOT_TRAINED = 'MEDICATION_NOT_TRAINED',
  MISSING_SKILLS = 'MISSING_SKILLS',
  VISIT_TIME_TOLERANCE = 'VISIT_TIME_TOLERANCE',
  ANOTHER_RUN = 'ANOTHER_RUN',
  ZONE_CHANGE = 'ZONE_CHANGE',
}
