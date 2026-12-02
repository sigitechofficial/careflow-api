/**
 * "First Last" search (1 Dec 2026): Learning searches matched first name OR last name only, so a full
 * name such as "Priya Sharma" found nobody. This adds one extra match: first word in the first name and
 * the rest in the last name. Returns [] for one-word searches, so existing matches are unchanged.
 */
export function fullNameMatch(term: string) {
  const parts = term.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return [];
  return [
    {
      AND: [
        { firstName: { contains: parts[0], mode: 'insensitive' as const } },
        { lastName: { contains: parts.slice(1).join(' '), mode: 'insensitive' as const } },
      ],
    },
  ];
}
