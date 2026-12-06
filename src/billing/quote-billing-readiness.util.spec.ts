import { assessQuoteBillingReadiness, missingClientPayerDetails, suggestedClientPayer, type ClientPayerContact } from './quote-billing-readiness.util';

const payer: ClientPayerContact = {
  name: 'David Hughes',
  relationship: 'Son',
  email: 'd@example.test',
  phone: null,
  addressLine1: '5 Oak Road',
  addressLine2: null,
  town: 'Ashford',
  postcode: 'TN23 1AB',
};
const none: ClientPayerContact = { name: null, relationship: null, email: null, phone: null, addressLine1: null, addressLine2: null, town: null, postcode: null };
const council = { id: 'f1', payerType: 'LOCAL_AUTHORITY' as const, payerName: 'Council', funderId: 'c', reference: null, method: 'PERCENTAGE' as const, amount: 100, status: 'CONFIRMED' as const, weeklyAmount: 300, sortOrder: 0 };
const base = { fundings: [], fundingCategory: 'PRIVATE', weeklyTotal: 300, clientWeeklyLiability: 300, clientPayer: payer };

describe('quote billing readiness (RP-19 follow-up)', () => {
  it('needs a named payer with contact and invoice address whenever the client pays something', () => {
    expect(assessQuoteBillingReadiness(base)).toMatchObject({ ready: true, clientShare: true });
    const r = assessQuoteBillingReadiness({ ...base, clientPayer: none });
    expect(r.ready).toBe(false);
    expect(r.blockers[0]).toMatchObject({ code: 'CLIENT_PAYER_MISSING' });
    expect(missingClientPayerDetails({ ...payer, email: null, phone: '01233' })).toEqual([]);
    expect(missingClientPayerDetails({ ...payer, postcode: ' ' })).toEqual(['an invoice address with postcode']);
  });

  it('needs no client payer when third parties pay it all', () => {
    expect(assessQuoteBillingReadiness({ ...base, fundingCategory: 'MIXED', fundings: [council], clientWeeklyLiability: 0, clientPayer: none })).toMatchObject({ ready: true, clientShare: false });
  });

  it('suggests the enquiry contact as payer only on a family / self enquiry, never on a referral', () => {
    const contact = { contactName: 'Priya Shah', contactRelationship: null, contactEmail: 'priya@council.test', contactPhone: null };
    expect(suggestedClientPayer({ kind: 'REFERRAL', ...contact })).toBeNull();
    expect(suggestedClientPayer({ kind: 'ENQUIRY', ...contact, contactName: 'Susan Hughes', contactRelationship: 'Daughter' })).toEqual({
      name: 'Susan Hughes', relationship: 'Daughter', email: 'priya@council.test', phone: null,
    });
  });
});
