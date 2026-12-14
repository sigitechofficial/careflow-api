import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { NotificationsService } from '../notifications/notifications.service';
import { VisitAlertsService } from '../notifications/visit-alerts.service';
import {
  NotificationModule,
  NotificationSeverity,
  NotificationType,
} from '@prisma/client';
import { ASSESSMENT_BOOKED_KIND } from '../notifications/notification-kinds';
import { loadOperationalTimeZone } from '../visit-tasks/visit-task-window.util';

/** Date and time in the organisation's zone (as on the enquiry's activity). */
const orgDateTime = (timeZone: string): Intl.DateTimeFormatOptions => ({
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone,
});

export type AssessmentBookingInPast = 'WARN' | 'BLOCK';

/** Shown on the booking and in the refusal: names the setting that decides it. */
export const ASSESSMENT_IN_PAST_SETTING =
  'Settings › General › Service management › "Allow booking an assessment in the past"';

/**
 * B2: booking an enquiry's assessment visit. The assessor is told (bell + email, notification kind
 * "crm.assessment_booked") and sees it on My tasks; a date in the past is warned about or refused by
 * the organisation's setting; booking closes the enquiry's open follow-up (the "call to book" one).
 */
@Injectable()
export class EnquiryAssessmentBookingService {
  private readonly logger = new Logger(EnquiryAssessmentBookingService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly channels?: VisitAlertsService,
  ) {}

  async pastRule(): Promise<AssessmentBookingInPast> {
    const row = await this.prisma.organisationGeneralSettings.findFirst({
      select: { assessmentBookingInPast: true },
    });
    return row?.assessmentBookingInPast === 'BLOCK' ? 'BLOCK' : 'WARN';
  }

  /**
   * A booking time before now: refused (BLOCK) or allowed with the warning returned (WARN). A visit
   * that already took place is recorded with "Record what happened", which this does not affect.
   */
  async checkPast(
    at: Date | null | undefined,
    now = new Date(),
  ): Promise<string | null> {
    if (!at || at.getTime() >= now.getTime()) return null;
    const rule = await this.pastRule();
    if (rule === 'BLOCK') {
      throw new BadRequestException({
        code: 'ASSESSMENT_IN_PAST',
        message: `The assessment visit time is in the past. Choose a time from now on (${ASSESSMENT_IN_PAST_SETTING} is set to block).`,
      });
    }
    return `The assessment visit time is in the past. It was saved; record what happened at the visit, or change the time (${ASSESSMENT_IN_PAST_SETTING}).`;
  }

  /** Tell the assessor about a new or changed booking. Never throws; the booking is already saved. */
  async notifyAssessor(params: {
    enquiryId: string;
    referenceNumber: string;
    personName: string;
    assessorId: string;
    at: Date;
    location: string | null;
    bookedById: string;
    rebooked: boolean;
  }): Promise<void> {
    if (!this.notifications || params.assessorId === params.bookedById) return;
    try {
      const tz = await loadOperationalTimeZone(this.prisma);
      const when = params.at.toLocaleString('en-GB', orgDateTime(tz));
      const title = `${params.rebooked ? 'Assessment visit changed' : 'Assessment visit booked'}: ${params.personName}`;
      const message = `You are the assessor for ${params.personName} (${params.referenceNumber}) on ${when}${
        params.location ? ` at ${params.location}` : ''
      }. It is on My tasks.`;
      const href = `/crm/${params.enquiryId}`;
      await this.notifications.notifyUsers({
        recipientUserIds: [params.assessorId],
        type: NotificationType.SYSTEM_MESSAGE,
        kind: ASSESSMENT_BOOKED_KIND,
        title,
        message,
        severity: NotificationSeverity.INFO,
        module: NotificationModule.SERVICE_USER,
        recordType: 'Enquiry',
        recordId: params.enquiryId,
        metadata: { href, assessmentAt: params.at.toISOString() },
        createdById: params.bookedById,
      });
      await this.channels?.sendChannels({
        kind: ASSESSMENT_BOOKED_KIND,
        title,
        message,
        href,
        recipientUserIds: [params.assessorId],
        email: true,
        text: false,
      });
    } catch (e) {
      this.logger.warn(
        `Assessment booking notification not sent: ${(e as Error).message}`,
      );
    }
  }

  /**
   * My tasks: the assessment visits this user is the assessor for, from the start of today, plus
   * earlier ones still waiting for "Record what happened" (last 30 days). Read live from the enquiry,
   * so a rebooked or cancelled visit is never stale.
   */
  async myVisits(actor: RequestUser) {
    const now = Date.now();
    const rows = await this.prisma.enquiry.findMany({
      where: {
        deletedAt: null,
        assessorId: actor.id,
        assessmentAt: { gte: new Date(now - 30 * 86_400_000) },
        assessmentOutcome: null,
        stage: { notIn: ['WON', 'LOST'] },
      },
      select: {
        id: true,
        referenceNumber: true,
        firstName: true,
        lastName: true,
        assessmentAt: true,
        assessmentLocation: true,
        postcode: true,
        stage: true,
      },
      orderBy: { assessmentAt: 'asc' },
      take: 100,
    });
    return {
      data: rows.map((r) => ({
        enquiryId: r.id,
        referenceNumber: r.referenceNumber,
        name: `${r.firstName} ${r.lastName}`.trim(),
        assessmentAt: r.assessmentAt!.toISOString(),
        location: r.assessmentLocation,
        postcode: r.postcode,
        stage: r.stage,
        needsOutcome: r.assessmentAt!.getTime() < now,
      })),
    };
  }
}
