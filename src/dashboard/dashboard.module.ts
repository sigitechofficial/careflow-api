import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { OrganisationGeneralSettingsModule } from '../organisation-general-settings/organisation-general-settings.module';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';
import { HomeSignalsService } from './home-signals.service';
import { MedicationOverviewService } from './medication-overview.service';
import { OperationsOverviewService } from './operations-overview.service';
import { FinanceOverviewService } from './finance-overview.service';
import { AdminOverviewService } from './admin-overview.service';
import { MarCompletionService } from './mar-completion.service';
import { MedicinesGovernanceService } from './medicines-governance.service';
import { CarePoliciesModule } from '../care-policies/care-policies.module';

@Module({
  imports: [PrismaModule, OrganisationGeneralSettingsModule, CarePoliciesModule],
  controllers: [DashboardController],
  providers: [DashboardService, HomeSignalsService, MedicationOverviewService, MarCompletionService, MedicinesGovernanceService, OperationsOverviewService, FinanceOverviewService, AdminOverviewService],
})
export class DashboardModule {}
