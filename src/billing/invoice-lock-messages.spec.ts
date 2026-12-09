import { chargeFrozenMessage, claimConflictMessage } from './invoice-lock-messages.util';

/** Refusals on invoiced charges and claimed visits name the invoice and a next step that exists today. */
describe('invoice lock messages', () => {
  it('a frozen charge names the invoice and sends the correction to finance, not to a missing feature', () => {
    const m = chargeFrozenMessage({ invoiceNumber: 'INV-1042', periodLabel: 'Week ending 06 Dec 2026' });
    expect(m).toContain('invoice INV-1042 (Week ending 06 Dec 2026)');
    expect(m).toContain('correct invoice INV-1042 (Week ending 06 Dec 2026) on its invoice run page');
    // RP-27: the next step exists in CareAdmin now (credit note, supplementary charge).
    expect(m).toContain('a credit note (a full credit can send this visit to the next run');
    expect(m).not.toMatch(/unlock|credit note instead|delete or re-run/i);
  });

  it('a frozen cancellation charge says where to note the reason', () => {
    expect(chargeFrozenMessage({ invoiceNumber: 'INV-7' }, 'cancellation')).toContain('the cancellation notes');
  });

  it('a claim clash while calculating says to calculate again; at lock it says nothing changed and who to contact', () => {
    const c = [{ label: 'visit VIS-1', invoiceNumber: 'INV-1001' }];
    expect(claimConflictMessage(c, 'calculate')).toBe(
      'visit VIS-1 is already billed on invoice run INV-1001. Calculate this run again to leave it out.',
    );
    const lock = claimConflictMessage(c, 'lock');
    expect(lock).toContain('This run cannot be locked');
    expect(lock).toContain('Nothing has been changed');
    expect(lock).not.toMatch(/recalculate this run/i);
  });
});
