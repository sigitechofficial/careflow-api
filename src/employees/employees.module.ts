import { VisitTimingThresholdsModule } from '../scheduling/visit-timing-thresholds.module';
import { Module } from '@nestjs/common';
import { EmployeesController } from './employees.controller';
import { EmployeesService } from './employees.service';
import { EmployeePortalAccountsService } from './employee-portal-accounts.service';
import { EmployeeVisitsService } from './employee-visits.service';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { ScheduleLifecycleImpactModule } from '../schedule-lifecycle-impact/schedule-lifecycle-impact.module';
import { OrganisationGeneralSettingsModule } from '../organisation-general-settings/organisation-general-settings.module';
import { EmployeeBecameActiveModule } from './employee-became-active.module';
import { ComplianceReportsModule } from '../compliance-reports/compliance-reports.module';
import { EmployeePersonalDetailsModule } from '../employee-personal-details/employee-personal-details.module';

@Module({
  imports: [VisitTimingThresholdsModule, AuditLogsModule, ScheduleLifecycleImpactModule, OrganisationGeneralSettingsModule, ComplianceReportsModule, EmployeePersonalDetailsModule, EmployeeBecameActiveModule],
  controllers: [EmployeesController],
  providers: [EmployeesService, EmployeePortalAccountsService, EmployeeVisitsService],
  exports: [EmployeesService, EmployeePortalAccountsService, EmployeeVisitsService],
})
export class EmployeesModule {}

