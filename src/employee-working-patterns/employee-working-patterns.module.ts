import { Module } from '@nestjs/common';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { EmployeeWorkingPatternsController } from './employee-working-patterns.controller';
import { EmployeeWorkingPatternsService } from './employee-working-patterns.service';
import { OrganisationGeneralSettingsModule } from '../organisation-general-settings/organisation-general-settings.module';

@Module({
  imports: [OrganisationGeneralSettingsModule, AuditLogsModule, NotificationsModule],
  controllers: [EmployeeWorkingPatternsController],
  providers: [EmployeeWorkingPatternsService],
})
export class EmployeeWorkingPatternsModule {}

