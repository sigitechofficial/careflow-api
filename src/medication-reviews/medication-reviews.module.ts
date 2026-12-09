import { Module, forwardRef } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { OrganisationGeneralSettingsModule } from '../organisation-general-settings/organisation-general-settings.module';
import { MedicationReviewRemindersJob } from './medication-review-reminders.job';
import { PrismaModule } from '../prisma/prisma.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { MedicationReviewsController } from './medication-reviews.controller';
import { MedicationReviewsService } from './medication-reviews.service';

@Module({
  imports: [PrismaModule, AuditLogsModule, OrganisationGeneralSettingsModule, forwardRef(() => NotificationsModule)],
  controllers: [MedicationReviewsController],
  providers: [MedicationReviewsService, MedicationReviewRemindersJob],
})
export class MedicationReviewsModule {}
