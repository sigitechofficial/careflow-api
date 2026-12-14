/**
 * RP-07: rates are versions with effective dates; rates that priced anything are never edited in place;
 * a change is approved through the RP-37 maker / checker mechanism; quotes are approved by someone else.
 */
import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { chargeRulesInForce, rateChangePercent } from './charge-card-version.util';
import { ChargeCardsService } from './billing-cards.service';
import { QuoteStandardRatesService, standardRateChangePercent } from '../crm/quotations/quote-standard-rates.service';
import { QuotationsService } from '../crm/quotations/quotations.service';
import { canTransition } from '../crm/quotations/quote-workflow.util';

const rule = (amount: string, over: Record<string, unknown> = {}) => ({
  label: 'Weekday',
  serviceType: null,
  dayType: 'WEEKDAY',
  startTime: null,
  endTime: null,
  chargeMethod: 'HOURLY_PRO_RATA',
  rateType: 'HOURLY',
  amount: new Prisma.Decimal(amount),
  multiplier: null,
  minimumMinutes: null,
  ...over,
});

describe('RP-07 charge card rates in force by date', () => {
  const rows = [
    { id: 'r1', chargeCardId: 'c1', version: 1, supersededAt: new Date('2026-12-01'), ...rule('25.00') },
    { id: 'r2', chargeCardId: 'c1', version: 2, supersededAt: null, ...rule('27.50') },
  ];
  const db: any = {
    chargeCardRule: { findMany: jest.fn(async () => rows) },
    chargeCardVersion: {
      findMany: jest.fn(async () => [
        { version: 1, effectiveFrom: new Date('2026-01-01') },
        { version: 2, effectiveFrom: new Date('2026-12-10') },
      ]),
    },
  };

  it('a visit before the new version is priced at the earlier rates; on or after, at the new ones', async () => {
    expect((await chargeRulesInForce(db, 'c1', new Date('2026-12-09T10:00:00Z'), 'Europe/London')).map((r) => r.id)).toEqual(['r1']);
    expect((await chargeRulesInForce(db, 'c1', new Date('2026-12-10T10:00:00Z'), 'Europe/London')).map((r) => r.id)).toEqual(['r2']);
  });

  it('with no day, the current rates', async () => {
    expect((await chargeRulesInForce(db, 'c1', null)).map((r) => r.id)).toEqual(['r2']);
  });

  it('the size of a change is the largest change of any rate; a new or removed rate is 100%', () => {
    expect(rateChangePercent([rule('25.00')], [rule('27.50')]).toFixed(2)).toBe('10.00');
    expect(rateChangePercent([rule('25.00')], [rule('25.00')]).toFixed(2)).toBe('0.00');
    expect(rateChangePercent([rule('25.00')], [rule('25.00'), rule('40.00', { dayType: 'WEEKEND' })]).toFixed(2)).toBe('100.00');
  });

  it('standard rate change size compares the hourly rate and every typed rate', () => {
    expect(standardRateChangePercent({ hourlyRate: 30, rates: null }, { hourlyRate: 27, rates: null }).toFixed(2)).toBe('10.00');
    expect(standardRateChangePercent(null, { hourlyRate: 27, rates: null }).toFixed(2)).toBe('100.00');
    expect(
      standardRateChangePercent({ hourlyRate: 30, rates: { wakingNightHourly: 20 } }, { hourlyRate: 30, rates: { wakingNightHourly: 25 } }).toFixed(2),
    ).toBe('25.00');
  });
});

