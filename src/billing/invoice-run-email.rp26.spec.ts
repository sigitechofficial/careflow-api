import { BadRequestException } from '@nestjs/common';
import { InvoiceRunAuditAction, InvoiceRunStatus } from '@prisma/client';
import { InvoiceRunsService } from './invoice-runs.service';

/**
 * RP-26: invoices are issued only from a Locked run; "Email invoices" sends (or resends) them to
 * all or selected bill-to recipients through the single-invoice email path (each audited
 * EMAIL_SENT), and records a Locked run as sent; a Sent run is never passed to markSent again.
 */

const recipient = (serviceUserId: string, funderId: string | null, toEmail: string | null) => ({
  serviceUserId,
  serviceUserName: `Name ${serviceUserId}`,
  serviceUserNumber: null,
  funderId,
  funderName: funderId ? `Funder ${funderId}` : 'Direct / family',
  subtotal: '£10.00',
  subtotalValue: 10,
  toEmail,
  lastSentAt: null,
  lastSentTo: null,
});

function service(status: InvoiceRunStatus, recipients = [
  recipient('su-1', 'f-1', 'council@example.test'),
  recipient('su-2', null, null),
  recipient('su-3', 'f-2', 'trust@example.test'),
]) {
  const s = Object.create(InvoiceRunsService.prototype) as InvoiceRunsService;
  const emailed: any[] = [];
  jest.spyOn(s, 'getEmailRecipients').mockResolvedValue({
    data: {
      runId: 'run-1',
      status,
      canEmail: [InvoiceRunStatus.LOCKED, InvoiceRunStatus.SENT, InvoiceRunStatus.PART_PAID, InvoiceRunStatus.PAID].includes(status),
      canMarkSent: status === InvoiceRunStatus.LOCKED,
      recipients,
    },
  } as any);
  const emailToServiceUser = jest.spyOn(s, 'emailToServiceUser').mockImplementation(async (_u, _r, dto) => {
    emailed.push(dto);
    if (dto.serviceUserId === 'boom') throw new Error('SMTP refused');
    return { message: 'Invoice emailed', data: { to: 'x@example.test' } } as any;
  });
  const markSent = jest.spyOn(s, 'markSent').mockResolvedValue({ data: {} } as any);
  return { s, emailed, emailToServiceUser, markSent };
}

