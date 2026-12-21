import { Injectable, Logger } from '@nestjs/common';
import {
  AllocationStatus,
  CarerVisitPushKind,
  Prisma,
} from '@prisma/client';
import type { AutomaticCarerAddition } from '../job-allocations/automatic-carer-addition.util';
import { PrismaService } from '../prisma/prisma.service';
import { FcmPushService } from './fcm-push.service';
import { fcmReport, type FcmSendReport } from './fcm-send-report';
import { CARER_PUSH_TITLE, type CarerPushTemplate, carerPushText } from './carer-push-text';
import { clientDisplayName, visitWhen } from './visit-alert-text.util';
import { loadNotificationDisplay } from '../common/utils/notification-display.util';

const carerVisitKey = (row: { employeeId: string; scheduledJobId: string }) =>
  `${row.employeeId}|${row.scheduledJobId}`;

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

  /**
   * Carers taken off visits by an automatic update: one message per carer, however many visits.
   * Call it after the transaction is saved. A carer who is back on the visit by then (a later step
   * of the same update) is not told about it.
   */
  async notifyTakenOffVisits(
    removals: Array<{ employeeId: string; scheduledJobId: string; serviceUserId: string | null; visitStart: Date }>,
  ): Promise<void> {
    if (!removals.length) return;
    try {
      const backOn = await this.prisma.jobAllocation.findMany({
        where: {
          scheduledJobId: { in: [...new Set(removals.map((r) => r.scheduledJobId))] },
          employeeId: { in: [...new Set(removals.map((r) => r.employeeId))] },
          deletedAt: null,
          isActive: true,
          status: { in: ACTIVE_ALLOCATION },
        },
        select: { employeeId: true, scheduledJobId: true },
      });
      const stillOn = new Set(backOn.map((r) => `${r.employeeId}|${r.scheduledJobId}`));
      const byCarer = new Map<string, Map<string, (typeof removals)[number]>>();
      for (const r of removals) {
        if (stillOn.has(`${r.employeeId}|${r.scheduledJobId}`)) continue;
        const visits = byCarer.get(r.employeeId) ?? new Map<string, (typeof removals)[number]>();
        visits.set(r.scheduledJobId, r);
        byCarer.set(r.employeeId, visits);
      }
      for (const [employeeId, visits] of byCarer) {
        const list = [...visits.values()].sort((a, b) => a.visitStart.getTime() - b.visitStart.getTime());
        const first = list[0];
        await this.notifySafe({
          employeeIds: [employeeId],
          kind: CarerVisitPushKind.VISIT_REMOVED,
          scheduledJobId: first.scheduledJobId,
          serviceUserId: first.serviceUserId,
          ...(list.length === 1
            ? { template: 'REMOVED' as const }
            : await this.manyVisitsText(
                first.scheduledJobId,
                list.length,
                'Visits removed from your rota',
                ' You no longer need to go to them.',
              )),
        });
      }
    } catch (err) {
      this.logger.warn(`Telling carers they were taken off visits failed: ${String(err)}`);
    }
  }

  /**
   * Carers put on visits by an automatic update: one message per carer, however many visits.
   * Call it after the transaction is saved. Only visits the carer is still on and that have not
   * ended yet count.
   */
  async notifyPutOnVisits(additions: AutomaticCarerAddition[]): Promise<void> {
    if (!additions.length) return;
    const wanted = new Set(additions.map(carerVisitKey));
    await this.tellEachCarer(
      {
        scheduledJobId: { in: [...new Set(additions.map((a) => a.scheduledJobId))] },
        employeeId: { in: [...new Set(additions.map((a) => a.employeeId))] },
      },
      (row) => wanted.has(carerVisitKey(row)),
      { kind: CarerVisitPushKind.VISIT_ASSIGN, template: 'ASSIGNED', manyTitle: 'New visits on your rota', what: 'put on visits' },
    );
  }

  /**
   * Visits an update moved to a new time (a visit plan time change): every carer on them gets one
   * message, however many visits. Call it after the move is saved. `except`: carers the same update
   * put on those visits, who already get "New visit" with the new time. Visits that have ended are
   * left out.
   */
  async notifyVisitsMoved(
    scheduledJobIds: string[],
    opts: { except?: AutomaticCarerAddition[] } = {},
  ): Promise<void> {
    if (!scheduledJobIds.length) return;
    const skip = new Set((opts.except ?? []).map(carerVisitKey));
    await this.tellEachCarer(
      { scheduledJobId: { in: [...new Set(scheduledJobIds)] } },
      (row) => !skip.has(carerVisitKey(row)),
      { kind: CarerVisitPushKind.VISIT_CHANGE, template: 'TIME_CHANGED', manyTitle: 'Visit times changed', what: 'their visits moved' },
    );
  }

  /** One message per carer on the visits that match, for those not ended: a template, or a digest. */
  private async tellEachCarer(
    where: Prisma.JobAllocationWhereInput,
    include: (row: { employeeId: string; scheduledJobId: string }) => boolean,
    text: { kind: CarerVisitPushKind; template: CarerPushTemplate; manyTitle: string; what: string },
  ): Promise<void> {
    try {
      const rows = await this.prisma.jobAllocation.findMany({
        where: {
          ...where,
          deletedAt: null,
          isActive: true,
          status: { in: ACTIVE_ALLOCATION },
          scheduledJob: { deletedAt: null },
        },
        select: {
          employeeId: true,
          scheduledJobId: true,
          scheduledJob: {
            select: { serviceUserId: true, scheduledStartDateTime: true, scheduledEndDateTime: true },
          },
        },
      });
      type Visit = (typeof rows)[number]['scheduledJob'];
      const now = Date.now();
      const byCarer = new Map<string, Map<string, Visit>>();
      for (const row of rows) {
        if (!include(row)) continue;
        const { scheduledStartDateTime: start, scheduledEndDateTime: end } = row.scheduledJob;
        // No planned end: an hour, as everywhere else on the rota.
        if ((end ?? new Date(start.getTime() + 3_600_000)).getTime() <= now) continue;
        const visits = byCarer.get(row.employeeId) ?? new Map<string, Visit>();
        visits.set(row.scheduledJobId, row.scheduledJob);
        byCarer.set(row.employeeId, visits);
      }
      for (const [employeeId, visits] of byCarer) {
        const [[firstJobId, first]] = [...visits].sort(
          ([, a], [, b]) => a.scheduledStartDateTime.getTime() - b.scheduledStartDateTime.getTime(),
        );
        await this.notifySafe({
          employeeIds: [employeeId],
          kind: text.kind,
          scheduledJobId: firstJobId,
          serviceUserId: first.serviceUserId,
          ...(visits.size === 1
            ? { template: text.template }
            : await this.manyVisitsText(firstJobId, visits.size, text.manyTitle)),
        });
      }
    } catch (err) {
      this.logger.warn(`Telling carers ${text.what} failed: ${String(err)}`);
    }
  }

  /** One message for several visits: how many, and the first one. */
  private async manyVisitsText(
    firstJobId: string,
    count: number,
    title: string,
    note = '',
  ): Promise<{ title: string; body: string }> {
    const job = await this.prisma.scheduledJob.findUnique({
      where: { id: firstJobId },
      select: {
        scheduledStartDateTime: true,
        scheduledEndDateTime: true,
        serviceUser: { select: { firstName: true, lastName: true, preferredName: true } },
      },
    });
    if (!job) return { title, body: `${count} visits. Open the Care app to see your visits.` };
    const display = await loadNotificationDisplay(this.prisma);
    const when = visitWhen(
      { plannedStart: job.scheduledStartDateTime, plannedEnd: job.scheduledEndDateTime },
      display,
    );
    return {
      title,
      body: `${count} visits, starting with ${clientDisplayName(job.serviceUser)}, ${when}.${note} Open the Care app to see your visits.`,
    };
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