describe('RP-07 charge card rates are never edited in place once used', () => {
  function setup(card: Record<string, unknown>, inUse: boolean) {
    const tx: any = {
      chargeCardRule: { deleteMany: jest.fn(), findMany: jest.fn(async () => [rule('25.00')]) },
      chargeCard: { update: jest.fn(async () => ({ id: 'c1', ...card })) },
    };
    const prisma: any = {
      chargeCard: { findFirst: jest.fn(async () => ({ id: 'c1', name: 'Private', code: 'PRV', status: 'ACTIVE', assignmentLevel: 'ORGANISATION_DEFAULT', assignmentTargetId: null, ...card })) },
      chargeCardRule: { findMany: jest.fn(async () => [rule('25.00')]) },
      chargeCardVersion: { findFirst: jest.fn(async () => ({ version: 1, effectiveFrom: new Date('2026-01-01') })) },
      visitReconciliation: { findFirst: jest.fn(async () => (inUse ? { id: 'vr' } : null)) },
      visitChargeShare: { findFirst: jest.fn(async () => null) },
      invoiceRunLine: { findFirst: jest.fn(async () => null) },
      $transaction: jest.fn(async (fn: any) => fn(tx)),
    };
    const approvals = { request: jest.fn(async () => ({ outcome: 'PENDING', request: { id: 'req-1' } })) };
    const orgScope = { fromRequestUser: () => ({ locationIds: null }), assertChargeCardAssignmentInScope: jest.fn(async () => undefined) };
    const svc = new ChargeCardsService(prisma, orgScope as never, approvals as never, { logAudit: jest.fn() } as never);
    return { svc, tx, approvals };
  }
  const actor: any = { id: 'maker', roles: [], permissions: [] };
  const newRates = [{ label: 'Weekday', dayType: 'WEEKDAY', chargeMethod: 'HOURLY_PRO_RATA', rateType: 'HOURLY', amount: 27.5 }] as never;

  it('a card that priced visits: the old rates stay, a new version is asked for approval with its effective date and size', async () => {
    const { svc, tx, approvals } = setup({}, true);
    const res = await svc.update('maker', 'c1', { rules: newRates, ratesEffectiveFrom: '2099-01-01', rateChangeNote: 'Annual uplift' } as never, undefined, actor);
    expect(tx.chargeCardRule.deleteMany).not.toHaveBeenCalled();
    expect(approvals.request).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        kind: 'RATE_CHANGE',
        subjectType: 'ChargeCard',
        measure: new Prisma.Decimal('10'),
        snapshot: expect.objectContaining({ fromVersion: 1, effectiveFrom: '2099-01-01', changeNote: 'Annual uplift' }),
        actorApproves: false,
      }),
    );
    expect(res.message).toContain('waiting for approval');
  });

  it('new rates cannot take effect in the past', async () => {
    const { svc } = setup({}, true);
    await expect(svc.update('maker', 'c1', { rules: newRates, ratesEffectiveFrom: '2020-01-01' } as never, undefined, actor)).rejects.toThrow(
      'today or later',
    );
  });

  it('a draft card that never priced anything has its rates replaced directly', async () => {
    const { svc, tx, approvals } = setup({ status: 'DRAFT' }, false);
    await svc.update('maker', 'c1', { rules: newRates } as never, undefined, actor);
    expect(tx.chargeCardRule.deleteMany).toHaveBeenCalled();
    expect(approvals.request).not.toHaveBeenCalled();
  });
});

describe('RP-07 standard quote rates are versions approved by someone else', () => {
  function setup(current: Record<string, unknown> | null) {
    const created: any[] = [];
    const tx: any = {
      quoteStandardRate: {
        findMany: jest.fn(async () => (current ? [current] : [])),
        findFirst: jest.fn(async () => (current ? { version: current.version } : null)),
        create: jest.fn(async ({ data }: any) => {
          const row = { id: `row-${created.length + 1}`, ...data, rates: data.rates === Prisma.DbNull ? null : data.rates };
          created.push(row);
          return row;
        }),
      },
    };
    const approvals = { register: jest.fn(), request: jest.fn(async () => ({ outcome: 'PENDING', request: { id: 'req' } })) };
    const svc = new QuoteStandardRatesService(tx as never, approvals as never);
    return { svc, tx, approvals, created };
  }
  const current = {
    id: 'v1',
    locationId: null,
    version: 1,
    hourlyRate: new Prisma.Decimal('30.00'),
    rates: null,
    status: 'ACTIVE',
    effectiveFrom: new Date('2026-01-01'),
  };
  const actor = { id: 'maker', roles: [], permissions: [] };

  it('a change is a new version waiting for approval; the version in force is not touched', async () => {
    const { svc, tx, approvals, created } = setup(current);
    const out = await svc.propose(tx, actor, [{ locationId: null, hourlyRate: 27, effectiveFrom: '2099-01-01' }]);
    expect(out).toEqual([{ locationId: null, outcome: 'PENDING' }]);
    expect(created[0]).toMatchObject({ version: 2, status: 'PENDING_APPROVAL', isActive: false, createdById: 'maker' });
    expect(approvals.request).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ kind: 'RATE_CHANGE', subjectType: 'QuoteStandardRate', measure: new Prisma.Decimal('10'), actorApproves: false }),
    );
  });

  it('the same rates again change nothing; an empty rate asks to withdraw the version in force', async () => {
    const { svc, tx, approvals, created } = setup(current);
    expect(await svc.propose(tx, actor, [{ locationId: null, hourlyRate: 30 }])).toEqual([{ locationId: null, outcome: 'UNCHANGED' }]);
    expect(created).toHaveLength(0);
    await svc.propose(tx, actor, [{ locationId: null, hourlyRate: null }]);
    expect(approvals.request).toHaveBeenCalledWith(tx, expect.objectContaining({ subjectId: 'v1', snapshot: expect.objectContaining({ action: 'WITHDRAW' }) }));
  });
});

