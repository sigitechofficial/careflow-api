import { QuoteStandardRatesService } from './quotations/quote-standard-rates.service';
import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { CrmController } from './crm.controller';
import { CrmService } from './crm.service';
import { OrganisationGeneralSettingsModule } from '../organisation-general-settings/organisation-general-settings.module';
import { ServiceUserVisitPlansModule } from '../service-user-visit-plans/service-user-visit-plans.module';
import { InitialAssessmentsModule } from '../initial-assessments/initial-assessments.module';
import { QuotationsController } from './quotations/quotations.controller';
import { QuotationsService } from './quotations/quotations.service';
import { EnquiryConversionService } from './enquiry-conversion.service';
import { EnquiryMergeService } from './enquiry-merge.service';
import { ConversionSideEffectsService } from './conversion-side-effects.service';
import { ServiceUserBillingSetupModule } from '../billing/service-user-billing-setup.module';
import { CareStartReadinessModule } from '../care-start-readiness/care-start-readiness.module';

@Module({
  imports: [PrismaModule, AuditLogsModule, OrganisationGeneralSettingsModule, ServiceUserVisitPlansModule, InitialAssessmentsModule, ServiceUserBillingSetupModule, CareStartReadinessModule],
  controllers: [CrmController, QuotationsController],
  providers: [CrmService, QuotationsService, EnquiryConversionService, ConversionSideEffectsService, QuoteStandardRatesService, EnquiryMergeService],
  exports: [CrmService, QuotationsService, EnquiryConversionService, ConversionSideEffectsService, QuoteStandardRatesService, EnquiryMergeService],
})
export class CrmModule {}
