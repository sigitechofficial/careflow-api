import { Module } from '@nestjs/common';
import { EmployeePersonalDetailsController } from './employee-personal-details.controller';
import { EmployeePersonalDetailsService } from './employee-personal-details.service';
import { EmployeeBecameActiveModule } from '../employees/employee-became-active.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { CarePoliciesModule } from '../care-policies/care-policies.module';
import { EmployeeMinimumAgeService } from './employee-minimum-age.service';

@Module({
  imports: [AuditLogsModule, CarePoliciesModule, EmployeeBecameActiveModule],
  controllers: [EmployeePersonalDetailsController],
  providers: [EmployeePersonalDetailsService, EmployeeMinimumAgeService],
  exports: [EmployeePersonalDetailsService, EmployeeMinimumAgeService],
})
export class EmployeePersonalDetailsModule {}

