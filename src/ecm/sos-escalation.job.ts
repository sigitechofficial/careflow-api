import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  EcmAuditEventType,
  EcmExceptionKind,
  EcmExceptionLifecycle,
  NotificationModule,
  NotificationSeverity,
  NotificationType,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { CarePolicyService } from '../care-policies/care-policy.service';
import { resolveManagerUserIds } from '../notifications/resolve-manager-recipients';
import { JobRunner, runCronTick } from '../jobs/job-runner.service';
import { JobHandler } from '../jobs/job-handler.registry';
import { jobSuccess, type JobOutcome } from '../jobs/job-run.types';
import { EcmAuditService } from './ecm-audit.service';
import { OFFICE_ALERT_ROLE_KEYS } from './ecm-alert.service';
import { OfficeAlertDeliveryService } from './office-alert-delivery.service';
import { ecmExceptionQueueHref } from './ecm-urgent-alert.util';

/** Not yet acknowledged or acted on (the escalation stops at either). */
const WAITING_LIFECYCLES: EcmExceptionLifecycle[] = [
  EcmExceptionLifecycle.DETECTED,
  EcmExceptionLifecycle.ALERT_GENERATED,
  EcmExceptionLifecycle.ASSIGNED,
];

export type SosEscalationStep = 'REALERT' | 'LOG_ONLY' | 'WAIT';

/**
 * A12 / D6: what to do with an SOS nobody has acknowledged. The first escalation re-alerts the branch
 * and texts on-call again; later ones are logged, or re-alert again (SOS_REPEAT_ESCALATION).
 */
export function sosEscalationStep(input: {
  now: Date;
  createdAt: Date;
  escalations: Date[];
  minutes: number | null;
  repeat: 'LOG_ONLY' | 'REALERT';
}): SosEscalationStep {
  if (input.minutes == null) return 'WAIT';
  const last = input.escalations.length
    ? new Date(Math.max(...input.escalations.map((d) => d.getTime())))
    : input.createdAt;
  if (input.now.getTime() - last.getTime() < input.minutes * 60_000)
    return 'WAIT';
  return input.escalations.length === 0 || input.repeat === 'REALERT'
    ? 'REALERT'
    : 'LOG_ONLY';
}

function readEscalations(context: Prisma.JsonValue | null): Date[] {
  const raw =
    context && typeof context === 'object' && !Array.isArray(context)
      ? (context as Record<string, unknown>).escalations
      : null;
  return Array.isArray(raw)
    ? raw
        .map((v) => (typeof v === 'string' ? new Date(v) : null))
        .filter((d): d is Date => Boolean(d) && !Number.isNaN(d!.getTime()))
    : [];
}

/**
 * A12 (D6, BS 8484 / HSE INDG73): an unacknowledged SOS is escalated, never left in one bell.
 * Runs every minute; each escalation is written to the alert's context and the visit's ECM audit.
 */
@Injectable()
export class SosEscalationJob {
  private readonly logger = new Logger(SosEscalationJob.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly delivery?: OfficeAlertDeliveryService,
    @Optional() private readonly carePolicy?: CarePolicyService,
    @Optional() private readonly audit?: EcmAuditService,
    @Optional() private readonly jobRunner?: JobRunner,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE, { timeZone: 'UTC' })
  async handle(): Promise<void> {
    await runCronTick(this.jobRunner, 'sos-escalation', () =>
      this.runEscalation(),
    );
  }

  @JobHandler('sos-escalation')
  async runEscalation(): Promise<JobOutcome> {
    return jobSuccess({ escalated: await this.run() });
  }

  private async policy<T>(
    key: string,
    serviceUserId: string | null,
    fallback: T,
  ): Promise<T> {
    if (!this.carePolicy) return fallback;
    try {
      return await this.carePolicy.value<T>(key, { serviceUserId });
    } catch {
      return fallback;
    }
  }

