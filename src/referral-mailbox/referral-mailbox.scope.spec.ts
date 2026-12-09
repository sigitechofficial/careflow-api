/**
 * RP-02: the referral inbox is limited by branch. A branch user sees only emails placed in their
 * branches (or, until placed, in a mailbox whose default branch is theirs); every per-email action
 * 404s for another branch's email; settings show and accept only their own branches' rates and
 * coverage (403 for another branch, the all-branches rate or the organisation-wide automation).
 */
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import { ReferralMailboxService } from './referral-mailbox.service';
import { ReferralAutomationService } from './referral-automation.service';
import {
  referralSettingsChangesOutsideScope,
  type CurrentReferralSettings,
} from './referral-settings-scope.util';
import { normaliseRules } from './referral-rules.util';
import { normaliseScreening } from './referral-screening.util';

const branchA: any = { id: 'u-a', roles: ['Manager'], roleKeys: ['MANAGER'], permissions: [], accountKind: 'user', assignedLocationIds: ['loc-a'] };
const noBranches: any = { ...branchA, id: 'u-0', assignedLocationIds: [] };
const admin: any = { id: 'admin', roles: ['Admin'], roleKeys: ['ADMIN'], permissions: [], accountKind: 'user', assignedLocationIds: null };
const SCOPE_A = {
  OR: [{ locationId: { in: ['loc-a'] } }, { locationId: null, mailbox: { defaultLocationId: { in: ['loc-a'] } } }],
};

describe('Referral inbox branch scope (RP-02)', () => {
  let prisma: any;
  let service: ReferralMailboxService;

  beforeEach(() => {
    prisma = {
      referralEmail: {
        // The scoped lookup finds nothing (the email belongs to another branch).
        findFirst: jest.fn(() => Promise.resolve(null)),
        findUnique: jest.fn(() => Promise.resolve({ id: 'r-b', attachments: [], status: 'READ', enquiryId: null })),
        findMany: jest.fn(() => Promise.resolve([])),
        update: jest.fn(),
      },
      enquiry: { findMany: jest.fn(() => Promise.resolve([])) },
    };
    const crm = { create: jest.fn() };
    service = new ReferralMailboxService(
      prisma,
      {} as never,
      crm as never,
      {} as never,
      {} as never,
      {} as never,
      new OrgScopeService(prisma),
      { inForce: jest.fn(async () => null), overview: jest.fn(async () => ({ inForce: [], scheduled: [], pending: [], history: [] })), propose: jest.fn(async () => []) } as never,
    );
  });

  describe('list', () => {
    it('a branch user sees only their branches’ emails (placed, or unplaced in their branch’s mailbox)', async () => {
      await service.list(branchA, 'open');
      const where = prisma.referralEmail.findMany.mock.calls[0][0].where;
      expect(where.AND).toEqual([SCOPE_A]);
      expect(where.OR).toBeDefined(); // the "open" status filter is kept
    });

    it('a branch role with no branches sees nothing', async () => {
      await service.list(noBranches);
      expect(prisma.referralEmail.findMany.mock.calls[0][0].where.AND).toEqual([{ id: { in: [] } }]);
    });

    it('company-wide users see every email, unplaced ones included', async () => {
      await service.list(admin, 'open');
      expect(prisma.referralEmail.findMany.mock.calls[0][0].where.AND).toBeUndefined();
    });
  });

  it.each([
    ['detail', () => service.get(branchA, 'r-b')],
    ['attachment download', () => service.attachmentFile(branchA, 'r-b', 0)],
    ['attachment text', () => service.attachmentText(branchA, 'r-b', 0)],
    ['read again (AI)', () => service.readEmailForUser(branchA, 'r-b')],
    ['create enquiry', () => service.createEnquiry(branchA, 'r-b', 'loc-a')],
    ['dismiss', () => service.dismiss(branchA, 'r-b')],
  ])('%s: 404 for another branch’s email, nothing read or written', async (_n, call) => {
    await expect(call()).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.referralEmail.findFirst.mock.calls[0][0].where).toEqual({ id: 'r-b', AND: [SCOPE_A] });
    expect(prisma.referralEmail.findUnique).not.toHaveBeenCalled();
    expect(prisma.referralEmail.update).not.toHaveBeenCalled();
  });

  it('send reply and check again: 404 for another branch’s email', async () => {
    const automation = new ReferralAutomationService(
      prisma,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      new OrgScopeService(prisma),
      {} as never,
    );
    const send = jest.spyOn(automation, 'sendReply');
    const process = jest.spyOn(automation, 'process');
    await expect(automation.sendReplyForUser(branchA, 'r-b', { text: 'x' })).rejects.toBeInstanceOf(NotFoundException);
    await expect(automation.processForUser(branchA, 'r-b')).rejects.toBeInstanceOf(NotFoundException);
    expect(send).not.toHaveBeenCalled();
    expect(process).not.toHaveBeenCalled();
  });
});

