import type { VisitVoiceNoteApiItem } from './visit-voice-note.util';
/** Visit timeline event types persisted for employee-app details → data.log.timeline */
export type VisitTimelineEventType =
  | 'clock_in'
  | 'clock_out'
  | 'task'
  | 'medication'
  | 'observation'
  | 'visit_note'
  | 'handover'
  | 'concern'
  | 'incident'
  | 'presence'
  | 'body_map'
  /** RC12: carer SOS sent, acknowledged, closed. */
  | 'sos'
  /** RC12: consent to care given or declined. */
  | 'consent'
  /** RC12: the person's identity confirmed, or a mismatch reported. */
  | 'identity';

export type VisitTimelineSourceType =
  | 'check_in'
  | 'task'
  | 'medication'
  | 'observation'
  | 'log_note'
  | 'handover'
  | 'concern'
  | 'incident'
  | 'complete'
  | 'presence'
  | 'body_map'
  | 'sos'
  | 'consent'
  | 'identity';

export type VisitTimelineTone =
  | 'primary'
  | 'success'
  | 'danger'
  | 'warning'
  | 'teal'
  | 'ink';

/** Singleton source ids so visit note / handover stay one row per visit. */
export const VISIT_NOTE_TIMELINE_SOURCE_ID = 'visit_note';
export const HANDOVER_TIMELINE_SOURCE_ID = 'handover';

export type VisitTimelineUpsertInput = {
  scheduledJobId: string;
  scheduledVisitId?: string | null;
  eventType: VisitTimelineEventType;
  sourceType: VisitTimelineSourceType;
  sourceId: string;
  title: string;
  detail?: string | null;
  tone?: VisitTimelineTone | null;
  occurredAt: Date;
  logEntryId?: string | null;
  isDraft?: boolean;
  createdByEmployeeId?: string | null;
  /** Who did the action: the carer app (default) or office staff. */
  actorKind?: VisitTimelineActorKind | null;
  /** Office user who did the action (actorKind = office). */
  createdByUserId?: string | null;
  /** Optional mobile write idempotency key (namespaced when stored). */
  writeIdempotencyKey?: string | null;
};

export type VisitTimelineActorKind = 'carer' | 'office';

/** Set on rows the office recorded; carer rows have no actor. */
export type VisitTimelineOfficeActor = {
  kind: 'office';
  userId: string | null;
  name: string;
};

export type VisitTimelineApiItem = {
  id: string;
  time: string;
  title: string;
  detail: string | null;
  subtitle: string | null;
  tone: VisitTimelineTone | null;
  type: VisitTimelineEventType;
  occurredAt: string;
  sourceType: VisitTimelineSourceType;
  sourceId: string;
  logEntryId: string | null;
  /** Legacy alias used by older mobile parsers */
  at: string;
  timeLabel: string;
  photos?: Array<{ id: string; fileUrl: string; caption: string | null }>;
  /** Carer voice notes (max 3, recording order) on a note / handover / concern. */
  voiceNotes?: VisitVoiceNoteApiItem[];
  /** Present only when the office recorded this row (Office tag + who). */
  actor?: VisitTimelineOfficeActor;
  /**
   * JRY-183: set on rows of an earlier delivery that "Reset to planned" superseded. Only the office history
   * (includeSuperseded) lists them; the carer app sees the current delivery only.
   */
  superseded?: { resetId: string; at: string | null };
};
