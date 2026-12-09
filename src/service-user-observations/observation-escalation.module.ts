import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { CareAlertsModule } from '../care-alerts/care-alerts.module';
import { ObservationEscalationService } from './observation-escalation.service';

/** Server-side grading and escalation of observations (RC15). */
@Module({
  imports: [PrismaModule, CareAlertsModule],
  providers: [ObservationEscalationService],
  exports: [ObservationEscalationService],
})
export class ObservationEscalationModule {}
