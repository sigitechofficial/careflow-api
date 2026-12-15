import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { OnCallController } from './on-call.controller';
import { OnCallService } from './on-call.service';
import { OnCallCoverService } from './on-call-cover.service';
import { CarePoliciesModule } from '../care-policies/care-policies.module';
import { OrganisationGeneralSettingsModule } from '../organisation-general-settings/organisation-general-settings.module';

@Module({
  imports: [PrismaModule, AuditLogsModule, CarePoliciesModule, OrganisationGeneralSettingsModule],
  controllers: [OnCallController],
  providers: [OnCallService, OnCallCoverService],
  exports: [OnCallCoverService],
})
export class OnCallModule {}
