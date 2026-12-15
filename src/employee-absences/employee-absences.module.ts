import { Module } from '@nestjs/common';
import { EmployeeAbsencesController } from './employee-absences.controller';
import { EmployeeAbsencesService } from './employee-absences.service';
import { MailModule } from '../mail/mail.module';
import { CarePoliciesModule } from '../care-policies/care-policies.module';
import { ScheduleLifecycleImpactModule } from '../schedule-lifecycle-impact/schedule-lifecycle-impact.module';

@Module({
  imports: [MailModule, CarePoliciesModule, ScheduleLifecycleImpactModule],
  controllers: [EmployeeAbsencesController],
  providers: [EmployeeAbsencesService],
})
export class EmployeeAbsencesModule {}
