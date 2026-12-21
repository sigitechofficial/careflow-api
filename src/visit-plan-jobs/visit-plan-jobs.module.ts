import { CarePoliciesModule } from '../care-policies/care-policies.module';
import { OnCallModule } from '../on-call/on-call.module';
import { OfficeAlertDeliveryService } from '../ecm/office-alert-delivery.service';
import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { ServiceUserVisitPlansModule } from '../service-user-visit-plans/service-user-visit-plans.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { EmployeeHoursApprovalsModule } from '../employee-hours-approvals/employee-hours-approvals.module';
import { OrganisationGeneralSettingsModule } from '../organisation-general-settings/organisation-general-settings.module';
import { VisitPlanScheduledEndJob } from '../service-user-visit-plans/visit-plan-scheduled-end.job';
import { VisitPlanRollingRotaJob } from '../service-user-visit-plans/visit-plan-rolling-rota.job';
import { OverCareReviewJob } from '../service-user-visit-plans/over-care-review.job';
import { LateVisitAlertJob } from '../visit-attendance/late-visit-alert.job';
import { VisitStartReminderJob } from '../visit-attendance/visit-start-reminder.job';
import { ServiceUserHoursModule } from '../service-user-hours/service-user-hours.module';
import { ServiceUserCalendarModule } from '../service-user-calendar/service-user-calendar.module';
import { EmployeeComplianceModule } from '../employee-compliance/employee-compliance.module';
import { IncidentsModule } from '../incidents/incidents.module';
import { OfficeRemindersJob } from '../notifications/office-reminders.job';
import { TomorrowScheduleEmailJob } from '../visit-attendance/tomorrow-schedule-email.job';

@Module({
  imports: [
    PrismaModule,
    ServiceUserVisitPlansModule,
    NotificationsModule,
    OrganisationGeneralSettingsModule,
    // A6: the late-visit alert reads ALERT_ORG_WIDE_ROLES.
    CarePoliciesModule,
    EmployeeHoursApprovalsModule,
    ServiceUserHoursModule,
    ServiceUserCalendarModule,
    // OC-1: on-call cover gaps for the office reminders job.
    OnCallModule,
    // SET-2: overdue incident actions, also in the office reminders job.
    IncidentsModule,
    // Tasks for staff documents waiting for approval, also in the office reminders job.
    EmployeeComplianceModule,
  ],
  providers: [
    VisitPlanScheduledEndJob,
    VisitPlanRollingRotaJob,
    LateVisitAlertJob,
    TomorrowScheduleEmailJob,
    // A6: stateless (Prisma, mail, texts); provided here to avoid importing all of ECM.
    OfficeAlertDeliveryService,
    VisitStartReminderJob,
    // Over care reviews: its own daily job, after the rota job, whatever auto-extend rota says.
    OverCareReviewJob,
    // Calendar reminders, visits with no carer, CQC notification deadlines (NTF-031/037/038).
    OfficeRemindersJob,
  ],
})
export class VisitPlanJobsModule {}