  /** Returns how many SOS alerts were escalated (re-alerted or logged) this run. */
  async run(now = new Date()): Promise<number> {
    const open = await this.prisma.ecmException.findMany({
      where: {
        kind: EcmExceptionKind.CARER_SOS,
        lifecycle: { in: WAITING_LIFECYCLES },
        acknowledgedAt: null,
        firstActionAt: null,
      },
      select: {
        id: true,
        title: true,
        scheduledJobId: true,
        createdAt: true,
        context: true,
        scheduledJob: {
          select: {
            jobName: true,
            serviceUserId: true,
            serviceUser: {
              select: {
                firstName: true,
                lastName: true,
                preferredName: true,
                locationId: true,
              },
            },
          },
        },
      },
    });
    let count = 0;
    for (const row of open) {
      const context =
        row.context &&
        typeof row.context === 'object' &&
        !Array.isArray(row.context)
          ? (row.context as Record<string, unknown>)
          : {};
      if (context.test === true) continue; // test alerts never escalate outside CareFlow
      const serviceUserId = row.scheduledJob.serviceUserId;
      const escalations = readEscalations(row.context);
      const step = sosEscalationStep({
        now,
        createdAt: row.createdAt,
        escalations,
        minutes: await this.policy<number | null>(
          'SOS_ESCALATION_MINUTES',
          serviceUserId,
          2,
        ),
        repeat: await this.policy<'LOG_ONLY' | 'REALERT'>(
          'SOS_REPEAT_ESCALATION',
          serviceUserId,
          'LOG_ONLY',
        ),
      });
      if (step === 'WAIT') continue;
      count += 1;
      const n = escalations.length + 1;
      const waited = Math.round(
        (now.getTime() - row.createdAt.getTime()) / 60_000,
      );
      const su = row.scheduledJob.serviceUser;
      const suName =
        su.preferredName?.trim() ||
        [su.firstName, su.lastName].filter(Boolean).join(' ').trim() ||
        'Service user';
      const locationId = su.locationId ?? null;
      const outcome: Record<string, unknown> = { step };

      if (step === 'REALERT') {
        const title = `SOS not acknowledged after ${waited} min — ${suName}`;
        const message = `Nobody has acknowledged the SOS on ${row.scheduledJob.jobName} yet. Open it and call the carer now.`;
        const recipients = await resolveManagerUserIds(this.prisma, {
          locationId,
          roleKeys: OFFICE_ALERT_ROLE_KEYS,
        });
        if (this.notifications && recipients.length) {
          try {
            await this.notifications.notifyUsers({
              recipientUserIds: recipients,
              type: NotificationType.SECURITY_ALERT,
              title,
              message,
              module: NotificationModule.SECURITY,
              severity: NotificationSeverity.CRITICAL,
              recordType: 'EcmException',
              recordId: row.id,
              metadata: {
                kind: 'CARER_SOS',
                scheduledJobId: row.scheduledJobId,
                href: ecmExceptionQueueHref(row.scheduledJobId),
                urgent: true,
                dialog: true,
                escalation: n,
              },
            });
            outcome.notified = recipients.length;
          } catch (err) {
            this.logger.warn(
              `SOS re-alert failed for ${row.id}: ${String(err)}`,
            );
          }
        }
        if (
          this.delivery &&
          (await this.policy('URGENT_ALERT_TEXT', serviceUserId, 'ON_CALL')) ===
            'ON_CALL'
        ) {
          outcome.text = await this.delivery.textOnCall(
            locationId,
            `CareFlow URGENT: ${title}. Call the carer now.`,
          );
        }
      }

      await this.prisma.ecmException.update({
        where: { id: row.id },
        data: {
          context: {
            ...context,
            escalations: [
              ...escalations.map((d) => d.toISOString()),
              now.toISOString(),
            ],
          },
        },
      });
      await this.audit
        ?.append({
          eventType: EcmAuditEventType.ALERT_GENERATED,
          summary:
            step === 'REALERT'
              ? `SOS escalation ${n}: not acknowledged after ${waited} min; branch office team alerted again`
              : `SOS escalation ${n}: still not acknowledged after ${waited} min`,
          scheduledJobId: row.scheduledJobId,
          ecmExceptionId: row.id,
          detail: outcome as Prisma.InputJsonValue,
        })
        .catch((err: unknown) =>
          this.logger.warn(`SOS escalation audit failed: ${String(err)}`),
        );
    }
    return count;
  }
}
