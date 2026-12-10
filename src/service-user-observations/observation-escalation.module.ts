import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { CareAlertsModule } from '../care-alerts/care-alerts.module';
import { ObservationEscalationService } from './observation-escalation.service';
import { ObservationThresholdsService } from './observation-thresholds.service';

/** Server-side grading and escalation of observations (RC15). */
@Module({
  imports: [PrismaModule, CareAlertsModule],
  providers: [ObservationEscalationService, ObservationThresholdsService],
  exports: [ObservationEscalationService, ObservationThresholdsService],
})
export class ObservationEscalationModule {}
