/**
 * Medicine ↔ allergy check by drug class (JRY-134). A recorded allergy to a class or to one member
 * of it matches every member, so a penicillin allergy flags Amoxicillin, Flucloxacillin and
 * Co-amoxiclav. Names are matched as whole words, case-insensitively, against the medicine name.
 *
 * The class list is maintained here until medicines are coded against dm+d (JRY-60), when the
 * check should move to dm+d VTM / class relationships. Cross-sensitivities that need clinical
 * judgement (penicillin → cephalosporins) are reported as "caution", not as a direct match.
 */
type DrugClass = { key: string; label: string; aliases: string[]; members: string[]; caution?: string[] };

const CLASSES: DrugClass[] = [
  {
    key: 'penicillins',
    label: 'Penicillins',
    aliases: ['penicillin', 'penicillins', 'beta-lactam', 'beta lactam'],
    members: [
      'amoxicillin', 'amoxycillin', 'ampicillin', 'flucloxacillin', 'phenoxymethylpenicillin', 'benzylpenicillin',
      'co-amoxiclav', 'coamoxiclav', 'augmentin', 'piperacillin', 'tazocin', 'pivmecillinam', 'temocillin', 'penicillin v', 'penicillin g',
    ],
    caution: ['cefalexin', 'cephalexin', 'cefuroxime', 'ceftriaxone', 'cefaclor', 'cefadroxil', 'cefixime', 'cefotaxime', 'ceftazidime'],
  },
  {
    key: 'cephalosporins',
    label: 'Cephalosporins',
    aliases: ['cephalosporin', 'cephalosporins'],
    members: ['cefalexin', 'cephalexin', 'cefuroxime', 'ceftriaxone', 'cefaclor', 'cefadroxil', 'cefixime', 'cefotaxime', 'ceftazidime'],
  },
  {
    key: 'nsaids',
    label: 'NSAIDs (including aspirin)',
    aliases: ['nsaid', 'nsaids', 'non-steroidal', 'anti-inflammatory', 'aspirin'],
    members: ['aspirin', 'ibuprofen', 'naproxen', 'diclofenac', 'mefenamic acid', 'celecoxib', 'etoricoxib', 'indometacin', 'indomethacin', 'ketoprofen', 'meloxicam', 'piroxicam', 'nurofen', 'voltarol'],
  },
  {
    key: 'sulfonamides',
    label: 'Sulfonamide antibiotics',
    aliases: ['sulfonamide', 'sulfonamides', 'sulphonamide', 'sulphonamides', 'sulpha', 'sulfa'],
    members: ['co-trimoxazole', 'cotrimoxazole', 'septrin', 'sulfamethoxazole', 'sulfasalazine', 'sulphasalazine', 'sulfadiazine'],
  },
  {
    key: 'opioids',
    label: 'Opioids',
    aliases: ['opioid', 'opioids', 'opiate', 'opiates', 'morphine'],
    members: ['morphine', 'codeine', 'co-codamol', 'cocodamol', 'dihydrocodeine', 'tramadol', 'oxycodone', 'fentanyl', 'buprenorphine', 'tapentadol', 'pethidine', 'oramorph', 'zomorph'],
  },
  {
    key: 'tetracyclines',
    label: 'Tetracyclines',
    aliases: ['tetracycline', 'tetracyclines'],
    members: ['doxycycline', 'lymecycline', 'minocycline', 'oxytetracycline', 'tetracycline'],
  },
  {
    key: 'macrolides',
    label: 'Macrolides',
    aliases: ['macrolide', 'macrolides'],
    members: ['erythromycin', 'clarithromycin', 'azithromycin'],
  },
];

const norm = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
const hasWord = (haystack: string, needle: string) => norm(haystack).includes(norm(needle));

export type MedicationAllergyMatch = {
  allergy: string;
  /** 'direct': the medicine is the allergen or in its class. 'caution': a known cross-sensitivity. */
  kind: 'direct' | 'caution';
  classLabel: string | null;
};

/** Every recorded allergy the medicine conflicts with, by name or by class. */
export function matchMedicationAllergies(medicationName: string, allergies: string[]): MedicationAllergyMatch[] {
  const out: MedicationAllergyMatch[] = [];
  for (const raw of allergies) {
    const allergy = raw?.trim();
    if (!allergy) continue;
    // Same name either way round ("Penicillin V" allergy vs "Penicillin V 250mg tablets").
    if (hasWord(medicationName, allergy)) {
      out.push({ allergy, kind: 'direct', classLabel: null });
      continue;
    }
    let matched = false;
    for (const c of CLASSES) {
      const allergyNamesClass = c.aliases.some((a) => hasWord(allergy, a)) || c.members.some((m) => hasWord(allergy, m));
      if (!allergyNamesClass) continue;
      if (c.members.some((m) => hasWord(medicationName, m)) || c.aliases.some((a) => hasWord(medicationName, a))) {
        out.push({ allergy, kind: 'direct', classLabel: c.label });
        matched = true;
        break;
      }
      if (c.caution?.some((m) => hasWord(medicationName, m))) {
        out.push({ allergy, kind: 'caution', classLabel: c.label });
        matched = true;
        break;
      }
    }
    if (matched) continue;
  }
  return out;
}

export function describeAllergyMatches(matches: MedicationAllergyMatch[]): string {
  return matches
    .map((m) =>
      m.kind === 'caution'
        ? `recorded ${m.allergy} allergy (possible cross-sensitivity with ${m.classLabel})`
        : m.classLabel
          ? `recorded ${m.allergy} allergy (${m.classLabel})`
          : `recorded ${m.allergy} allergy`,
    )
    .join('; ');
}
