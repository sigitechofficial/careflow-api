import { Injectable } from '@nestjs/common';
import { OnCallTier } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CarePolicyService } from '../care-policies/care-policy.service';
import { OrganisationGeneralSettingsService } from '../organisation-general-settings/organisation-general-settings.service';
import { outOfHoursPeriods, uncoveredPeriods, type OfficeHours } from './on-call-cover.util';

export type OnCallCoverGap = {
  locationId: string;
  locationName: string;
  from: Date;
  to: Date;
};

export type OnCallCoverReport = {
  /** Care policies › Warn when on-call cover is missing; null = switched off (no gaps reported). */
  daysAhead: number | null;
  timeZone: string;
  gaps: OnCallCoverGap[];
};

/**
 * OC-1: out-of-office hours in the coming days with no first-line on-call shift, per branch.
 * Used by the On-call rota, Home and the office reminders job (which tells the managers).
 */
@Injectable()
export class OnCallCoverService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly carePolicies: CarePolicyService,
    private readonly orgSettings: OrganisationGeneralSettingsService,
  ) {}

  private async officeHours(locationId: string): Promise<OfficeHours> {
    const scope = { locationId };
    const [opens, closes, weekend] = await Promise.all([
      this.carePolicies.value<number>('ON_CALL_OFFICE_OPENS', scope),
      this.carePolicies.value<number>('ON_CALL_OFFICE_CLOSES', scope),
      this.carePolicies.value<string>('ON_CALL_WEEKEND_OFFICE', scope),
    ]);
    return { opens, closes, weekendOpen: weekend === 'OPEN' };
  }

  /**
   * Gaps from now for the settings' number of days, for these branches (null = every active branch).
   */
  async gaps(locationIds: string[] | null, now = new Date()): Promise<OnCallCoverReport> {
    const timeZone = await this.orgSettings.getOperationalTimezone();
    const daysAhead = await this.carePolicies.value<number | null>('ON_CALL_GAP_WARNING_DAYS');
    if (daysAhead == null) return { daysAhead: null, timeZone, gaps: [] };
    const until = new Date(now.getTime() + daysAhead * 86_400_000);
    // Gaps are reported whole (their real start and end), not cut at now or at the window's end,
    // so each gap stays the same from one check to the next (one notice per gap). Out of hours
    // never runs longer than a long weekend, so three days either side is enough to find the ends.
    const MARGIN = 3 * 86_400_000;
    const scanFrom = new Date(now.getTime() - MARGIN);
    const scanTo = new Date(until.getTime() + MARGIN);

    const branches = await this.prisma.location.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        ...(locationIds ? { id: { in: locationIds } } : {}),
      },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
    if (!branches.length) return { daysAhead, timeZone, gaps: [] };

    const shifts = await this.prisma.onCallShift.findMany({
      where: {
        deletedAt: null,
        tier: OnCallTier.FIRST_LINE,
        startsAt: { lt: scanTo },
        endsAt: { gt: scanFrom },
        OR: [{ locationId: null }, { locationId: { in: branches.map((b) => b.id) } }],
      },
      select: { locationId: true, startsAt: true, endsAt: true },
    });

    const gaps: OnCallCoverGap[] = [];
    for (const branch of branches) {
      const needed = outOfHoursPeriods(scanFrom, scanTo, await this.officeHours(branch.id), timeZone);
      const covering = shifts.filter((s) => s.locationId === null || s.locationId === branch.id);
      for (const gap of uncoveredPeriods(needed, covering)) {
        if (gap.to.getTime() <= now.getTime() || gap.from.getTime() >= until.getTime()) continue;
        gaps.push({ locationId: branch.id, locationName: branch.name, ...gap });
      }
    }
    gaps.sort((a, b) => a.from.getTime() - b.from.getTime() || a.locationName.localeCompare(b.locationName));
    return { daysAhead, timeZone, gaps };
  }
}
