import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { OrgScopeModule } from '../common/org-scope/org-scope.module';
import { OrganisationGeneralSettingsModule } from '../organisation-general-settings/organisation-general-settings.module';
import { BillingModule } from './billing.module';
import { FundingSplitsController } from './funding-splits.controller';
import { FundingSplitsService } from './funding-splits.service';
import { QuoteBillingCarryOverController } from './quote-billing-carry-over.controller';
import { QuoteBillingCarryOverService } from './quote-billing-carry-over.service';

/**
 * Setting a person up to be billed: funding splits (RP-21) and carrying an accepted quote into
 * billing (RP-19). Kept apart from BillingModule so CRM can depend on it without the invoice and
 * payroll engines depending back on CRM.
 */
@Module({
  imports: [PrismaModule, AuditLogsModule, OrgScopeModule, OrganisationGeneralSettingsModule, BillingModule],
  controllers: [FundingSplitsController, QuoteBillingCarryOverController],
  providers: [FundingSplitsService, QuoteBillingCarryOverService],
  exports: [FundingSplitsService, QuoteBillingCarryOverService],
})
export class ServiceUserBillingSetupModule {}
