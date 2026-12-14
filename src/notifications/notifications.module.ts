import { EmployeeNotificationInboxService } from './employee-notification-inbox.service';
import { CarePoliciesModule } from '../care-policies/care-policies.module';
import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { PrismaModule } from '../prisma/prisma.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { UsersModule } from '../users/users.module';
import { NotificationsService } from './notifications.service';
import { NotificationsGateway } from './notifications.gateway';
import {
  NotificationsController,
  NotificationPreferencesController,
  NotificationKindSettingsController,
} from './notifications.controller';
import { NotificationKindSettingsService } from './notification-kind-settings.service';
import { VisitAlertsService } from './visit-alerts.service';
import { FcmPushService } from './fcm-push.service';
import { CarerVisitPushHook } from './carer-visit-push.hook';

@Module({
  imports: [
    PrismaModule,
    CarePoliciesModule,
    AuditLogsModule,
    UsersModule,
    ConfigModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.get<string>('JWT_ACCESS_TOKEN_SECRET'),
      }),
    }),
  ],
  controllers: [NotificationsController, NotificationPreferencesController, NotificationKindSettingsController],
  providers: [
    NotificationsService,
    NotificationsGateway,
    FcmPushService,
    CarerVisitPushHook,
    NotificationKindSettingsService,
    VisitAlertsService,
    EmployeeNotificationInboxService,
  ],
  exports: [NotificationsService, FcmPushService, CarerVisitPushHook, VisitAlertsService, EmployeeNotificationInboxService],
})
export class NotificationsModule {}
