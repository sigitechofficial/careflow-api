import { matchMedicationAllergies } from './medication-allergy-match.util';

describe('matchMedicationAllergies', () => {
  it('flags every penicillin for a penicillin allergy (JRY-134)', () => {
    for (const med of ['Amoxicillin 500mg capsules', 'Flucloxacillin 250mg', 'Co-amoxiclav 625mg tablets', 'Phenoxymethylpenicillin 250mg']) {
      expect(matchMedicationAllergies(med, ['Penicillin'])).toEqual([
        { allergy: 'Penicillin', kind: 'direct', classLabel: 'Penicillins' },
      ]);
    }
  });

  it('flags a class member when the allergy names another member', () => {
    expect(matchMedicationAllergies('Ibuprofen 400mg', ['Aspirin'])[0]).toMatchObject({ kind: 'direct' });
    expect(matchMedicationAllergies('Co-codamol 30/500', ['Codeine'])[0]).toMatchObject({ kind: 'direct' });
  });

  it('reports a cephalosporin as a caution, not a direct match, for a penicillin allergy', () => {
    expect(matchMedicationAllergies('Cefalexin 500mg', ['Penicillin'])).toEqual([
      { allergy: 'Penicillin', kind: 'caution', classLabel: 'Penicillins' },
    ]);
  });

  it('keeps the plain name match and does not match unrelated medicines', () => {
    expect(matchMedicationAllergies('Latex-free gloves', ['Latex'])[0]).toMatchObject({ kind: 'direct', classLabel: null });
    expect(matchMedicationAllergies('Paracetamol 500mg', ['Penicillin', 'Aspirin'])).toEqual([]);
    expect(matchMedicationAllergies('Metformin 500mg', [])).toEqual([]);
  });

  it('matches whole words only', () => {
    expect(matchMedicationAllergies('Codeine linctus', ['Code'])).toEqual([]);
  });
});
