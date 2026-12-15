import { Module } from '@nestjs/common';
import { EmployeeEmploymentController } from './employee-employment.controller';
import { EmployeeEmploymentService } from './employee-employment.service';
import { RbacEmploymentSyncService } from './rbac-employment-sync.service';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { CarePoliciesModule } from '../care-policies/care-policies.module';
import { NationalInsuranceCheckService } from './national-insurance-check.service';

@Module({
  imports: [AuditLogsModule, CarePoliciesModule],
  controllers: [EmployeeEmploymentController],
  providers: [EmployeeEmploymentService, RbacEmploymentSyncService, NationalInsuranceCheckService],
  exports: [EmployeeEmploymentService, RbacEmploymentSyncService, NationalInsuranceCheckService],
})
export class EmployeeEmploymentModule {}

