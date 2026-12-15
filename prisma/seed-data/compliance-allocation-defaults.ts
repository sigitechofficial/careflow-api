import { ComplianceAllocationMode, ComplianceCategory } from '@prisma/client';

/** Right to work and DBS: an expired or missing document stops the carer being put on visits. */
const BLOCK_CODES = new Set(['RIGHT_TO_WORK', 'DBS', 'DBS_CODE']);

/**
 * W-4: the rota block/warn a compliance type starts with in a NEW organisation (used only when the
 * seed creates the type, never on update, so an existing organisation's choices never change).
 * - Right to work (every RIGHT_TO_WORK document) and DBS: BLOCK. Employing someone without the
 *   right to work carries a civil penalty of up to £60,000 per worker.
 * - Training: WARN, so a lapsed course is flagged but the rota keeps working.
 * - Anything else: null (follows Settings › General › Compliance and allocation).
 */
export function newOrganisationAllocationMode(
  code: string | null | undefined,
  category: ComplianceCategory,
): ComplianceAllocationMode | null {
  if (category === ComplianceCategory.RIGHT_TO_WORK) return ComplianceAllocationMode.BLOCK;
  if (code && BLOCK_CODES.has(code.toUpperCase())) return ComplianceAllocationMode.BLOCK;
  if (category === ComplianceCategory.TRAINING) return ComplianceAllocationMode.WARN;
  return null;
}
