import { EmployeeComplianceStatus, type Prisma } from '@prisma/client';
import { calculateComplianceStatus } from './compliance-status.calculator';

/** `RoleTask.sourceType` of "a staff document needs approval"; `sourceId` is the EmployeeCompliance id. */
export const STAFF_DOCUMENT_REVIEW_TASK_SOURCE = 'STAFF_DOCUMENT_REVIEW';
/** What a person needs to approve a staff document. Notices and tasks follow it, whichever roles hold it. */
export const STAFF_DOCUMENT_APPROVE_PERMISSION = 'employees.compliance.verify';
/** Notes written on the task when the document is decided; My tasks reads the decision back from them. */
export const APPROVED_TASK_NOTE = 'Approved';
export const REJECTED_TASK_NOTE = 'Rejected';

export type ReviewableCompliance = {
  submittedAt: Date | null;
  verifiedAt: Date | null;
  rejectedAt: Date | null;
  issueDate: Date | null;
  expiryDate: Date | null;
  isNoLongerRequired: boolean;
  documentUrl: string | null;
  complianceType: { hasExpiry: boolean; requiresDocument: boolean; requiresVerification: boolean } | null;
  requirement: { renewalBeforeDays: number } | null;
  /** Not deleted. */
  documents: Array<{ uploadedById: string | null; uploadedAt: Date }>;
};

/** The item's status today, from its dates, decision and files. */
export function complianceStatusOf(row: ReviewableCompliance): EmployeeComplianceStatus {
  return calculateComplianceStatus(
    row,
    row.complianceType,
    row.requirement?.renewalBeforeDays ?? 30,
    (row.documents?.length ?? 0) > 0,
  );
}

/** A file the carer sent from the app (it has no office uploader) that nobody has decided on since. */
export function hasUncheckedCarerFile(row: Pick<ReviewableCompliance, 'verifiedAt' | 'rejectedAt' | 'documents'>): boolean {
  const decided = Math.max(row.verifiedAt?.getTime() ?? 0, row.rejectedAt?.getTime() ?? 0);
  return (row.documents ?? []).some((d) => d.uploadedById === null && d.uploadedAt.getTime() > decided);
}

/**
 * Does someone have to approve this item now? Either it is waiting for its first decision, or the carer sent a new
 * file for one already decided or expired (a renewed DBS, say). The old approval still counts meanwhile, so sending
 * a renewal never stops a carer working.
 */
export function awaitsApproval(row: ReviewableCompliance): boolean {
  if (row.isNoLongerRequired || row.complianceType?.requiresVerification === false) return false;
  return complianceStatusOf(row) === EmployeeComplianceStatus.PENDING_REVIEW || hasUncheckedCarerFile(row);
}

/**
 * The carer sent a file for this item and nobody has decided on it yet. The status may still say Valid: an
 * approval already given counts until the new file is decided (DU5, 21 Dec 2026). Types that need no approval
 * are never decided, so they never count.
 */
export function newFileInReview(
  row: Pick<ReviewableCompliance, 'isNoLongerRequired' | 'complianceType' | 'verifiedAt' | 'rejectedAt' | 'documents'>,
): boolean {
  if (row.isNoLongerRequired || row.complianceType?.requiresVerification === false) return false;
  return hasUncheckedCarerFile(row);
}

export type TaskDecision = 'APPROVED' | 'REJECTED' | null;

/** What was decided, read back from the closed task's note. */
export function decisionFromTaskNote(note: string | null | undefined): TaskDecision {
  if (note === APPROVED_TASK_NOTE) return 'APPROVED';
  if (note === REJECTED_TASK_NOTE || note?.startsWith(`${REJECTED_TASK_NOTE}: `)) return 'REJECTED';
  return null;
}

/** How to close the tasks of an item that no longer waits: decided since they were raised, or no longer needed. */
export function closeTasksWith(
  row: {
    verifiedAt: Date | null;
    verifiedById: string | null;
    rejectedAt: Date | null;
    rejectedById: string | null;
    rejectionReason: string | null;
  } | null,
  raisedAt: Date,
): Pick<Prisma.RoleTaskUncheckedUpdateInput, 'status' | 'completedAt' | 'completedById' | 'note'> {
  if (row?.rejectedAt && row.rejectedAt >= raisedAt) {
    const reason = row.rejectionReason?.trim();
    return {
      status: 'DONE',
      completedAt: row.rejectedAt,
      completedById: row.rejectedById,
      note: (reason ? `${REJECTED_TASK_NOTE}: ${reason}` : REJECTED_TASK_NOTE).slice(0, 1000),
    };
  }
  if (row?.verifiedAt && row.verifiedAt >= raisedAt) {
    return { status: 'DONE', completedAt: row.verifiedAt, completedById: row.verifiedById, note: APPROVED_TASK_NOTE };
  }
  return { status: 'CANCELLED', completedAt: null, completedById: null, note: 'No longer needs approval' };
}
