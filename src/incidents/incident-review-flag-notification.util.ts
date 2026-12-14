/** Inputs for the office alert raised when an incident review flags safeguarding / escalation. */
export type IncidentReviewFlagNotificationInput = {
  safeguardingConcern: boolean;
  escalationRequired: boolean;
  referenceNumber: string;
  categoryLabel?: string | null;
  /** Severity as staff see it, e.g. "High" (never the stored code). */
  severityLabel?: string | null;
  /** Already formatted in org date format + timezone, e.g. "28/09/2026 at 14:00". */
  occurredAtLabel?: string | null;
  /** The person the incident is about (service user or employee), full name. */
  personName?: string | null;
  reviewerName?: string | null;
  /** Restricted or confidential incident: no name in the alert, as for the new-incident alert. */
  confidential?: boolean;
};

/**
 * Title: `Safeguarding concern — Harry Max` (the reference instead of the name when confidential).
 * Message: `INC-2026-0042 · Fall (High) on 28/09/2026 at 14:00. Flagged during review by Sarah Khan. Escalation also required.`
 * The person is named once, in the title; the body never repeats it (NTF-027).
 */
export function buildIncidentReviewFlagNotification(input: IncidentReviewFlagNotificationInput): {
  title: string;
  message: string;
} {
  const flag = input.safeguardingConcern ? 'Safeguarding concern' : 'Escalation required';
  const name = input.confidential ? null : input.personName?.trim() || null;
  const title = `${flag} — ${name ?? input.referenceNumber}`;

  const what = [
    input.categoryLabel?.trim() || 'Incident',
    input.severityLabel?.trim() ? ` (${input.severityLabel.trim()})` : '',
    input.occurredAtLabel ? ` on ${input.occurredAtLabel}` : '',
  ].join('');
  const reviewer = input.reviewerName?.trim();
  const message = [
    `${input.referenceNumber} · ${what}.`,
    reviewer ? `Flagged during review by ${reviewer}.` : 'Flagged during review.',
    input.safeguardingConcern && input.escalationRequired ? 'Escalation also required.' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return { title, message };
}

/** Cut a description at a word boundary with an ellipsis, never mid-word. */
export function incidentSnippet(text: string, max = 240): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  // The cut already ends at a whole word when the next character is a space.
  const wholeWord = /\s/.test(clean.charAt(max - 1));
  const at = cut.lastIndexOf(' ');
  const body = wholeWord ? cut : at > max * 0.6 ? cut.slice(0, at) : cut;
  return `${body.replace(/[\s.,;:–-]+$/, '')}…`;
}
