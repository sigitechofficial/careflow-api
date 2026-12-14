import { CarerWeeklyHoursModule } from '../employee-hours-approvals/carer-weekly-hours.module';
import { Module } from '@nestjs/common';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { SpecialVisitsController } from './special-visits.controller';
import { SpecialVisitsService } from './special-visits.service';
import { ServiceUserVisitPlansModule } from '../service-user-visit-plans/service-user-visit-plans.module';

@Module({
  imports: [ServiceUserVisitPlansModule, CarerWeeklyHoursModule, AuditLogsModule],
  controllers: [SpecialVisitsController],
  providers: [SpecialVisitsService],
})
export class SpecialVisitsModule {}
