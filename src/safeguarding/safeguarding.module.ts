import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { SafeguardingController } from './safeguarding.controller';
import { SafeguardingService } from './safeguarding.service';
import { SafeguardingInvestigationService } from './safeguarding-investigation.service';
import { OrganisationGeneralSettingsModule } from '../organisation-general-settings/organisation-general-settings.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { UsersModule } from '../users/users.module';
import { CarePoliciesModule } from '../care-policies/care-policies.module';
import { SafeguardingMissedVisitAlertsService } from './safeguarding-missed-visit-alerts.service';

@Module({
  imports: [
    PrismaModule,
    AuditLogsModule,
    OrganisationGeneralSettingsModule,
    NotificationsModule,
    UsersModule,
    CarePoliciesModule,
  ],
  controllers: [SafeguardingController],
  providers: [SafeguardingService, SafeguardingInvestigationService, SafeguardingMissedVisitAlertsService],
  exports: [SafeguardingService, SafeguardingMissedVisitAlertsService],
})
export class SafeguardingModule {}
