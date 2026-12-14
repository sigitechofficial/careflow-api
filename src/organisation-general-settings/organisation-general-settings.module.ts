import { Module } from '@nestjs/common';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { OrganisationGeneralSettingsController } from './organisation-general-settings.controller';
import { OrganisationGeneralSettingsService } from './organisation-general-settings.service';

@Module({
  imports: [AuditLogsModule],
  controllers: [OrganisationGeneralSettingsController],
  providers: [OrganisationGeneralSettingsService],
  exports: [OrganisationGeneralSettingsService],
})
export class OrganisationGeneralSettingsModule {}
