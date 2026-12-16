import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { OrganisationGeneralSettingsModule } from '../organisation-general-settings/organisation-general-settings.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { ServiceUserPortalModule } from '../service-user-portal/service-user-portal.module';
import { ServiceUsersController } from './service-users.controller';
import { ServiceUsersService } from './service-users.service';
import { CareStartReadinessModule } from '../care-start-readiness/care-start-readiness.module';
import { ScheduleLifecycleImpactModule } from '../schedule-lifecycle-impact/schedule-lifecycle-impact.module';
import { CarePoliciesModule } from '../care-policies/care-policies.module';
import { MailModule } from '../mail/mail.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ServiceUserArchiveJob } from './service-user-archive.job';
import { ServiceUserArchiveService } from './service-user-archive.service';
import { ServiceUserLeftCareService } from './service-user-left-care.service';

@Module({
  imports: [
    PrismaModule,
    AuditLogsModule,
    ServiceUserPortalModule,
    OrganisationGeneralSettingsModule,
    CareStartReadinessModule,
    ScheduleLifecycleImpactModule,
    CarePoliciesModule,
    MailModule,
    NotificationsModule,
  ],
  controllers: [ServiceUsersController],
  providers: [ServiceUsersService, ServiceUserLeftCareService, ServiceUserArchiveService, ServiceUserArchiveJob],
  exports: [ServiceUserLeftCareService],
})
export class ServiceUsersModule {}
