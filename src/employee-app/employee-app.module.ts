import { EmployeeAppNotificationsController } from './employee-app-notifications.controller';
import { EmployeeEmergencyContactsModule } from '../employee-emergency-contacts/employee-emergency-contacts.module';
import { ObservationEscalationModule } from '../service-user-observations/observation-escalation.module';
import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { EmployeesModule } from '../employees/employees.module';
import { AuthModule } from '../auth/auth.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { BillingModule } from '../billing/billing.module';
import { ServiceUserObservationsModule } from '../service-user-observations/service-user-observations.module';
import { OrganisationGeneralSettingsModule } from '../organisation-general-settings/organisation-general-settings.module';
import { EmployeeAppAuthController } from './employee-app-auth.controller';
import { EmployeeAppAuthService } from './employee-app-auth.service';
import { EmployeeAppAuthGuard } from './guards/employee-app-auth.guard';
import { EmployeeAppHomeController } from './employee-app-home.controller';
import { EmployeeAppHomeService } from './employee-app-home.service';
import { EmployeeAppScheduleController } from './employee-app-schedule.controller';
import { EmployeeAppScheduleService } from './employee-app-schedule.service';
import { EmployeeAppClientsController } from './employee-app-clients.controller';
import { EmployeeAppClientsService } from './employee-app-clients.service';
import { EmployeeAppIncidentsService } from './employee-app-incidents.service';
import { EmployeeAppIncidentsController } from './employee-app-incidents.controller';
import { EmployeeAppClientDetailService } from './employee-app-client-detail.service';
import { EmployeeAppAlertsService } from './employee-app-alerts.service';
import { EmployeeAppVisitsController } from './employee-app-visits.controller';
import { EmployeeAppBodyMapController } from './employee-app-body-map.controller';
import { EmployeeAppVisitsService } from './employee-app-visits.service';
import { EmployeeAppSosService } from './employee-app-sos.service';
import { EmployeeAppSalaryController } from './employee-app-salary.controller';
import { EmployeeAppSalaryService } from './employee-app-salary.service';
import { VisitTimelineService } from './visit-timeline.service';
import { ScheduledJobsHousekeepingModule } from '../scheduled-jobs-housekeeping/scheduled-jobs-housekeeping.module';
import { BodyMapModule } from '../body-map/body-map.module';
import { VisitAttendanceModule } from '../visit-attendance/visit-attendance.module';
import { EcmModule } from '../ecm/ecm.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { MedicationNotificationHook } from '../medications/medication-notification.hook';
import { IncidentsModule } from '../incidents/incidents.module';
import { EmployeeAppDeviceTokenController } from './employee-app-device-token.controller';
import { EmployeeAppProfileController } from './employee-app-profile.controller';
import { EmployeeAppProfileService } from './employee-app-profile.service';
import { EmployeeAppDocumentsController } from './employee-app-documents.controller';
import { EmployeeAppDocumentsService } from './employee-app-documents.service';
import { EmployeeDocumentsModule } from '../employee-documents/employee-documents.module';
import { EmployeeComplianceModule } from '../employee-compliance/employee-compliance.module';
import { PoliciesModule } from '../policies/policies.module';
import { EmployeeAppPoliciesController } from './employee-app-policies.controller';
import { CarePoliciesModule } from '../care-policies/care-policies.module';
import { CareAlertsModule } from '../care-alerts/care-alerts.module';
import { CarerCalendarEventsService } from './carer-calendar-events.service';

@Module({
  imports: [
    EmployeesModule,
    AuthModule,
    AuditLogsModule,
    BillingModule,
    ServiceUserObservationsModule,
    ObservationEscalationModule,
    OrganisationGeneralSettingsModule,
    CarePoliciesModule,
    CareAlertsModule,
    ScheduledJobsHousekeepingModule,
    BodyMapModule,
    VisitAttendanceModule,
    EcmModule,
    NotificationsModule,
    IncidentsModule,
    EmployeeComplianceModule,
    EmployeeEmergencyContactsModule,
    PoliciesModule,
    EmployeeDocumentsModule,
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: async (config: ConfigService) => ({
        secret: config.get<string>('JWT_ACCESS_TOKEN_SECRET'),
        signOptions: {
          expiresIn: config.get<string>('JWT_ACCESS_TOKEN_EXPIRES_IN', '15m') as any,
        },
      }),
    }),
  ],
  controllers: [
    EmployeeAppNotificationsController,
    EmployeeAppDocumentsController,
    EmployeeAppAuthController,
    EmployeeAppHomeController,
    EmployeeAppScheduleController,
    EmployeeAppClientsController,
    EmployeeAppIncidentsController,
    EmployeeAppVisitsController,
    EmployeeAppBodyMapController,
    EmployeeAppSalaryController,
    EmployeeAppDeviceTokenController,
    EmployeeAppProfileController,
    EmployeeAppPoliciesController,
  ],
  providers: [
    EmployeeAppDocumentsService,
    EmployeeAppAuthService,
    EmployeeAppAuthGuard,
    EmployeeAppHomeService,
    EmployeeAppScheduleService,
    EmployeeAppClientsService,
    CarerCalendarEventsService,
    EmployeeAppIncidentsService,
    EmployeeAppClientDetailService,
    EmployeeAppAlertsService,
    EmployeeAppVisitsService,
    EmployeeAppSosService,
    VisitTimelineService,
    EmployeeAppSalaryService,
    EmployeeAppProfileService,
    MedicationNotificationHook,
  ],
  exports: [EmployeeAppAuthService, EmployeeAppAuthGuard],
})
export class EmployeeAppModule {}

