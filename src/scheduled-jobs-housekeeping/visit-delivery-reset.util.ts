import { ScheduledJobStatus, ScheduledVisitStatus } from '@prisma/client';

const DELIVERY_METADATA_KEYS = [
  'employeeApp',
  'deliveredCarePlanFormIds',
  'deliveredCarePlanDetails',
  'extraCareNotes',
  'overrunReason',
  'timingExceptionReasonCode',
  'timingExceptionNotes',
  'missedReasonCode',
  'missedReasonNotes',
  'missedReasonLabel',
  'careNotDelivered',
  'careNotDeliveredReasonCode',
  'careNotDeliveredReasonLabel',
  'careNotDeliveredNotes',
  'taskResets',
  'taskResetReason',
  'taskResetById',
] as const;

const CLOSED_JOB_STATUSES = new Set<string>([
  ScheduledJobStatus.CANCELLED,
  ScheduledJobStatus.CALLED_OFF,
  ScheduledJobStatus.DRAFT,
]);

const STARTED_JOB_STATUSES = new Set<string>([
  ScheduledJobStatus.IN_PROGRESS,
  ScheduledJobStatus.COMPLETED,
  ScheduledJobStatus.NOT_DELIVERED,
  ScheduledJobStatus.PARTIALLY_COMPLETED,
  ScheduledJobStatus.MISSED,
]);

const STARTED_VISIT_STATUSES = new Set<string>([
  ScheduledVisitStatus.STARTED,
  ScheduledVisitStatus.COMPLETED,
  ScheduledVisitStatus.NOT_DELIVERED,
  ScheduledVisitStatus.PARTIALLY_COMPLETED,
  ScheduledVisitStatus.MISSED,
]);

export function hasIsoTimestamp(value: string | Date | null | undefined): boolean {
  if (value == null) return false;
  if (value instanceof Date) return !Number.isNaN(value.getTime());
  return value.trim().length > 0;
}

/**
 * The delivery keys of a visit's metadata as they were before a reset. JRY-183: kept on the
 * VisitDeliveryReset row (priorSnapshot) so nothing the carer app recorded is lost.
 */
export function deliveryMetadataSnapshot(metadata: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of DELIVERY_METADATA_KEYS) if (key in metadata) out[key] = metadata[key];
  return out;
}

/**
 * Clears the delivery keys so the carer app starts the visit again, and records the reset. The cleared
 * values are kept in the reset record's snapshot (deliveryMetadataSnapshot), never thrown away.
 */
export function applyVisitDeliveryResetMetadata(
  metadata: Record<string, unknown>,
  input: { resetAt: string; reason: string; resetById: string; resetId?: string; attemptNumber?: number },
): Record<string, unknown> {
  const next = { ...metadata };
  for (const key of DELIVERY_METADATA_KEYS) {
    delete next[key];
  }
  next.employeeApp = {};
  next.deliveryResetAt = input.resetAt;
  next.deliveryResetReason = input.reason;
  next.deliveryResetById = input.resetById;
  if (input.resetId) {
    next.deliveryResetId = input.resetId;
    const history = Array.isArray(metadata.deliveryResets) ? (metadata.deliveryResets as unknown[]) : [];
    next.deliveryResets = [
      ...history,
      { resetId: input.resetId, attemptNumber: input.attemptNumber ?? history.length + 1, at: input.resetAt, byUserId: input.resetById },
    ];
  }
  return next;
}

export function jobHasDeliveryToReset(input: {
  status: string;
  actualStartDateTime?: string | Date | null;
  actualEndDateTime?: string | Date | null;
  allocations?: Array<{ actualStartDateTime?: string | Date | null }>;
  visits?: Array<{
    status?: string | null;
    actualStartDateTime?: string | Date | null;
    actualEndDateTime?: string | Date | null;
  }>;
  checkIn?: unknown;
}): boolean {
  if (CLOSED_JOB_STATUSES.has(input.status)) return false;
  if (STARTED_JOB_STATUSES.has(input.status)) return true;
  if (hasIsoTimestamp(input.actualStartDateTime) || hasIsoTimestamp(input.actualEndDateTime)) {
    return true;
  }
  if (input.checkIn) return true;
  if (input.allocations?.some((row) => hasIsoTimestamp(row.actualStartDateTime))) return true;
  return Boolean(
    input.visits?.some(
      (visit) =>
        STARTED_VISIT_STATUSES.has(String(visit.status ?? '')) ||
        hasIsoTimestamp(visit.actualStartDateTime) ||
        hasIsoTimestamp(visit.actualEndDateTime),
    ),
  );
}
