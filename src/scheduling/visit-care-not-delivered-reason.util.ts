/**
 * Reasons when carer attended (visit stays COMPLETED) but care was not delivered.
 * All codes require notes for audit / ECM clarity.
 */

export const VISIT_CARE_NOT_DELIVERED_REASON_CODES = [
  'NO_ANSWER',
  'CLIENT_NOT_HOME',
  'CLIENT_IN_HOSPITAL',
  'CLIENT_DECEASED',
  'CLIENT_REFUSED',
  'UNSAFE_SITUATION',
  'OTHER',
] as const;

export type VisitCareNotDeliveredReasonCode =
  (typeof VISIT_CARE_NOT_DELIVERED_REASON_CODES)[number];

export type VisitCareNotDeliveredReasonMeta = {
  code: VisitCareNotDeliveredReasonCode;
  label: string;
  description: string;
  requiresNotes?: boolean;
};

export const VISIT_CARE_NOT_DELIVERED_REASONS: VisitCareNotDeliveredReasonMeta[] = [
  {
    // RC1 / D2: urgent. Nobody answered and the person was not seen, so they may need help.
    code: 'NO_ANSWER',
    label: 'No answer, person not seen',
    description: 'Nobody answered and the person was not seen. The office treats this as urgent.',
    requiresNotes: true,
  },
  {
    code: 'CLIENT_NOT_HOME',
    label: 'Client not at home',
    description:
      'The person is known to be out and safe (for example, family say they are away). If you do not know they are safe, choose "No answer, person not seen".',
    requiresNotes: true,
  },
  {
    code: 'CLIENT_IN_HOSPITAL',
    label: 'Client in hospital',
    description: 'Client was in hospital when the carer attended.',
    requiresNotes: true,
  },
  {
    code: 'CLIENT_DECEASED',
    label: 'Client deceased',
    description: 'Client was found deceased or reported deceased for this visit.',
    requiresNotes: true,
  },
  {
    code: 'CLIENT_REFUSED',
    label: 'Client refused care',
    description: 'Client was present but refused care.',
    requiresNotes: true,
  },
  {
    code: 'UNSAFE_SITUATION',
    label: 'Unsafe situation',
    description: 'Carer could not safely deliver care (environment, risk, or threat).',
    requiresNotes: true,
  },
  {
    code: 'OTHER',
    label: 'Other',
    description: 'Reason not listed — notes required.',
    requiresNotes: true,
  },
];

const CODE_SET = new Set<string>(VISIT_CARE_NOT_DELIVERED_REASON_CODES);

export function isVisitCareNotDeliveredReasonCode(
  value: string | null | undefined,
): value is VisitCareNotDeliveredReasonCode {
  return Boolean(value && CODE_SET.has(value));
}

export function visitCareNotDeliveredReasonLabel(
  code: string | null | undefined,
): string | null {
  if (!code) return null;
  return VISIT_CARE_NOT_DELIVERED_REASONS.find((r) => r.code === code)?.label ?? code;
}

export type CareNotDeliveredRecord = {
  reasonCode: string | null;
  reasonLabel: string | null;
  notes: string | null;
};

/**
 * Care not delivered (D1), from one place. The NOT_DELIVERED status and the typed visit columns
 * are the record; job metadata (`careNotDelivered*`) is read only for rows written before the
 * typed columns existed. Returns null when care was delivered.
 */
export function resolveCareNotDelivered(input: {
  jobStatus?: string | null;
  visitStatus?: string | null;
  notDeliveredReasonCode?: string | null;
  notDeliveredNotes?: string | null;
  metadata?: unknown;
}): CareNotDeliveredRecord | null {
  const meta =
    input.metadata && typeof input.metadata === 'object' && !Array.isArray(input.metadata)
      ? (input.metadata as Record<string, unknown>)
      : {};
  const metaReason =
    typeof meta.careNotDeliveredReasonCode === 'string' ? meta.careNotDeliveredReasonCode : null;
  const byStatus =
    input.visitStatus === 'NOT_DELIVERED' || input.jobStatus === 'NOT_DELIVERED';
  if (!byStatus && meta.careNotDelivered !== true && !metaReason) return null;

  const typedReason = input.notDeliveredReasonCode?.trim() || null;
  const reasonCode = typedReason ?? metaReason;
  const metaLabel =
    typeof meta.careNotDeliveredReasonLabel === 'string' ? meta.careNotDeliveredReasonLabel : null;
  const metaNotes =
    typeof meta.careNotDeliveredNotes === 'string' ? meta.careNotDeliveredNotes.trim() : '';
  return {
    reasonCode,
    reasonLabel: typedReason
      ? visitCareNotDeliveredReasonLabel(typedReason)
      : (metaLabel ?? visitCareNotDeliveredReasonLabel(reasonCode)),
    notes: input.notDeliveredNotes?.trim() || metaNotes || null,
  };
}
