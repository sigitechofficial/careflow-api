import type { InitialAssessmentStatus } from '@prisma/client';

/**
 * RP-09: the assessment prerequisite after a quote is accepted. Done only when the initial assessment
 * is submitted or reviewed; a booked visit whose time has passed is not an assessment. The detail
 * tells staff the next step (record the visit outcome, book again, submit the assessment).
 */
export function assessmentPrerequisite(
  enquiry: { assessmentAt: Date | null; assessmentOutcome: 'ATTENDED' | 'NO_SHOW' | null },
  iaStatus: InitialAssessmentStatus | null,
  now: Date = new Date(),
): { done: boolean; detail: string } {
  const done = iaStatus === 'SUBMITTED' || iaStatus === 'REVIEWED';
  const visitPassed = Boolean(enquiry.assessmentAt && enquiry.assessmentAt.getTime() <= now.getTime());
  const detail =
    iaStatus === 'REVIEWED'
      ? 'Initial assessment reviewed'
      : iaStatus === 'SUBMITTED'
        ? 'Initial assessment submitted · awaiting manager review'
        : enquiry.assessmentOutcome === 'NO_SHOW'
          ? 'Assessment visit did not happen · book it again'
          : iaStatus
            ? 'Initial assessment in progress, not yet submitted'
            : enquiry.assessmentOutcome === 'ATTENDED'
              ? 'Assessment visit attended · submit the initial assessment'
              : visitPassed
                ? 'Assessment visit date passed · record the outcome'
                : enquiry.assessmentAt
                  ? 'Assessment booked, not yet carried out'
                  : 'No assessment booked';
  return { done, detail };
}
