import { Module } from '@nestjs/common';
import { CarePoliciesModule } from '../care-policies/care-policies.module';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../prisma/prisma.module';
import { CareAlertsModule } from '../care-alerts/care-alerts.module';
import { BodyMapController } from './body-map.controller';
import { BodyMapService } from './body-map.service';
import { BodyMapVideoFileController } from './body-map-video-file.controller';
import { BodyMapMedicationSiteService } from './body-map-medication-site.service';
import { BodyMapAlertsService } from './body-map-alerts.service';
import { ServiceUserBodyMapController } from './service-user-body-map.controller';
import { ServiceUserMedicationBodyMapController } from './service-user-medication-body-map.controller';

@Module({
  imports: [PrismaModule, ConfigModule, CareAlertsModule, CarePoliciesModule],
  controllers: [
    BodyMapController,
    ServiceUserBodyMapController,
    ServiceUserMedicationBodyMapController,
    BodyMapVideoFileController,
  ],
  providers: [BodyMapService, BodyMapMedicationSiteService, BodyMapAlertsService],
  exports: [BodyMapService, BodyMapMedicationSiteService, BodyMapAlertsService],
})
export class BodyMapModule {}
