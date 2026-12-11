export enum ScheduledVisitStatus {
  PLANNED = 'PLANNED',
  STARTED = 'STARTED',
  COMPLETED = 'COMPLETED',
  MISSED = 'MISSED',
  CANCELLED = 'CANCELLED',
  CALLED_OFF = 'CALLED_OFF',
  PARTIALLY_COMPLETED = 'PARTIALLY_COMPLETED',
  NEEDS_ATTENTION = 'NEEDS_ATTENTION',
  /** Carer attended (or tried to) but care was not delivered (D1). */
  NOT_DELIVERED = 'NOT_DELIVERED',
}
