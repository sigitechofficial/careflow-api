import { EnquiryStage, type Prisma } from '@prisma/client';

/**
 * A4 (option a): a person can have several enquiries over time (a re-referral is linked to their
 * existing record), but at most one OPEN enquiry (database index
 * Enquiry_convertedServiceUserId_open_key). Code that needs "the" enquiry of a person picks it with
 * these rules instead of an arbitrary first row.
 */
export const CLOSED_ENQUIRY_STAGES: EnquiryStage[] = [
  EnquiryStage.WON,
  EnquiryStage.LOST,
];

export const openEnquiryWhere = (
  serviceUserId: string,
): Prisma.EnquiryWhereInput => ({
  convertedServiceUserId: serviceUserId,
  deletedAt: null,
  stage: { notIn: CLOSED_ENQUIRY_STAGES },
});

/** Newest first: the order every person → enquiry lookup reads in. */
export const personEnquiryOrder: Prisma.EnquiryOrderByWithRelationInput[] = [
  { createdAt: 'desc' },
  { id: 'desc' },
];

/** The person's current enquiry from rows read newest first: the open one, else the latest. */
export function pickPersonEnquiry<
  T extends {
    convertedServiceUserId: string | null;
    stage?: EnquiryStage | null;
  },
>(rows: T[], serviceUserId: string): T | null {
  const mine = rows.filter((r) => r.convertedServiceUserId === serviceUserId);
  return (
    mine.find((r) => r.stage && !CLOSED_ENQUIRY_STAGES.includes(r.stage)) ??
    mine[0] ??
    null
  );
}
