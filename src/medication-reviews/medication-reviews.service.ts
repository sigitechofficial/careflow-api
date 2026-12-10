import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import {
  NotificationModule,
  NotificationSeverity,
  NotificationType,
  ReviewReminderSubject,
} from '@prisma/client';
import { NotificationsService } from '../notifications/notifications.service';
import { loadReviewSettings } from '../organisation-general-settings/review-settings.util';
import {
  claimReviewReminder,
  completeReviewReminder,
  releaseReviewReminder,
  resolveCareTeamUserIds,
  reviewReminderKind,
} from '../review-reminders/review-reminders';
import { medicationReviewStatus, resolveReviewDates } from './medication-review.util';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { auditSnapshot } from '../common/utils/audit-snapshot.util';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { assertServiceUserExists } from '../medications/medication.asserts';
import { CreateMedicationReviewDto } from './dto/create-medication-review.dto';
import { UpdateMedicationReviewDto } from './dto/update-medication-review.dto';

const inc = { reviewedBy: { include: { personalDetail: true } } } as const;

@Injectable()
export class MedicationReviewsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  /** JRY-146: the medicines named in a review must be this person's. */
  private async assertMedicationsBelong(serviceUserId: string, ids: string[] | undefined) {
    if (!ids?.length) return;
    const found = await this.prisma.serviceUserMedication.count({
      where: { id: { in: ids }, serviceUserId, deletedAt: null },
    });
    if (found !== new Set(ids).size) throw new BadRequestException('Some medicines in the review are not on this person’s record');
  }

  async list(serviceUserId: string) {
    await assertServiceUserExists(this.prisma, serviceUserId);
    return this.prisma.medicationReview.findMany({
      where: { serviceUserId, deletedAt: null, isActive: true },
      include: inc,
      orderBy: { reviewDate: 'desc' },
    });
  }

  async create(userId: string, serviceUserId: string, dto: CreateMedicationReviewDto, meta: RequestAuditMeta) {
    await assertServiceUserExists(this.prisma, serviceUserId);
    await this.assertMedicationsBelong(serviceUserId, dto.medicationIds);
    const settings = await loadReviewSettings(this.prisma);
    const dates = resolveReviewDates(dto.reviewDate, dto.nextReviewDate, settings.medicationReviewIntervalDays);
    const row = await this.prisma.medicationReview.create({
      data: {
        serviceUserId,
        reviewedById: dto.reviewedById,
        reviewerRole: dto.reviewerRole,
        reviewerName: dto.reviewerName.trim(),
        reviewDate: dates.reviewDate,
        purpose: dto.purpose,
        outcome: dto.outcome,
        changesMade: dto.changesMade,
        medicationIds: dto.medicationIds ?? [],
        notes: dto.notes,
        nextReviewDate: dates.nextReviewDate,
        createdById: userId,
        updatedById: userId,
      },
      include: inc,
    });
    await this.audit.logAudit({
      userId,
      module: AuditModule.MEDICATION,
      action: AuditAction.MEDICATION_REVIEW_ADDED,
      recordType: 'MedicationReview',
      recordId: row.id,
      newValues: auditSnapshot(row),
      metadata: { serviceUserId },
      ...meta,
    });
    return row;
  }

  async update(
    userId: string,
    serviceUserId: string,
    reviewId: string,
    dto: UpdateMedicationReviewDto,
    meta: RequestAuditMeta,
  ) {
    const existing = await this.prisma.medicationReview.findFirst({
      where: { id: reviewId, serviceUserId, deletedAt: null },
    });
    if (!existing) throw new NotFoundException('Medication review not found');
    await this.assertMedicationsBelong(serviceUserId, dto.medicationIds);
    // Dates are checked when they change; an older review keeps its (now past) next date.
    const dates =
      dto.reviewDate !== undefined || dto.nextReviewDate !== undefined
        ? resolveReviewDates(
            dto.reviewDate ?? existing.reviewDate.toISOString(),
            dto.nextReviewDate ?? existing.nextReviewDate?.toISOString(),
            (await loadReviewSettings(this.prisma)).medicationReviewIntervalDays,
          )
        : null;
    const updated = await this.prisma.medicationReview.update({
      where: { id: reviewId },
      data: {
        reviewedById: dto.reviewedById,
        reviewerRole: dto.reviewerRole,
        reviewerName: dto.reviewerName?.trim(),
        reviewDate: dates?.reviewDate,
        purpose: dto.purpose,
        outcome: dto.outcome,
        changesMade: dto.changesMade,
        medicationIds: dto.medicationIds,
        notes: dto.notes,
        nextReviewDate: dates?.nextReviewDate,
        updatedById: userId,
      },
      include: inc,
    });
    await this.audit.logAudit({
      userId,
      module: AuditModule.MEDICATION,
      action: AuditAction.MEDICATION_REVIEW_UPDATED,
      recordType: 'MedicationReview',
      recordId: reviewId,
      oldValues: auditSnapshot(existing),
      newValues: auditSnapshot(updated),
      ...meta,
    });
    return updated;
  }

  async remove(userId: string, serviceUserId: string, reviewId: string, meta: RequestAuditMeta) {
    const existing = await this.prisma.medicationReview.findFirst({
      where: { id: reviewId, serviceUserId, deletedAt: null },
    });
    if (!existing) throw new NotFoundException('Medication review not found');
    await this.prisma.medicationReview.update({
      where: { id: reviewId },
      data: { deletedAt: new Date(), deletedById: userId, isActive: false, updatedById: userId },
    });
    await this.audit.logAudit({
      userId,
      module: AuditModule.MEDICATION,
      action: AuditAction.MEDICATION_REVIEW_DELETED,
      recordType: 'MedicationReview',
      recordId: reviewId,
      oldValues: auditSnapshot(existing),
      ...meta,
    });
    return { id: reviewId, deleted: true };
  }

  /**
   * JRY-146: reminders for medication reviews due soon or overdue, to the key worker, named nurse
   * and branch managers. Only each person's latest review counts. Claimed once per due date and
   * kind in ReviewReminderLog, as care plan and assessment reviews are.
   */
  async sendReviewReminders(params: { now?: Date } = {}) {
    const now = params.now ?? new Date();
    const settings = await loadReviewSettings(this.prisma);
    const latest = await this.prisma.medicationReview.findMany({
      where: { deletedAt: null, isActive: true, nextReviewDate: { not: null } },
      orderBy: [{ serviceUserId: 'asc' }, { reviewDate: 'desc' }, { createdAt: 'desc' }],
      distinct: ['serviceUserId'],
      select: {
        id: true,
        serviceUserId: true,
        nextReviewDate: true,
        serviceUser: { select: { firstName: true, lastName: true, deletedAt: true } },
      },
    });
    let sent = 0;
    let alreadySent = 0;
    let skipped = 0;
    let due = 0;
    for (const review of latest) {
      if (review.serviceUser?.deletedAt || !review.nextReviewDate) continue;
      const status = medicationReviewStatus(review.nextReviewDate, settings.medicationReviewDueSoonDays, now);
      const kind = reviewReminderKind(status, review.nextReviewDate, now, settings.reminderRepeatDays);
      if (!kind) continue;
      due += 1;
      if (!this.notifications) {
        skipped += 1;
        continue;
      }
      const recipientUserIds = await resolveCareTeamUserIds(this.prisma, review.serviceUserId);
      if (!recipientUserIds.length) {
        skipped += 1;
        continue;
      }
      const logId = await claimReviewReminder(this.prisma, {
        subjectType: ReviewReminderSubject.MEDICATION_REVIEW,
        subjectId: review.id,
        serviceUserId: review.serviceUserId,
        dueDate: review.nextReviewDate,
        kind,
      });
      if (!logId) {
        alreadySent += 1;
        continue;
      }
      const overdue = status === 'overdue';
      const who = [review.serviceUser?.firstName, review.serviceUser?.lastName].filter(Boolean).join(' ') || 'Service user';
      const dueOn = review.nextReviewDate.toISOString().slice(0, 10);
      try {
        await this.notifications.notifyUsers({
          recipientUserIds,
          type: NotificationType.MEDICATION_REVIEW_REMINDER,
          title: `Medication review ${overdue ? 'overdue' : 'due soon'} — ${who}`,
          message: `${who}: medication review ${overdue ? 'was' : 'is'} due ${dueOn}. Arrange it with the GP or pharmacist and record it under Meds › Reviews.`,
          module: NotificationModule.SERVICE_CARE,
          severity: overdue ? NotificationSeverity.WARNING : NotificationSeverity.INFO,
          recordType: 'MedicationReview',
          recordId: review.id,
          metadata: { serviceUserId: review.serviceUserId, eventType: 'medication.review_reminder', kind, dueDate: dueOn },
        });
        await completeReviewReminder(this.prisma, logId, recipientUserIds);
        sent += 1;
      } catch (err) {
        await releaseReviewReminder(this.prisma, logId);
        throw err;
      }
    }
    return { sent, alreadySent, skipped, due };
  }
}
