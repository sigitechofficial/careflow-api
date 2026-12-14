/**
 * Learning dashboard helpers (redesign 1 Dec 2026). Pure functions so the counting rules are tested.
 */

export type CertificateForExpiry = {
  id: string;
  employeeId: string;
  courseId: string;
  status: string;
  expiresAt: Date | null;
};

/**
 * Certificates that leave a carer out of date today: expired (by status or by date) and not replaced by a
 * valid certificate for the same course. One per carer + course (the latest expiry), so old renewals are
 * not counted twice. Revoked / superseded certificates are never passed in.
 */
export function currentlyExpiredCertificates<T extends CertificateForExpiry>(
  certs: T[],
  now: Date,
): T[] {
  const key = (c: T) => `${c.employeeId}:${c.courseId}`;
  const stillValid = new Set(
    certs
      .filter(
        (c) =>
          c.status === 'ACTIVE' && (c.expiresAt == null || c.expiresAt >= now),
      )
      .map(key),
  );
  const latestExpired = new Map<string, T>();
  for (const c of certs) {
    const expired =
      c.status === 'EXPIRED' ||
      (c.status === 'ACTIVE' && c.expiresAt != null && c.expiresAt < now);
    if (!expired || stillValid.has(key(c))) continue;
    const prev = latestExpired.get(key(c));
    if (
      !prev ||
      (c.expiresAt?.getTime() ?? 0) > (prev.expiresAt?.getTime() ?? 0)
    )
      latestExpired.set(key(c), c);
  }
  return [...latestExpired.values()];
}

export type CompletionGroup = {
  id: string;
  title: string;
  assigned: number;
  completed: number;
};

/** Lowest completion first; ties go to the bigger outstanding count, then title. Fully done / empty groups left out. */
export function lowestCompletion(groups: CompletionGroup[], limit = 5) {
  return groups
    .filter((g) => g.assigned > 0 && g.completed < g.assigned)
    .map((g) => ({
      ...g,
      outstanding: g.assigned - g.completed,
      percent: Math.round((g.completed / g.assigned) * 100),
    }))
    .sort(
      (a, b) =>
        a.completed / a.assigned - b.completed / b.assigned ||
        b.outstanding - a.outstanding ||
        a.title.localeCompare(b.title),
    )
    .slice(0, limit);
}

export type AttentionIssue = 'ALL' | 'OVERDUE' | 'EXPIRED';

/** Carers with the most issues first, then by name. The issue filter keeps carers with that kind of issue. */
export function rankAttentionCarers<
  T extends { name: string; overdue: number; expired: number },
>(carers: T[], issue: AttentionIssue): T[] {
  const weight = (c: T) =>
    issue === 'OVERDUE'
      ? c.overdue
      : issue === 'EXPIRED'
        ? c.expired
        : c.overdue + c.expired;
  return carers
    .filter((c) => weight(c) > 0)
    .sort((a, b) => weight(b) - weight(a) || a.name.localeCompare(b.name));
}
