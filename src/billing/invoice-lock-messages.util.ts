/**
 * What the office is told when an invoiced charge or a claimed visit stops what they are doing.
 * One place, so every refusal names the invoice and a next step that exists today. CareAdmin has no
 * credit notes yet (RP-27) and an approved invoice run cannot be reopened, so the next step for a
 * wrong invoiced charge is finance correcting that invoice in the accounts system.
 */

export type InvoiceRef = { invoiceNumber: string | null; periodLabel?: string | null } | null;

export function invoiceLabel(ref: InvoiceRef): string {
  if (!ref) return 'an approved invoice';
  const number = ref.invoiceNumber?.trim();
  const period = ref.periodLabel?.trim();
  if (number && period) return `invoice ${number} (${period})`;
  if (number) return `invoice ${number}`;
  return period ? `the invoice for ${period}` : 'an approved invoice';
}

/** The charge of a visit (or a charged cancellation) is on an approved invoice and frozen. */
export function chargeFrozenMessage(ref: InvoiceRef, what: 'visit' | 'cancellation' = 'visit'): string {
  const label = invoiceLabel(ref);
  const subject = what === 'visit' ? "This visit's charge" : 'This cancellation charge';
  return (
    `${subject} is on ${label}, which has been approved, so it can no longer be changed in CareAdmin. ` +
    `If the charge is wrong, ask your finance team to correct ${label}: CareAdmin cannot raise credit ` +
    'notes yet, so they issue the credit note in your accounts system. You can record the reason in ' +
    (what === 'visit' ? "this visit's approval notes." : 'the cancellation notes.')
  );
}

export type ClaimConflictForMessage = { label: string; invoiceNumber: string | null };

/**
 * Another run already bills some of what this run wanted.
 * - calculate: this run is still open, so calculating it again leaves them out.
 * - lock: this run is approved and cannot be recalculated; the other run keeps them.
 */
export function claimConflictMessage(
  conflicts: ClaimConflictForMessage[],
  context: 'calculate' | 'lock',
): string {
  const named = conflicts.slice(0, 10).map((c) => c.label).join(', ');
  const more = conflicts.length > 10 ? ` and ${conflicts.length - 10} more` : '';
  const runs = [...new Set(conflicts.map((c) => c.invoiceNumber).filter((n): n is string => Boolean(n)))];
  const where = runs.length ? `invoice run ${runs.join(', ')}` : 'another invoice run';
  if (context === 'calculate') {
    return `${named}${more} ${conflicts.length === 1 ? 'is' : 'are'} already billed on ${where}. Calculate this run again to leave ${conflicts.length === 1 ? 'it' : 'them'} out.`;
  }
  return (
    `This run cannot be locked: ${named}${more} ${conflicts.length === 1 ? 'is' : 'are'} already billed on ${where}, ` +
    'which keeps them, and an approved run cannot be recalculated. Nothing has been changed. Contact CareAdmin ' +
    'support quoting this run and the visits named, so the duplicate can be taken off this run.'
  );
}
