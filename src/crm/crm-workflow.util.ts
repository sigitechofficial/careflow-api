import { EnquiryStage } from '@prisma/client';

/** Open pipeline stages shown as board columns before a decision. */
export const OPEN_STAGES: EnquiryStage[] = [
  EnquiryStage.NEW,
  EnquiryStage.CONTACTED,
  EnquiryStage.ASSESSMENT,
  EnquiryStage.OFFER,
];

/** Stage transitions: see enquiry-stage.policy.ts (RP-05), applied by EnquiryStageService. */
