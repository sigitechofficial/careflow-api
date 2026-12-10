import { VisitTimingThresholdsModule } from '../scheduling/visit-timing-thresholds.module';
import { Module, forwardRef } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { ScheduledJobsController } from './scheduled-jobs.controller';
import { ScheduledJobsService } from './scheduled-jobs.service';
import { EcmModule } from '../ecm/ecm.module';
import { JobAllocationsModule } from '../job-allocations/job-allocations.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { CareStartReadinessModule } from '../care-start-readiness/care-start-readiness.module';

@Module({
  imports: [VisitTimingThresholdsModule, 
    PrismaModule,
    AuditLogsModule,
    forwardRef(() => EcmModule),
    forwardRef(() => JobAllocationsModule),
    NotificationsModule,
    CareStartReadinessModule,
  ],
  controllers: [ScheduledJobsController],
  providers: [ScheduledJobsService],
  exports: [ScheduledJobsService],
})
export class ScheduledJobsModule {}
