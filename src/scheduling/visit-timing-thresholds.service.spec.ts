import { VisitTimingThresholdsService } from './visit-timing-thresholds.service';
import { ECM_PLATFORM_DEFAULTS } from '../ecm/ecm-timing.util';
import type { EcmThresholdLookupsService } from '../ecm/ecm-threshold-lookups.service';
import type { PrismaService } from '../prisma/prisma.service';

/** D53: one source for the thresholds visits are judged by (clock-out gate, office views, lists). */
describe('VisitTimingThresholdsService', () => {
  function build(
    platform: Record<string, number>,
    org: Record<string, number | null> | null,
  ) {
    const prisma = {
      organisationGeneralSettings: {
        findFirst: jest.fn().mockResolvedValue(org),
      },
    };
    const lookups = {
      toPlatformLayer: jest
        .fn()
        .mockResolvedValue({ ...ECM_PLATFORM_DEFAULTS, ...platform }),
    };
    return new VisitTimingThresholdsService(
      prisma as unknown as PrismaService,
      lookups as unknown as EcmThresholdLookupsService,
    );
  }

  it('uses the platform ECM duration thresholds and the organisation late tolerance', async () => {
    const t = await build(
      { longVisitToleranceMinutes: 20 },
      { domLateVisitAlertMinutes: 10, domGlobalToleranceMinutes: null },
    ).current();
    expect(t.orgLateAlertMinutes).toBe(10);
    expect(t.orgGlobalToleranceMinutes).toBeNull();
    expect(t.durationTolerances.longVisitToleranceMinutes).toBe(20);
    expect(t.durationTolerances.shortVisitToleranceMinutes).toBe(
      ECM_PLATFORM_DEFAULTS.shortVisitToleranceMinutes,
    );
  });

  it('works with no organisation settings row', async () => {
    const t = await build({}, null).current();
    expect(t.orgLateAlertMinutes).toBeNull();
    expect(t.durationTolerances.longVisitToleranceMinutes).toBe(
      ECM_PLATFORM_DEFAULTS.longVisitToleranceMinutes,
    );
  });
});
