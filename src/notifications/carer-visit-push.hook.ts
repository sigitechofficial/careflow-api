import { Injectable, Logger } from '@nestjs/common';
import {
  AllocationStatus,
  CarerVisitPushKind,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { FcmPushService } from './fcm-push.service';
import { fcmReport, type FcmSendReport } from './fcm-send-report';
import { CARER_PUSH_TITLE, type CarerPushTemplate, carerPushText } from './carer-push-text';
import { clientDisplayName } from './visit-alert-text.util';
import { loadNotificationDisplay } from '../common/utils/notification-display.util';

const ACTIVE_ALLOCATION: AllocationStatus[] = [
  AllocationStatus.PENDING_CONFIRMATION,
  AllocationStatus.ALLOCATED,
  AllocationStatus.CONFIRMED,
];

export type CarerVisitPushParams = {
  employeeIds: string[];
  kind: CarerVisitPushKind;
  /**
   * Standard visit change: the hook writes the title and body from the visit (client, day, time),
   * so the same change reads the same whoever made it. Give either a template or title + body.
   */
  template?: CarerPushTemplate;
  /** ASSIGNED only: the carer's role on a multi-carer visit. */
  role?: 'lead' | 'support' | null;
  /** LEAD_CHANGED only: who is the lead now. */
  leadName?: string | null;
  title?: string;
  body?: string;
  scheduledJobId: string;
  serviceUserId?: string | null;
  once?: boolean;
};

@Injectable()
export class CarerVisitPushHook {
  private readonly logger = new Logger(CarerVisitPushHook.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly fcm: FcmPushService,
  ) {}

  private async templateText(
    template: CarerPushTemplate,
    scheduledJobId: string,
    role?: 'lead' | 'support' | null,
    leadName?: string | null,
  ): Promise<{ title: string; body: string }> {
    const job = await this.prisma.scheduledJob.findUnique({
      where: { id: scheduledJobId },
      select: {
        scheduledStartDateTime: true,
        scheduledEndDateTime: true,
        serviceUser: { select: { firstName: true, lastName: true, preferredName: true } },
      },
    });
    // The visit is gone: still tell the carer, without details.
    if (!job) return { title: CARER_PUSH_TITLE[template], body: 'Open the Care app to see your visits.' };
    const display = await loadNotificationDisplay(this.prisma);
    return carerPushText(
      template,
      {
        clientName: clientDisplayName(job.serviceUser),
        plannedStart: job.scheduledStartDateTime,
        plannedEnd: job.scheduledEndDateTime,
      },
      display,
      { role, leadName },
    );
  }

  async activeEmployeeIdsForJob(scheduledJobId: string): Promise<string[]> {
    const rows = await this.prisma.jobAllocation.findMany({
      where: {
        scheduledJobId,
        deletedAt: null,
        isActive: true,
        status: { in: ACTIVE_ALLOCATION },
      },
      select: { employeeId: true },
    });
    return [...new Set(rows.map((r) => r.employeeId))];
  }

  notify(params: CarerVisitPushParams): void {
    void this.notifySafe(params);
  }

  async notifySafe(params: CarerVisitPushParams): Promise<FcmSendReport> {
    try {
      return await this.send(params);
    } catch (err) {
      this.logger.warn(
        `Carer visit push ${params.kind} failed for job ${params.scheduledJobId}: ${String(err)}`,
      );
      return fcmReport({
        ready: this.fcm.isReady(),
        reason: 'SEND_FAILED',
        error: String(err),
      });
    }
  }

  private async send(params: CarerVisitPushParams): Promise<FcmSendReport> {
    const employeeIds = [...new Set(params.employeeIds.filter(Boolean))];
    if (!employeeIds.length) {
      return fcmReport({ ready: this.fcm.isReady(), reason: 'NO_EMPLOYEE' });
    }

    let targets = employeeIds;
    if (params.once) {
      const claimed: string[] = [];
      for (const employeeId of employeeIds) {
        try {
          await this.prisma.carerVisitPushReceipt.create({
            data: {
              employeeId,
              scheduledJobId: params.scheduledJobId,
              kind: params.kind,
            },
          });
          claimed.push(employeeId);
        } catch (err) {
          if (
            err instanceof Prisma.PrismaClientKnownRequestError &&
            err.code === 'P2002'
          ) {
            continue;
          }
          throw err;
        }
      }
      targets = claimed;
    }
    if (!targets.length) {
      return fcmReport({
        ready: this.fcm.isReady(),
        reason: 'NO_DEVICE_TOKEN',
        error: 'No new push targets after receipt claim',
      });
    }

    const text = params.template
      ? await this.templateText(params.template, params.scheduledJobId, params.role, params.leadName)
      : { title: params.title ?? '', body: params.body ?? '' };
    return this.fcm.sendToEmployees(targets, {
      title: text.title,
      body: text.body,
      data: {
        type: params.kind,
        scheduledJobId: params.scheduledJobId,
        ...(params.serviceUserId ? { serviceUserId: params.serviceUserId } : {}),
      },
    }, 'visits');
  }
}
