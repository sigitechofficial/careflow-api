import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { EcmModule } from '../ecm/ecm.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { CarePoliciesModule } from '../care-policies/care-policies.module';
import { CarePolicyAlertRouteResolver } from '../care-policies/care-policy.service';
import {
  CARE_ALERT_ROUTE_RESOLVER,
  CareAlertService,
} from './care-alert.service';

/**
 * The care-alert pipeline (RC4): how care events reach the office. Routes come from the
 * office's care-policy settings (RC14), falling back to the D21 defaults.
 */
@Module({
  imports: [PrismaModule, EcmModule, NotificationsModule, CarePoliciesModule],
  providers: [
    CareAlertService,
    {
      provide: CARE_ALERT_ROUTE_RESOLVER,
      useExisting: CarePolicyAlertRouteResolver,
    },
  ],
  exports: [CareAlertService],
})
export class CareAlertsModule {}
