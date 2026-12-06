import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { CareStartReadinessService } from './care-start-readiness.service';
import {
  CareStartReadinessController,
  CareStartReadinessSettingsController,
  OnboardingController,
} from './care-start-readiness.controller';
import { OnboardingService } from './onboarding.service';

/**
 * RP-12: one care-start readiness model, used by CRM conversion, service user status changes,
 * visit plan activation, bulk rota and the scheduling create paths. Depends only on Prisma and the
 * audit log (billing and assessment rules are pure functions), so every module can import it.
 */
@Module({
  imports: [PrismaModule, AuditLogsModule],
  controllers: [CareStartReadinessController, CareStartReadinessSettingsController, OnboardingController],
  providers: [CareStartReadinessService, OnboardingService],
  exports: [CareStartReadinessService, OnboardingService],
})
export class CareStartReadinessModule {}
