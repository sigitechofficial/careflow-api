import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { EcmModule } from '../ecm/ecm.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { CareAlertService } from './care-alert.service';

/** The care-alert pipeline (RC4): how care events reach the office. */
@Module({
  imports: [PrismaModule, EcmModule, NotificationsModule],
  providers: [CareAlertService],
  exports: [CareAlertService],
})
export class CareAlertsModule {}
