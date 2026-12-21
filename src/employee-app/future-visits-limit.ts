import { addDaysToOperationalIso } from '../common/utils/operational-day.util';

type SettingsReader = { organisationGeneralSettings: { findFirst: (args: object) => Promise<unknown> } };

/**
 * SET-2 "Future visits in the Care app" (`domFutureVisitsDays`): the last day whose visits carers see.
 * 0 = no limit (null).
 */
export async function lastVisibleVisitDay(db: SettingsReader, today: string): Promise<string | null> {
  const row = (await db.organisationGeneralSettings.findFirst({ select: { domFutureVisitsDays: true } })) as {
    domFutureVisitsDays?: number;
  } | null;
  const days = row?.domFutureVisitsDays ?? 0;
  return days > 0 ? addDaysToOperationalIso(today, days) : null;
}
