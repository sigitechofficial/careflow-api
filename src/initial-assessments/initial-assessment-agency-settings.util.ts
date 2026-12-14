export type InitialAssessmentAgencySettings = {
  blockWithoutEmergencyContact: boolean;
  blockWithoutNoResponseProcedure: boolean;
  managerReviewWaterlowThreshold: number;
  notifyManagersOnHighRiskSubmit: boolean;
  requireAssessorSignOff: boolean;
  requireNextReviewDate: boolean;
  /** Settings › Pre-assessment (organisation): consent and sign-off may be skipped on an incomplete submit. */
  allowSubmitWithoutConsentAndSignOff: boolean;
  /** Settings › Pre-assessment (organisation): the reviewer must not be the person who submitted it. */
  reviewerMustDifferFromAssessor: boolean;
};

export const DEFAULT_INITIAL_ASSESSMENT_AGENCY_SETTINGS: InitialAssessmentAgencySettings = {
  blockWithoutEmergencyContact: true,
  blockWithoutNoResponseProcedure: true,
  managerReviewWaterlowThreshold: 15,
  notifyManagersOnHighRiskSubmit: true,
  requireAssessorSignOff: true,
  requireNextReviewDate: true,
  allowSubmitWithoutConsentAndSignOff: false,
  reviewerMustDifferFromAssessor: true,
};

export function getInitialAssessmentAgencySettings(): InitialAssessmentAgencySettings {
  return { ...DEFAULT_INITIAL_ASSESSMENT_AGENCY_SETTINGS };
}

/**
 * The agency settings with the organisation's own choices (Settings › General › Pre-assessment):
 * the reviewer rule and whether consent / sign-off may be skipped. Missing row = the defaults.
 */
export async function loadInitialAssessmentAgencySettings(client: {
  organisationGeneralSettings: {
    findFirst(args: {
      select: { preAssessmentReviewerMustDiffer: true; preAssessmentAllowNoConsentSignOff: true };
    }): Promise<{ preAssessmentReviewerMustDiffer: boolean; preAssessmentAllowNoConsentSignOff: boolean } | null>;
  };
}): Promise<InitialAssessmentAgencySettings> {
  const row = await client.organisationGeneralSettings.findFirst({
    select: { preAssessmentReviewerMustDiffer: true, preAssessmentAllowNoConsentSignOff: true },
  });
  return {
    ...getInitialAssessmentAgencySettings(),
    ...(row
      ? {
          reviewerMustDifferFromAssessor: row.preAssessmentReviewerMustDiffer,
          allowSubmitWithoutConsentAndSignOff: row.preAssessmentAllowNoConsentSignOff,
        }
      : {}),
  };
}
