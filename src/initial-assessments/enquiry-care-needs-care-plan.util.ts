import type { CarePlanRecommendation } from './initial-assessment-care-plan.util';
import type { CarePlanCatalogueRow } from './initial-assessment-care-plan-area-map.util';

/**
 * B5: the care needs picked on the person's enquiry (Enquiry.carePlanFormIds) become "Recommended"
 * care plans for them, until a plan is started or the recommendation is decided. Only forms that are
 * active care plans in the catalogue count; anything else picked on the enquiry is skipped.
 */
export function buildRecommendationsFromEnquiryCareNeeds(
  enquiry: { referenceNumber: string; carePlanFormIds: string[] } | null,
  catalogue: CarePlanCatalogueRow[],
): CarePlanRecommendation[] {
  if (!enquiry?.carePlanFormIds.length) return [];
  const byId = new Map(catalogue.map((f) => [f.id, f] as const));
  const out: CarePlanRecommendation[] = [];
  for (const formId of new Set(enquiry.carePlanFormIds)) {
    const form = byId.get(formId);
    if (!form) continue;
    out.push({
      id: `enquiry-${form.id}`,
      carePlanArea: form.name,
      sectionNumber: 0,
      sectionTitle: 'Enquiry',
      title: `${form.name} — care need on the enquiry`,
      triggerCount: 1,
      triggers: [
        {
          questionId: `enquiry-care-need:${form.id}`,
          questionText: `Care need picked on enquiry ${enquiry.referenceNumber}`,
        },
      ],
      status: 'pending',
      carePathwayFormId: form.id,
      carePathwayFormName: form.name,
      source: 'enquiry',
    });
  }
  return out.sort((a, b) =>
    (a.carePathwayFormName ?? '').localeCompare(b.carePathwayFormName ?? ''),
  );
}