describe('Referral settings branch scope (RP-02)', () => {
  const current: CurrentReferralSettings = {
    autoCreateEnquiry: true,
    autoReply: true,
    autoReplyDecisions: ['YES', 'POSSIBLY', 'NEED_INFO'],
    minNoticeDays: 2,
    answerPriceQuestions: true,
    availabilityMode: 'ANY_CARER_EACH_DAY',
    travelBufferMinutes: 15,
    copyRepliesTo: ['rm@example.test'],
    autoQuote: true,
    quoteValidDays: 30,
    unplacedLocationId: null,
    rules: normaliseRules(null),
    screening: normaliseScreening(null),
    standardRates: [
      { locationId: null, hourlyRate: 28, rates: null, notes: null },
      { locationId: 'loc-a', hourlyRate: 30, rates: null, notes: null },
      { locationId: 'loc-b', hourlyRate: 32, rates: null, notes: null },
    ],
    coverage: [
      { locationId: 'loc-a', localAuthorities: ['Croydon'], replyManagerName: 'A', replyManagerTitle: null, replyPhone: null, isActive: true },
      { locationId: 'loc-b', localAuthorities: ['Sutton'], replyManagerName: 'B', replyManagerTitle: null, replyPhone: null, isActive: true },
    ],
  };
  const branch = { locationIds: ['loc-a'], organisationWide: false };
  /** What the settings screen sends on save when nothing else changed. */
  const unchangedScreenSave = {
    autoCreateEnquiry: true,
    autoReply: true,
    autoReplyDecisions: ['YES', 'POSSIBLY', 'NEED_INFO'],
    minNoticeDays: 2,
    answerPriceQuestions: true,
    availabilityMode: 'ANY_CARER_EACH_DAY' as const,
    travelBufferMinutes: 15,
    copyRepliesTo: ['RM@example.test '],
    autoQuote: true,
    quoteValidDays: 30,
    unplacedLocationId: null,
    rules: normaliseRules(null),
    screening: normaliseScreening(null),
    standardRates: [{ locationId: null, hourlyRate: 28, rates: null, notes: null }],
  };

  it('a branch user may change their own branch’s rate and coverage', () => {
    expect(
      referralSettingsChangesOutsideScope(
        current,
        {
          ...unchangedScreenSave,
          standardRates: [...unchangedScreenSave.standardRates, { locationId: 'loc-a', hourlyRate: 31, rates: null }],
          coverage: [{ locationId: 'loc-a', localAuthorities: ['Croydon', 'Merton'] }],
        },
        branch,
      ),
    ).toEqual([]);
  });

  it('editing another branch’s rate or coverage is refused', () => {
    const refused = referralSettingsChangesOutsideScope(
      current,
      {
        standardRates: [{ locationId: 'loc-b', hourlyRate: 20, rates: null }],
        coverage: [{ locationId: 'loc-b', localAuthorities: [] }],
      },
      branch,
    );
    expect(refused).toEqual(['standard rates of branch loc-b', 'coverage of branch loc-b']);
  });

  it('removing another branch’s rate is refused; the all-branches rate and automation need organisation access', () => {
    expect(
      referralSettingsChangesOutsideScope(current, { standardRates: [{ locationId: 'loc-b', hourlyRate: null }] }, branch),
    ).toEqual(['standard rates of branch loc-b']);
    expect(
      referralSettingsChangesOutsideScope(current, { standardRates: [{ locationId: null, hourlyRate: 40 }] }, branch),
    ).toEqual(['the all-branches standard rate']);
    expect(referralSettingsChangesOutsideScope(current, { autoReply: false, minNoticeDays: 5 }, branch)).toEqual([
      'automation settings for every branch (autoReply, minNoticeDays)',
    ]);
  });

  it('organisation-wide users (company-wide or crm.mailboxes.manage) may change everything', () => {
    const dto = { autoReply: false, standardRates: [{ locationId: 'loc-b', hourlyRate: 20 }] };
    expect(referralSettingsChangesOutsideScope(current, dto, { locationIds: null, organisationWide: true })).toEqual([]);
    expect(referralSettingsChangesOutsideScope(current, dto, { locationIds: ['loc-a'], organisationWide: true })).toEqual([]);
  });

  describe('ReferralAutomationService', () => {
    function automationWith(settings: CurrentReferralSettings) {
      const prisma: any = { $transaction: jest.fn() };
      const automation = new ReferralAutomationService(
        prisma,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        new OrgScopeService(prisma),
        {} as never,
      );
      jest.spyOn(automation, 'settings').mockResolvedValue({ data: { id: 's1', ...settings } } as never);
      return { automation, prisma };
    }

    it('settings for a branch user show only their branches’ rows plus the all-branches rate', async () => {
      const { automation } = automationWith(current);
      const { data } = await automation.settingsFor(branchA);
      expect(data.coverage.map((c: { locationId: string }) => c.locationId)).toEqual(['loc-a']);
      expect(data.standardRates.map((r: { locationId: string | null }) => r.locationId)).toEqual([null, 'loc-a']);
    });

    it('update: 403 and nothing written for another branch’s rates', async () => {
      const { automation, prisma } = automationWith(current);
      await expect(
        automation.updateSettings(branchA, { standardRates: [{ locationId: 'loc-b', hourlyRate: 10 }] }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('update: a user holding crm.mailboxes.manage may change the automation for every branch', async () => {
      const { automation, prisma } = automationWith(current);
      await automation.updateSettings({ ...branchA, permissions: ['crm.mailboxes.manage'] }, { autoReply: false });
      expect(prisma.$transaction).toHaveBeenCalled();
    });
  });
});
