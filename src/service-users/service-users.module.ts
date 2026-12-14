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
  ],
  controllers: [ServiceUsersController],
  providers: [ServiceUsersService, ServiceUserLeftCareService],
  exports: [ServiceUserLeftCareService],
})
export class ServiceUsersModule {}
