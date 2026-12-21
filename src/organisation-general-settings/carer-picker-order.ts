/** SET-2: how carers who fit a visit equally well are ordered in carer lists. NAME is the original order. */
export const CARER_PICKER_ORDERS = ['NAME', 'FREE_HOURS', 'CONTINUITY', 'DISTANCE'] as const;
export type CarerPickerOrder = (typeof CARER_PICKER_ORDERS)[number];
