import type { VisitTimelineUpsertInput } from './visit-timeline.types';

/**
 * RC12 (X20): timeline events for SOS and consent to care, written in the same transaction as the
 * SOS alert / consent row. The backfill migration uses the same titles.
 */

export function sosSentTimelineEvent(input: {
  scheduledJobId: string;
  exceptionId: string;
  employeeId: string;
  occurredAt: Date;
  message: string | null;
  locationUnavailable: boolean;
}): VisitTimelineUpsertInput {
  const lines = [input.message?.trim() || 'No message'];
  lines.push(
    input.locationUnavailable
      ? 'Location not available'
      : 'Location shared with the office',
  );
  return {
    scheduledJobId: input.scheduledJobId,
    eventType: 'sos',
    sourceType: 'sos',
    sourceId: input.exceptionId,
    title: 'SOS sent',
    detail: lines.join('\n'),
    tone: 'danger',
    occurredAt: input.occurredAt,
    createdByEmployeeId: input.employeeId,
    actorKind: 'carer',
  };
}

export type SosOfficeStep = 'acknowledged' | 'closed';

export function sosOfficeTimelineEvent(input: {
  scheduledJobId: string;
  exceptionId: string;
  step: SosOfficeStep;
  byName: string;
  byUserId: string | null;
  occurredAt: Date;
  note?: string | null;
}): VisitTimelineUpsertInput {
  const lines = [`By ${input.byName}`];
  const note = input.note?.trim();
  if (note) lines.push(note);
  return {
    scheduledJobId: input.scheduledJobId,
    eventType: 'sos',
    sourceType: 'sos',
    // One row per step: the SOS id plus the step keeps "sent", "acknowledged" and "closed" apart.
    sourceId: `${input.exceptionId}:${input.step}`,
    title:
      input.step === 'acknowledged'
        ? 'SOS acknowledged by the office'
        : 'SOS closed by the office',
    detail: lines.join('\n'),
    tone: input.step === 'acknowledged' ? 'warning' : 'success',
    occurredAt: input.occurredAt,
    actorKind: input.byUserId ? 'office' : null,
    createdByUserId: input.byUserId,
  };
}

export function consentTimelineEvent(input: {
  scheduledJobId: string;
  scheduledVisitId: string;
  consentId: string;
  employeeId: string;
  granted: boolean;
  reason: string | null;
  occurredAt: Date;
}): VisitTimelineUpsertInput {
  return {
    scheduledJobId: input.scheduledJobId,
    scheduledVisitId: input.scheduledVisitId,
    eventType: 'consent',
    sourceType: 'consent',
    sourceId: input.consentId,
    title: input.granted ? 'Consent to care given' : 'Consent to care declined',
    detail: input.reason?.trim() ? `Reason: ${input.reason.trim()}` : null,
    tone: input.granted ? 'success' : 'danger',
    occurredAt: input.occurredAt,
    createdByEmployeeId: input.employeeId,
    actorKind: 'carer',
  };
}
