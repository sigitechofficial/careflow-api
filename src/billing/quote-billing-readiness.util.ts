import { Prisma } from '@prisma/client';
import { planQuoteFundingLines, type QuoteFundingRowLike } from './quote-billing-carry-over.util';

/**
 * What must be true on an accepted quote before it can become someone's billing (RP-19):
 *
 * - CLIENT_PAYER_MISSING — the client pays some of the care, so the paying person or family must be
 *   named on the quote with a way to reach them and an invoice address. It is never taken from the
 *   enquiry contact: on a referral that is the referring professional, and even on a family enquiry
 *   the caller is not necessarily the payer.
 * - FUNDING_TYPE_MISMATCH — the enquiry says a council, the NHS or a direct payment funds the care,
 *   but the quote has no such payer, so converting would bill the client for all of it. Cleared by
 *   adding the third-party payer to the quote, or by someone who approves funding recording why the
 *   client pays.
 */

/** Billing funding types paid by a third party (FundingType.code, via the enquiry's funding route). */
export const THIRD_PARTY_FUNDING_TYPE_CODES: ReadonlySet<string> = new Set([
  'LOCAL_AUTHORITY',
  'NHS',
  'DIRECT_PAYMENT',
  'MIXED',
]);

export type ClientPayerContact = {
  name: string | null;
  relationship: string | null;
  email: string | null;
  phone: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  town: string | null;
  postcode: string | null;
};

export type QuoteBillingBlocker = {
  code: 'CLIENT_PAYER_MISSING' | 'FUNDING_TYPE_MISMATCH';
  message: string;
  /** CLIENT_PAYER_MISSING: the details still needed, in words. */
  missing?: string[];
};

export type QuoteBillingReadiness = {
  ready: boolean;
  blockers: QuoteBillingBlocker[];
  /** The client pays at least part of the care (a private funding line will be created). */
  clientShare: boolean;
  /** The enquiry's funding type is council / NHS / direct payment / mixed. */
  thirdPartyExpected: boolean;
  clientPaysReason: string | null;
};

const filled = (v: string | null | undefined) => Boolean(v?.trim());

/** The payer details an invoice needs, still missing (empty = complete). */
export function missingClientPayerDetails(p: ClientPayerContact): string[] {
  const missing: string[] = [];
  if (!filled(p.name)) missing.push('name of the person or family who pays');
  if (!filled(p.relationship)) missing.push('their relationship to the person (Self if they pay themselves)');
  if (!filled(p.email) && !filled(p.phone)) missing.push('an email or phone number');
  if (!filled(p.addressLine1) || !filled(p.postcode)) missing.push('an invoice address with postcode');
  return missing;
}

export function clientPayerOf(v: {
  clientPayerName: string | null;
  clientPayerRelationship: string | null;
  clientPayerEmail: string | null;
  clientPayerPhone: string | null;
  clientPayerAddressLine1: string | null;
  clientPayerAddressLine2: string | null;
  clientPayerTown: string | null;
  clientPayerPostcode: string | null;
}): ClientPayerContact {
  return {
    name: v.clientPayerName,
    relationship: v.clientPayerRelationship,
    email: v.clientPayerEmail,
    phone: v.clientPayerPhone,
    addressLine1: v.clientPayerAddressLine1,
    addressLine2: v.clientPayerAddressLine2,
    town: v.clientPayerTown,
    postcode: v.clientPayerPostcode,
  };
}

export function assessQuoteBillingReadiness(input: {
  /** FundingType.code behind the enquiry's funding route (null when not recorded). */
  enquiryFundingTypeCode: string | null;
  enquiryFundingTypeName: string | null;
  fundings: QuoteFundingRowLike[];
  fundingCategory: string;
  weeklyTotal: Prisma.Decimal | number;
  clientWeeklyLiability: Prisma.Decimal | number;
  clientPayer: ClientPayerContact;
  clientPaysReason: string | null;
}): QuoteBillingReadiness {
  const blockers: QuoteBillingBlocker[] = [];
  const plan = planQuoteFundingLines({
    fundings: input.fundings,
    fundingCategory: input.fundingCategory,
    weeklyTotal: input.weeklyTotal,
    clientWeeklyLiability: input.clientWeeklyLiability,
  });
  const clientShare = plan.lines.some((l) => l.payerType === 'PRIVATE_CLIENT');
  const thirdPartyExpected = !!input.enquiryFundingTypeCode && THIRD_PARTY_FUNDING_TYPE_CODES.has(input.enquiryFundingTypeCode);
  const thirdPartyOnQuote = input.fundings.some(
    (f) => f.payerType !== 'PRIVATE_CLIENT' && new Prisma.Decimal(f.amount).gt(0),
  );

  if (thirdPartyExpected && !thirdPartyOnQuote && !filled(input.clientPaysReason)) {
    blockers.push({
      code: 'FUNDING_TYPE_MISMATCH',
      message: `The enquiry's funding type is "${input.enquiryFundingTypeName ?? input.enquiryFundingTypeCode}", but the quote has no council, NHS or other funder, so the client would be billed for all of the care. Add the funder to the quote (revise it), or record why the client pays.`,
    });
  }
  if (clientShare) {
    const missing = missingClientPayerDetails(input.clientPayer);
    if (missing.length) {
      blockers.push({
        code: 'CLIENT_PAYER_MISSING',
        message: `The client pays ${thirdPartyOnQuote ? 'part' : 'all'} of the care, but who pays is not recorded: ${missing.join(', ')}.`,
        missing,
      });
    }
  }
  return {
    ready: blockers.length === 0,
    blockers,
    clientShare,
    thirdPartyExpected,
    clientPaysReason: input.clientPaysReason?.trim() || null,
  };
}

/**
 * A starting point for the payer form — only on a family / self enquiry, never on a referral (whose
 * contact is the referring professional). Staff still confirm it; nothing is saved from it.
 */
export function suggestedClientPayer(enquiry: {
  kind: string;
  contactName: string | null;
  contactRelationship: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
}): Pick<ClientPayerContact, 'name' | 'relationship' | 'email' | 'phone'> | null {
  if (enquiry.kind === 'REFERRAL' || !filled(enquiry.contactName)) return null;
  return {
    name: enquiry.contactName!.trim(),
    relationship: enquiry.contactRelationship?.trim() || null,
    email: enquiry.contactEmail?.trim() || null,
    phone: enquiry.contactPhone?.trim() || null,
  };
}
