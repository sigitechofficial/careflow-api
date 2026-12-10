import { ObservationEscalationModule } from './observation-escalation.module';
import { Module } from '@nestjs/common';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { OrganisationGeneralSettingsModule } from '../organisation-general-settings/organisation-general-settings.module';
import { ServiceUserObservationsController } from './service-user-observations.controller';
import {
  ObservationRangesController,
  ServiceUserObservationRangesController,
} from './observation-ranges.controller';
import { ServiceUserObservationsService } from './service-user-observations.service';
import { VisitObservationsCatalogService } from './visit-observations-catalog.service';
import { VisitTimelineService } from '../employee-app/visit-timeline.service';
import { CarePoliciesModule } from '../care-policies/care-policies.module';

@Module({
  imports: [AuditLogsModule, OrganisationGeneralSettingsModule, ObservationEscalationModule, CarePoliciesModule],
  controllers: [
    ServiceUserObservationsController,
    ObservationRangesController,
    ServiceUserObservationRangesController,
  ],
  providers: [ServiceUserObservationsService, VisitObservationsCatalogService, VisitTimelineService],
  exports: [ServiceUserObservationsService, VisitObservationsCatalogService],
})
export class ServiceUserObservationsModule {}
