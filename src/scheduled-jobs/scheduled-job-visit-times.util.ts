/**
 * RT4 (run 25): a job's planned times are stored on the job and again on each of its visits. Moving
 * the job must move its visits, or the carer app, ECM and pay read a visit at the old time.
 *
 * A visit that matched the old job window takes the new window. Any other visit (a part of a longer
 * job) moves by the same amount as the job start and keeps its own length.
 */
export function movedVisitTimes(input: {
  previousJob: { start: Date; end: Date | null };
  nextJob: { start: Date; end: Date | null };
  visit: { start: Date; end: Date | null };
}): { start: Date; end: Date | null } | null {
  const { previousJob, nextJob, visit } = input;
  const sameTime = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null);
  if (sameTime(previousJob.start, nextJob.start) && sameTime(previousJob.end, nextJob.end)) return null;
  if (sameTime(visit.start, previousJob.start) && sameTime(visit.end, previousJob.end)) {
    return { start: nextJob.start, end: nextJob.end };
  }
  const shiftMs = nextJob.start.getTime() - previousJob.start.getTime();
  if (shiftMs === 0) return null;
  return {
    start: new Date(visit.start.getTime() + shiftMs),
    end: visit.end ? new Date(visit.end.getTime() + shiftMs) : null,
  };
}
