import { Prisma } from '@prisma/client';
import { InitialAssessmentStatus as PrismaStatus } from '@prisma/client';

export type CareActivationEvaluation = {
  eligible: boolean;
  approvedForCareStart: boolean;
  careStartConditions: string | null;
  blockers: string[];
};

function metaObject(metadata: Prisma.JsonValue | null | undefined): Record<string, unknown> {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return {};
  return metadata as Record<string, unknown>;
}

function blocksCareActivation(message: string): boolean {
  const m = message.toLowerCase();
  return m.includes('no response procedure') || m.includes('cannot activate care');
}

export function careActivationBlockedFromValidation(blocks: { message: string }[]): boolean {
  return blocks.some((b) => blocksCareActivation(b.message));
}

/** A3: the validation messages (rules) that stop care starting, e.g. "No response procedure not agreed …". */
export function careActivationBlockReasons(blocks: { message: string }[]): string[] {
  return [...new Set(blocks.filter((b) => blocksCareActivation(b.message)).map((b) => b.message))];
}

/** How a blocking rule is shown to staff: it names the rule that failed. */
export function careActivationBlockerText(reason: string): string {
  return `Care activation blocked: ${reason}`;
}

export function evaluateCareActivation(params: {
  status: PrismaStatus;
  metadata: Prisma.JsonValue | null | undefined;
}): CareActivationEvaluation {
  const meta = metaObject(params.metadata);
  const approvedForCareStart = meta.approvedForCareStart === true;
  const careStartConditions =
    typeof meta.careStartConditions === 'string' && meta.careStartConditions.trim()
      ? meta.careStartConditions.trim()
      : null;
  const blockers: string[] = [];

  if (params.status !== PrismaStatus.REVIEWED) {
    blockers.push('Assessment must be manager-reviewed before care package activation');
  }
  if (!approvedForCareStart) {
    blockers.push('Manager has not approved care start');
  }
  if (meta.careActivationBlocked === true) {
    const reasons = Array.isArray(meta.careActivationBlockedReasons)
      ? meta.careActivationBlockedReasons.filter((r): r is string => typeof r === 'string' && r.trim() !== '')
      : [];
    if (reasons.length) {
      blockers.push(...reasons.map(careActivationBlockerText));
    } else {
      // Submitted before the rule was stored: the only rule that sets this flag is the no response
      // procedure (section 13.5), or an answer saying care cannot be activated.
      blockers.push(
        careActivationBlockerText('the no response procedure is not agreed (section 13.5), or an answer says care cannot be activated'),
      );
    }
  }
  if (meta.managerReviewRequired === true && params.status === PrismaStatus.SUBMITTED) {
    blockers.push('Manager review required before care can start');
  }

  const finance = meta.financeSupport;
  if (finance && typeof finance === 'object' && !Array.isArray(finance)) {
    const row = finance as Record<string, unknown>;
    if (row.required === true && row.consentRecorded !== true) {
      blockers.push('Finance support consent not recorded');
    }
    if (row.staffHandleCash === true && row.managerApprovalRequired !== true) {
      blockers.push('Cash handling requires manager approval');
    }
  }

  return {
    eligible: blockers.length === 0,
    approvedForCareStart,
    careStartConditions,
    blockers,
  };
}
