import { Module } from '@nestjs/common';
import { CarePoliciesModule } from '../care-policies/care-policies.module';
import { PrismaModule } from '../prisma/prisma.module';
import { CareAlertsModule } from '../care-alerts/care-alerts.module';
import { CareChartChecksJob } from './care-chart-checks.job';
import { CareChartSummaryService } from './care-chart-summary.service';
import { ObservationEscalationService } from './observation-escalation.service';
import { ObservationThresholdsService } from './observation-thresholds.service';

/** Server-side grading and escalation of observations (RC15). */
@Module({
  imports: [PrismaModule, CareAlertsModule, CarePoliciesModule],
  providers: [
    ObservationEscalationService,
    ObservationThresholdsService,
    CareChartSummaryService,
    CareChartChecksJob,
  ],
  exports: [ObservationEscalationService, ObservationThresholdsService, CareChartSummaryService],
})
export class ObservationEscalationModule {}
