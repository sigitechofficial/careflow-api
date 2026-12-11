import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { EcmThresholdLookupsService } from '../ecm/ecm-threshold-lookups.service';
import { VisitTimingThresholdsService } from './visit-timing-thresholds.service';

/**
 * Lightweight on purpose (Prisma only), so visit views can use the same thresholds as the clock-out
 * gate without importing EcmModule and its dependencies.
 */
@Module({
  imports: [PrismaModule],
  providers: [EcmThresholdLookupsService, VisitTimingThresholdsService],
  exports: [VisitTimingThresholdsService],
})
export class VisitTimingThresholdsModule {}
