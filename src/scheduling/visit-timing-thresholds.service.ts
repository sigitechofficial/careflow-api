import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { EcmThresholdLookupsService } from '../ecm/ecm-threshold-lookups.service';
import {
  orgSettingsToEcmLayer,
  resolveEcmSettings,
} from '../ecm/ecm-settings-resolver.util';
import type { VisitDurationTolerances } from './visit-delivery-assessment.util';

/** What a visit's timing and length are judged by (pass to assessVisitDelivery / ...FromJobLike). */
export type VisitTimingThresholds = {
  orgLateAlertMinutes: number | null;
  orgGlobalToleranceMinutes: number | null;
  durationTolerances: VisitDurationTolerances;
};

/**
 * RT8 / D53: one source for the thresholds a visit is judged by, resolved as the ECM verdict
 * resolves them (platform lookups, then organisation settings). The carer clock-out gate, the
 * carer app's check, the office visit detail, schedule timelines and employee visit lists all use
 * this, so "late" and "overrun" mean the same everywhere. Time-critical slots change only the
 * arrival tolerance, which the assessment reads from the slot itself, so these are per
 * organisation and one lookup per request is enough.
 */
@Injectable()
export class VisitTimingThresholdsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly lookups: EcmThresholdLookupsService,
  ) {}

  async current(): Promise<VisitTimingThresholds> {
    const platform = await this.lookups.toPlatformLayer();
    const org = await this.prisma.organisationGeneralSettings.findFirst({
      select: {
        domLateVisitAlertMinutes: true,
        domGlobalToleranceMinutes: true,
        domGeofenceDistanceMeters: true,
        domGeofenceToleranceMeters: true,
      },
    });
    const resolved = resolveEcmSettings({
      platform,
      organisation: orgSettingsToEcmLayer(org),
    });
    return {
      orgLateAlertMinutes: org?.domLateVisitAlertMinutes ?? null,
      orgGlobalToleranceMinutes: org?.domGlobalToleranceMinutes ?? null,
      durationTolerances: {
        shortVisitToleranceMinutes: resolved.shortVisitToleranceMinutes,
        shortVisitTolerancePercent: resolved.shortVisitTolerancePercent,
        longVisitToleranceMinutes: resolved.longVisitToleranceMinutes,
        excessiveOverrunMinutes: resolved.excessiveOverrunMinutes,
      },
    };
  }
}
