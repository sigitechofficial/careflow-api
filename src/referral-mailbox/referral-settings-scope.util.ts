import { normaliseQuoteRates } from '../crm/quotations/quote-pricing.util';
import { normaliseRules, type ReferralRules } from './referral-rules.util';
import { normaliseScreening } from './referral-screening.util';
import { EMAIL_RE } from './referral-reply-mime.util';

/** Permission for organisation-level referral inbox configuration (mailboxes, automation for every branch). */
export const CRM_MAILBOXES_MANAGE = 'crm.mailboxes.manage';

/** What staff can send to POST /referral-mailbox/settings. */
export type ReferralSettingsUpdate = {
  autoCreateEnquiry?: boolean;
  autoReply?: boolean;
  autoReplyDecisions?: string[];
  minNoticeDays?: number;
  answerPriceQuestions?: boolean;
  availabilityMode?: 'SAME_CARER' | 'ANY_CARER_EACH_DAY';
  travelBufferMinutes?: number;
  copyRepliesTo?: string[];
  autoQuote?: boolean;
  quoteValidDays?: number;
  unplacedLocationId?: string | null;
  rules?: ReferralRules;
  screening?: unknown;
  standardRates?: Array<{ locationId: string | null; hourlyRate: number | null; rates?: unknown; notes?: string | null; effectiveFrom?: string | null }>;
  coverage?: Array<{
    locationId: string;
    localAuthorities: string[];
    replyManagerName?: string | null;
    replyManagerTitle?: string | null;
    replyPhone?: string | null;
    isActive?: boolean;
  }>;
};

/** The stored settings as `ReferralAutomationService.settings()` returns them (unfiltered). */
export type CurrentReferralSettings = {
  autoCreateEnquiry: boolean;
  autoReply: boolean;
  autoReplyDecisions: string[];
  minNoticeDays: number;
  answerPriceQuestions: boolean;
  availabilityMode: string;
  travelBufferMinutes: number;
  copyRepliesTo: string[];
  autoQuote: boolean;
  quoteValidDays: number;
  unplacedLocationId: string | null;
  rules: unknown;
  screening: unknown;
  standardRates: Array<{ locationId: string | null; hourlyRate: number; rates: unknown; notes: string | null }>;
  coverage: Array<{
    locationId: string;
    localAuthorities: string[];
    replyManagerName: string | null;
    replyManagerTitle: string | null;
    replyPhone: string | null;
    isActive: boolean;
  }>;
};

/** Who is saving: `locationIds` null = company-wide; `organisationWide` = company-wide or holds crm.mailboxes.manage. */
export type ReferralSettingsActorScope = { locationIds: string[] | null; organisationWide: boolean };

const VALID_AUTO_REPLY = new Set(['YES', 'POSSIBLY', 'NEED_INFO']);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const trimOrNull = (v: string | null | undefined) => v?.trim() || null;
const normEmails = (list: string[]) =>
  [...new Set(list.map((x) => x.trim().toLowerCase()).filter((x) => EMAIL_RE.test(x)))].sort();

/**
 * The organisation-wide settings fields the update would actually change. The settings screen sends
 * every field on save, so only a real change counts (compared exactly as `updateSettings` would write it).
 */
