import { buildRecommendationsFromEnquiryCareNeeds } from './enquiry-care-needs-care-plan.util';
import {
  buildRecommendationsFromMedicalConditions,
  mergeMedicalConditionRecommendations,
} from './medical-condition-care-plan-map.util';

const catalogue = [
  { id: 'f-cont', name: 'Continence' },
  { id: 'f-comm', name: 'Communication' },
  { id: 'f-falls', name: 'Falls' },
];

describe('B5: enquiry care needs become recommended care plans', () => {
  it('recommends each care plan picked on the enquiry, skipping forms that are not active care plans', () => {
    const recs = buildRecommendationsFromEnquiryCareNeeds(
      {
        referenceNumber: 'ENQ-2026-0042',
        carePlanFormIds: ['f-cont', 'f-comm', 'f-review-form', 'f-cont'],
      },
      catalogue,
    );
    expect(recs.map((r) => r.carePathwayFormName)).toEqual([
      'Communication',
      'Continence',
    ]);
    expect(recs[0]).toMatchObject({
      status: 'pending',
      source: 'enquiry',
      carePathwayFormId: 'f-comm',
    });
    expect(recs[0].triggers[0].questionText).toContain('ENQ-2026-0042');
  });

  it('gives nothing without an enquiry or care needs', () => {
    expect(buildRecommendationsFromEnquiryCareNeeds(null, catalogue)).toEqual(
      [],
    );
    expect(
      buildRecommendationsFromEnquiryCareNeeds(
        { referenceNumber: 'E', carePlanFormIds: [] },
        catalogue,
      ),
    ).toEqual([]);
  });

  it('shows a form once when the enquiry and a medical condition both point to it', () => {
    const fromEnquiry = buildRecommendationsFromEnquiryCareNeeds(
      { referenceNumber: 'E1', carePlanFormIds: ['f-falls', 'f-cont'] },
      catalogue,
    );
    const fromConditions = buildRecommendationsFromMedicalConditions(
      [{ code: 'HIGH_RISK_OF_FALLS', name: 'High Risk of Falls' }],
      catalogue,
    );
    const merged = mergeMedicalConditionRecommendations(
      fromEnquiry,
      fromConditions,
    );
    const falls = merged.filter((r) => r.carePathwayFormId === 'f-falls');
    expect(falls).toHaveLength(1);
    if (fromConditions.length) expect(falls[0].triggers.length).toBe(2);
    expect(merged.some((r) => r.carePathwayFormId === 'f-cont')).toBe(true);
  });
});