describe('RP-07 quote approval', () => {
  it('a draft can no longer go straight to approved', () => {
    expect(canTransition('DRAFT', 'APPROVED')).toBe(false);
    expect(canTransition('DRAFT', 'PENDING_APPROVAL')).toBe(true);
    expect(canTransition('PENDING_APPROVAL', 'APPROVED')).toBe(true);
  });

  function setup(status: string) {
    const s = Object.create(QuotationsService.prototype) as QuotationsService;
    const version = { id: 'v-1', status, locationId: 'loc-1' };
    const tx: any = {
      enquiryQuotationVersion: {
        findUniqueOrThrow: jest.fn(async () => ({
          id: 'v-1',
          quotationId: 'q-1',
          versionNumber: 2,
          status: 'PENDING_APPROVAL',
          locationId: 'loc-1',
          hourlyRate: new Prisma.Decimal('27.00'),
          manualWeeklyTotal: null,
          weeklyTotal: new Prisma.Decimal('540.00'),
          oneOffTotal: new Prisma.Decimal('0'),
          clientWeeklyLiability: new Prisma.Decimal('540.00'),
          rates: null,
          pricingSnapshot: { a: 1 },
          submittedForApprovalById: 'coordinator',
          issuedById: 'coordinator',
          quotation: { quotationNumber: 'Q-0042', enquiryId: 'e-1', createdById: 'drafter' },
          extras: [],
        })),
      },
      auditLog: { findMany: jest.fn(async () => [{ userId: 'editor' }]) },
    };
    const approvals = { request: jest.fn(async () => ({ outcome: 'PENDING', request: { id: 'req' } })) };
    const standardRates = { inForce: jest.fn(async () => ({ hourlyRate: new Prisma.Decimal('30.00') })) };
    Object.assign(s as any, { approvals, standardRates });
    jest.spyOn(s as any, 'statusChange').mockImplementation(async (...args: any[]) => {
      const fn = args[5];
      await fn(tx, version, { convertedServiceUserId: null });
      return { message: 'Quotation updated', data: {} };
    });
    jest.spyOn(s as any, 'issue').mockResolvedValue({});
    jest.spyOn(s as any, 'move').mockResolvedValue(undefined);
    return { s, approvals };
  }

  it('approving asks through RP-37 with everyone who prepared the quote, and the discount below the standard rate', async () => {
    const { s, approvals } = setup('PENDING_APPROVAL');
    const res = await s.approve({ id: 'manager', roles: [], permissions: ['crm.quotes.approve'] } as never, 'e-1', 'q-1', 'v-1', 'ok');
    expect(approvals.request).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        kind: 'QUOTE',
        subjectId: 'v-1',
        actorApproves: true,
        preparedByIds: ['coordinator', 'coordinator', 'editor', 'drafter'],
        measure: new Prisma.Decimal('10'),
        snapshot: expect.objectContaining({ quotationNumber: 'Q-0042', weeklyTotal: '540.00', hourlyRate: '27.00' }),
      }),
    );
    expect(res.approval).toEqual({ outcome: 'PENDING' });
  });

  it('a sent or accepted quotation cannot be approved', async () => {
    const { s } = setup('SENT');
    await expect(s.approve({ id: 'manager' } as never, 'e-1', 'q-1', 'v-1', undefined)).rejects.toBeInstanceOf(ConflictException);
  });

  it('an automatic quote asks as the system (approved only within the policy)', async () => {
    const { s, approvals } = setup('DRAFT');
    jest.spyOn(s as any, 'create').mockResolvedValue({ data: { id: 'v-1', quotationId: 'q-1' } });
    (s as any).prisma = {
      enquiryQuotationVersion: {
        findUniqueOrThrow: jest.fn(async () => ({ status: 'PENDING_APPROVAL', weeklyTotal: new Prisma.Decimal('540'), quotation: { quotationNumber: 'Q-0042' } })),
      },
    };
    const out = await s.createApprovedFromReferral({ id: 'automation' } as never, 'e-1', {} as never, 'From the referral email');
    expect(approvals.request).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ system: true, actorApproves: false, preparedByIds: ['automation'] }));
    expect(out.approved).toBe(false);
  });
});
