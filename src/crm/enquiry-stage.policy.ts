import { EnquiryStage } from '@prisma/client';

/**
 * RP-05: the one transition table for an enquiry's stage. Every writer of `Enquiry.stage` goes
 * through EnquiryStageService, which asks this pure policy first.
 *
 * - WON is reached only by converting the enquiry (a linked person with an accepted quote or a
 *   commissioning confirmation) and is terminal: ending care afterwards is a discharge on the
 *   person's record, not a stage change.
 * - LOST is a decision with a reason (by hand, a declined quote, a declined referral). Reopening a
 *   lost enquiry needs `crm.enquiries.reopen` and a reason, and is audited.
 * - Milestones (contact made, assessment booked / started / done, quote sent / accepted) move the
 *   stage forward only, and never out of WON or LOST: a milestone that does not apply is skipped,
 *   never an error for the action that caused it.
 * - Staff may move an open enquiry between open stages by hand, in either direction.
 */
export type EnquiryStageCause =
  | 'MANUAL'
  | 'CONVERSION'
  | 'REOPEN'
  | 'CONTACT_MADE'
  | 'ASSESSMENT_BOOKED'
  | 'ASSESSMENT_STARTED'
  | 'ASSESSMENT_DONE'
  | 'QUOTE_SENT'
  | 'QUOTE_ACCEPTED'
  | 'QUOTE_DECLINED'
  | 'REFERRAL_DECLINED'
  | 'LEGACY_RECONCILE'
  /** A4b: closed because it was merged into another open enquiry for the same person. */
  | 'MERGED';

export const MILESTONE_CAUSES: ReadonlySet<EnquiryStageCause> = new Set<EnquiryStageCause>([
  'CONTACT_MADE',
  'ASSESSMENT_BOOKED',
  'ASSESSMENT_STARTED',
  'ASSESSMENT_DONE',
  'QUOTE_SENT',
  'QUOTE_ACCEPTED',
]);

/** Causes that may decide an enquiry is lost (each needs a reason code). */
const LOSING_CAUSES: ReadonlySet<EnquiryStageCause> = new Set<EnquiryStageCause>(['MANUAL', 'QUOTE_DECLINED', 'REFERRAL_DECLINED', 'MERGED']);

export const OPEN_STAGE_ORDER: Record<string, number> = {
  [EnquiryStage.NEW]: 0,
  [EnquiryStage.CONTACTED]: 1,
  [EnquiryStage.ASSESSMENT]: 2,
  [EnquiryStage.OFFER]: 3,
};

export const isOpenStage = (s: EnquiryStage) => s in OPEN_STAGE_ORDER;

/** The stage each milestone moves an enquiry to (forward only). */
export const MILESTONE_STAGE: Record<string, EnquiryStage> = {
  CONTACT_MADE: EnquiryStage.CONTACTED,
  ASSESSMENT_BOOKED: EnquiryStage.ASSESSMENT,
  ASSESSMENT_STARTED: EnquiryStage.ASSESSMENT,
  ASSESSMENT_DONE: EnquiryStage.ASSESSMENT,
  QUOTE_SENT: EnquiryStage.OFFER,
  QUOTE_ACCEPTED: EnquiryStage.OFFER,
};

export const STAGE_CAUSE_LABEL: Record<EnquiryStageCause, string> = {
  MANUAL: 'Moved by hand',
  CONVERSION: 'Converted to a service user',
  REOPEN: 'Reopened',
  CONTACT_MADE: 'Contact made',
  ASSESSMENT_BOOKED: 'Assessment booked',
  ASSESSMENT_STARTED: 'Initial assessment started',
  ASSESSMENT_DONE: 'Initial assessment completed',
  QUOTE_SENT: 'Quote sent',
  QUOTE_ACCEPTED: 'Quote accepted',
  QUOTE_DECLINED: 'Quote declined',
  REFERRAL_DECLINED: 'Referral declined',
  LEGACY_RECONCILE: 'Legacy quote reconciled',
  MERGED: 'Merged into another enquiry',
};

export type StageDecision =
  | { kind: 'move' }
  | { kind: 'skip'; why: string }
  | { kind: 'refuse'; status: 400 | 403 | 409; code: string; message: string };

const refuse = (status: 400 | 403 | 409, code: string, message: string): StageDecision => ({ kind: 'refuse', status, code, message });

export function decideStageTransition(input: {
  from: EnquiryStage;
  to: EnquiryStage;
  cause: EnquiryStageCause;
  /** The actor holds `crm.enquiries.reopen` (REOPEN only). */
  canReopen?: boolean;
}): StageDecision {
  const { from, to, cause } = input;
  const milestone = MILESTONE_CAUSES.has(cause);

  if (from === to) {
    return milestone || cause === 'CONVERSION'
      ? { kind: 'skip', why: `already ${to}` }
      : refuse(400, 'ENQUIRY_STAGE_UNCHANGED', `The enquiry is already at ${to}.`);
  }

  if (from === EnquiryStage.WON) {
    if (milestone) return { kind: 'skip', why: 'won enquiries do not move' };
    return refuse(
      409,
      'ENQUIRY_WON_TERMINAL',
      'This enquiry became a service user, so its stage no longer changes. To end their care, discharge the person from their record.',
    );
  }

  if (to === EnquiryStage.WON) {
    if (cause !== 'CONVERSION') {
      return refuse(
        400,
        'ENQUIRY_WON_NEEDS_CONVERSION',
        'An enquiry is won by converting it to a service user (with an accepted quote or a commissioning confirmation). Use Convert to service user, or Request conversion if you cannot create people.',
      );
    }
    if (from === EnquiryStage.LOST) return refuse(409, 'ENQUIRY_LOST', 'This enquiry is lost. Reopen it (with a reason) before converting it.');
    return { kind: 'move' };
  }

  if (from === EnquiryStage.LOST) {
    if (milestone) return { kind: 'skip', why: 'lost enquiries move only when reopened' };
    if (cause !== 'REOPEN') {
      return refuse(409, 'ENQUIRY_LOST_REOPEN', 'This enquiry is lost. A manager reopens it, with a reason, to move it again.');
    }
    if (!input.canReopen) return refuse(403, 'ENQUIRY_REOPEN_FORBIDDEN', 'Only a manager who can reopen enquiries may reopen a lost enquiry.');
    if (!isOpenStage(to)) return refuse(400, 'ENQUIRY_REOPEN_TARGET', 'A reopened enquiry goes back to an open stage.');
    return { kind: 'move' };
  }

  // From an open stage.
  if (cause === 'REOPEN') return refuse(409, 'ENQUIRY_NOT_LOST', 'Only a lost enquiry is reopened.');
  if (to === EnquiryStage.LOST) {
    return LOSING_CAUSES.has(cause) ? { kind: 'move' } : refuse(400, 'ENQUIRY_LOST_CAUSE', 'An enquiry is marked lost by hand or by a declined quote or referral.');
  }
  if (milestone) {
    return OPEN_STAGE_ORDER[to] > OPEN_STAGE_ORDER[from] ? { kind: 'move' } : { kind: 'skip', why: `already past ${to}` };
  }
  if (cause === 'MANUAL' || cause === 'LEGACY_RECONCILE') return { kind: 'move' };
  return refuse(400, 'ENQUIRY_STAGE_CAUSE', `${STAGE_CAUSE_LABEL[cause]} does not move an enquiry to ${to}.`);
}
