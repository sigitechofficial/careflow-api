import { Module, forwardRef } from '@nestjs/common';
import { EmployeeComplianceController } from './employee-compliance.controller';
import { EmployeeComplianceService } from './employee-compliance.service';
import { AllocationComplianceService } from './allocation-compliance.service';
import { ComplianceExpiryRemindersService } from './compliance-expiry-reminders.service';
import { ComplianceExpiryRemindersJob } from './compliance-expiry-reminders.job';
import { StaffDocumentReviewService } from './staff-document-review.service';
import { CarePoliciesModule } from '../care-policies/care-policies.module';
import { UsersModule } from '../users/users.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { MailModule } from '../mail/mail.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { OrganisationGeneralSettingsModule } from '../organisation-general-settings/organisation-general-settings.module';

@Module({
  imports: [
    AuditLogsModule,
    OrganisationGeneralSettingsModule,
    MailModule,
    CarePoliciesModule,
    UsersModule,
    forwardRef(() => NotificationsModule),
  ],
  controllers: [EmployeeComplianceController],
  providers: [
    EmployeeComplianceService,
    AllocationComplianceService,
    StaffDocumentReviewService,
    ComplianceExpiryRemindersService,
    ComplianceExpiryRemindersJob,
  ],
  exports: [EmployeeComplianceService, AllocationComplianceService, StaffDocumentReviewService],
})
export class EmployeeComplianceModule {}