describe('RP-26 email invoices for a run', () => {
  it('refuses a run that is only Approved (lock first)', async () => {
    const { s, emailToServiceUser } = service(InvoiceRunStatus.APPROVED);
    await expect(s.emailInvoices('u1', 'run-1', {})).rejects.toThrow('Lock the invoice run');
    expect(emailToServiceUser).not.toHaveBeenCalled();
  });

  it('Locked: emails every recipient with an address, skips the rest, then records the run as sent once', async () => {
    const { s, emailed, markSent } = service(InvoiceRunStatus.LOCKED);
    const out = await s.emailInvoices('u1', 'run-1', {});
    expect(emailed).toEqual([
      { serviceUserId: 'su-1', funderId: 'f-1', markSent: false },
      { serviceUserId: 'su-3', funderId: 'f-2', markSent: false },
    ]);
    expect(out.data).toMatchObject({ sent: 2, skipped: 1, failed: 0, markedSent: true });
    expect(out.data.results.find((r) => r.serviceUserId === 'su-2')).toMatchObject({
      status: 'SKIPPED',
      message: 'No billing contact email for this payer',
    });
    expect(markSent).toHaveBeenCalledTimes(1);
  });

  it('Sent: resends to the selected recipient only, and never calls markSent on a Sent run', async () => {
    const { s, emailed, markSent } = service(InvoiceRunStatus.SENT);
    const out = await s.emailInvoices('u1', 'run-1', {
      recipients: [{ serviceUserId: 'su-3', funderId: 'f-2' }],
    });
    expect(emailed).toEqual([{ serviceUserId: 'su-3', funderId: 'f-2', markSent: false }]);
    expect(out.data).toMatchObject({ sent: 1, markedSent: false });
    expect(markSent).not.toHaveBeenCalled();
  });

  it('a recipient named without a funder on a one-payer invoice means that payer; direct lines use "direct"', async () => {
    const { s, emailed } = service(InvoiceRunStatus.SENT, [recipient('su-9', null, 'family@example.test')]);
    await s.emailInvoices('u1', 'run-1', { recipients: [{ serviceUserId: 'su-9' }] });
    expect(emailed).toEqual([{ serviceUserId: 'su-9', funderId: 'direct', markSent: false }]);
  });

  it('a recipient not on the run is refused before anything is sent', async () => {
    const { s, emailToServiceUser } = service(InvoiceRunStatus.SENT);
    await expect(
      s.emailInvoices('u1', 'run-1', { recipients: [{ serviceUserId: 'nobody' }] }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(emailToServiceUser).not.toHaveBeenCalled();
  });

  it('one failing recipient does not stop the others, and is reported', async () => {
    const { s } = service(InvoiceRunStatus.SENT, [
      recipient('boom', 'f-1', 'a@example.test'),
      recipient('su-1', 'f-1', 'b@example.test'),
    ]);
    const out = await s.emailInvoices('u1', 'run-1', {});
    expect(out.data.results.map((r) => r.status)).toEqual(['FAILED', 'SENT']);
    expect(out.data.results[0].message).toBe('SMTP refused');
  });

  it('markSent: false keeps a Locked run Locked', async () => {
    const { s, markSent } = service(InvoiceRunStatus.LOCKED);
    await s.emailInvoices('u1', 'run-1', { markSent: false });
    expect(markSent).not.toHaveBeenCalled();
  });
});

describe('RP-26 single invoice email and recipients', () => {
  it('a single invoice email is refused on an Approved run', async () => {
    const s = Object.create(InvoiceRunsService.prototype) as InvoiceRunsService;
    (s as any).prisma = {
      invoiceRun: { findUnique: jest.fn(async () => ({ id: 'run-1', status: InvoiceRunStatus.APPROVED })) },
    };
    await expect(
      s.emailToServiceUser('u1', 'run-1', { serviceUserId: 'su-1' }),
    ).rejects.toThrow('Lock the invoice run before sending invoices');
  });

  it('lists one row per service user and payer with when that recipient was last emailed', async () => {
    const s = Object.create(InvoiceRunsService.prototype) as InvoiceRunsService;
    (s as any).prisma = {
      invoiceRun: { findUnique: jest.fn(async () => ({ id: 'run-1', status: InvoiceRunStatus.SENT })) },
      invoiceRunLine: { findMany: jest.fn(async () => [{ serviceUserId: 'su-1' }]) },
      invoiceRunAuditEvent: {
        findMany: jest.fn(async (args: any) => {
          expect(args.where.action).toBe(InvoiceRunAuditAction.EMAIL_SENT);
          return [
            { occurredAt: new Date('2026-12-05T10:00:00Z'), metadata: { serviceUserId: 'su-1', funderId: 'f-1', to: 'council@example.test' } },
            { occurredAt: new Date('2026-12-01T10:00:00Z'), metadata: { serviceUserId: 'su-1', funderId: 'f-1', to: 'old@example.test' } },
          ];
        }),
      },
    };
    jest.spyOn(s, 'getServiceUserEmailPreview').mockResolvedValue({
      data: {
        serviceUserName: 'Ada Lovelace',
        serviceUserNumber: 'SU-1',
        funders: [
          { funderId: 'f-1', funderName: 'Kent Council', subtotal: '£30.00', subtotalValue: 30, defaultToEmail: 'council@example.test' },
          { funderId: null, funderName: 'Direct / family', subtotal: '£5.00', subtotalValue: 5, defaultToEmail: null },
        ],
      },
    } as any);
    const out = await s.getEmailRecipients('run-1');
    expect(out.data.canEmail).toBe(true);
    expect(out.data.canMarkSent).toBe(false);
    expect(out.data.recipients).toEqual([
      expect.objectContaining({ funderName: 'Direct / family', toEmail: null, lastSentAt: null }),
      expect.objectContaining({
        funderName: 'Kent Council',
        toEmail: 'council@example.test',
        lastSentAt: '2026-12-05T10:00:00.000Z',
        lastSentTo: 'council@example.test',
      }),
    ]);
  });
});