export function changedOrganisationFields(current: CurrentReferralSettings, dto: ReferralSettingsUpdate): string[] {
  const changed: string[] = [];
  const check = (key: string, provided: boolean, next: unknown, now: unknown) => {
    if (provided && !same(next, now)) changed.push(key);
  };
  check('autoCreateEnquiry', dto.autoCreateEnquiry !== undefined, dto.autoCreateEnquiry, current.autoCreateEnquiry);
  check('autoReply', dto.autoReply !== undefined, dto.autoReply, current.autoReply);
  check(
    'autoReplyDecisions',
    Boolean(dto.autoReplyDecisions),
    [...(dto.autoReplyDecisions ?? []).filter((d) => VALID_AUTO_REPLY.has(d))].sort(),
    [...current.autoReplyDecisions].sort(),
  );
  check('minNoticeDays', dto.minNoticeDays !== undefined, clamp(dto.minNoticeDays ?? 0, 0, 60), current.minNoticeDays);
  check('answerPriceQuestions', dto.answerPriceQuestions !== undefined, dto.answerPriceQuestions, current.answerPriceQuestions);
  check('availabilityMode', Boolean(dto.availabilityMode), dto.availabilityMode, current.availabilityMode);
  check(
    'travelBufferMinutes',
    dto.travelBufferMinutes !== undefined,
    clamp(Math.round(dto.travelBufferMinutes ?? 0), 0, 90),
    current.travelBufferMinutes,
  );
  check('copyRepliesTo', Boolean(dto.copyRepliesTo), normEmails(dto.copyRepliesTo ?? []), normEmails(current.copyRepliesTo));
  check('autoQuote', dto.autoQuote !== undefined, dto.autoQuote, current.autoQuote);
  check(
    'quoteValidDays',
    dto.quoteValidDays !== undefined,
    clamp(Math.round(dto.quoteValidDays ?? 1), 1, 180),
    current.quoteValidDays,
  );
  check('unplacedLocationId', dto.unplacedLocationId !== undefined, dto.unplacedLocationId || null, current.unplacedLocationId);
  check('rules', Boolean(dto.rules), normaliseRules(dto.rules), normaliseRules(current.rules));
  check('screening', Boolean(dto.screening), normaliseScreening(dto.screening), normaliseScreening(current.screening));
  return changed;
}

/** Standard-rate rows the update would add, change or remove (keyed by branch; null = all branches). */
export function changedRateBranches(current: CurrentReferralSettings, dto: ReferralSettingsUpdate): Array<string | null> {
  const out: Array<string | null> = [];
  for (const r of dto.standardRates ?? []) {
    const locationId = r.locationId ?? null;
    const existing = current.standardRates.find((x) => (x.locationId ?? null) === locationId);
    const removing = r.hourlyRate == null || !(r.hourlyRate > 0);
    if (removing) {
      if (existing) out.push(locationId);
      continue;
    }
    const changed =
      !existing ||
      Math.round(r.hourlyRate! * 100) / 100 !== existing.hourlyRate ||
      !same(normaliseQuoteRates(r.rates) ?? null, normaliseQuoteRates(existing.rates) ?? null) ||
      trimOrNull(r.notes) !== (existing.notes ?? null);
    if (changed) out.push(locationId);
  }
  return out;
}

/** Branch coverage rows the update would add or change. */
export function changedCoverageBranches(current: CurrentReferralSettings, dto: ReferralSettingsUpdate): string[] {
  const out: string[] = [];
  for (const c of dto.coverage ?? []) {
    const existing = current.coverage.find((x) => x.locationId === c.locationId);
    const next = {
      localAuthorities: [...new Set(c.localAuthorities.map((x) => x.trim()).filter(Boolean))],
      replyManagerName: trimOrNull(c.replyManagerName),
      replyManagerTitle: trimOrNull(c.replyManagerTitle),
      replyPhone: trimOrNull(c.replyPhone),
      isActive: c.isActive ?? true,
    };
    const now = existing && {
      localAuthorities: existing.localAuthorities,
      replyManagerName: existing.replyManagerName,
      replyManagerTitle: existing.replyManagerTitle,
      replyPhone: existing.replyPhone,
      isActive: existing.isActive,
    };
    if (!same(next, now)) out.push(c.locationId);
  }
  return out;
}

/**
 * RP-02: what this user may not change. Organisation-wide users may change everything. A branch user
 * may change only their own branches' standard rates and coverage; the all-branches rate and the
 * automation settings (which apply to every branch) need organisation-wide access. Empty = allowed.
 */
export function referralSettingsChangesOutsideScope(
  current: CurrentReferralSettings,
  dto: ReferralSettingsUpdate,
  actor: ReferralSettingsActorScope,
): string[] {
  if (actor.organisationWide || actor.locationIds === null) return [];
  const held = new Set(actor.locationIds);
  const refused: string[] = [];
  const orgFields = changedOrganisationFields(current, dto);
  if (orgFields.length) refused.push(`automation settings for every branch (${orgFields.join(', ')})`);
  for (const locationId of changedRateBranches(current, dto)) {
    if (locationId === null) refused.push('the all-branches standard rate');
    else if (!held.has(locationId)) refused.push(`standard rates of branch ${locationId}`);
  }
  for (const locationId of changedCoverageBranches(current, dto)) {
    if (!held.has(locationId)) refused.push(`coverage of branch ${locationId}`);
  }
  return refused;
}
