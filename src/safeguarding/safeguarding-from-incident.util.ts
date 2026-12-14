import { SafeguardingCategory, SafeguardingRisk } from '@prisma/client';

/**
 * SG-1: an incident that is a safeguarding concern — its type is "Safeguarding Concern"
 * (category SAFEGUARDING) or its manager review marks it as one.
 */
export function incidentIsSafeguardingConcern(input: {
  categoryKey: string | null | undefined;
  reviewSafeguardingConcern?: boolean | null;
}): boolean {
  return (
    input.categoryKey === 'SAFEGUARDING' ||
    input.reviewSafeguardingConcern === true
  );
}

/** "Safeguarding Concern" incident subtypes and the register's categories. */
const SUBTYPE_CATEGORY: Record<string, SafeguardingCategory> = {
  PHYSICAL_ABUSE: SafeguardingCategory.PHYSICAL,
  DOMESTIC_ABUSE: SafeguardingCategory.DOMESTIC_ABUSE,
  SEXUAL_ABUSE: SafeguardingCategory.SEXUAL,
  EMOTIONAL_ABUSE: SafeguardingCategory.EMOTIONAL,
  FINANCIAL_ABUSE: SafeguardingCategory.FINANCIAL,
  MODERN_SLAVERY: SafeguardingCategory.MODERN_SLAVERY,
  DISCRIMINATORY_ABUSE: SafeguardingCategory.DISCRIMINATORY,
  ORGANISATIONAL_ABUSE: SafeguardingCategory.ORGANISATIONAL,
  NEGLECT: SafeguardingCategory.NEGLECT,
  SELF_NEGLECT: SafeguardingCategory.SELF_NEGLECT,
};

/** The case's category from the incident's subtype; any other incident type is "Other". */
export function safeguardingCategoryForIncident(input: {
  categoryKey: string | null | undefined;
  subtypeKey: string | null | undefined;
}): SafeguardingCategory {
  if (input.categoryKey === 'SAFEGUARDING' && input.subtypeKey) {
    return SUBTYPE_CATEGORY[input.subtypeKey] ?? SafeguardingCategory.OTHER;
  }
  return SafeguardingCategory.OTHER;
}

/** The case's risk from the incident's severity (High and Critical are High risk). */
export function safeguardingRiskForSeverity(
  severity: string | null | undefined,
): SafeguardingRisk {
  if (severity === 'LOW') return SafeguardingRisk.LOW;
  if (severity === 'HIGH' || severity === 'CRITICAL')
    return SafeguardingRisk.HIGH;
  return SafeguardingRisk.MEDIUM;
}
