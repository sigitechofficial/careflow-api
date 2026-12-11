import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { EcmExceptionLifecycle } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CarePolicyService } from '../care-policies/care-policy.service';
import { resolveManagerUserIds } from '../notifications/resolve-manager-recipients';
import { JobHandler } from '../jobs/job-handler.registry';
import { JobRunner, runCronTick } from '../jobs/job-runner.service';
import { jobSuccess, type JobOutcome } from '../jobs/job-run.types';
import {
  addDaysToOperationalIso,
  dayKeyInTimeZone,
  formatHmInTimeZone,
  getOperationalTimeZone,
  hourInTimeZone,
  operationalDayBounds,
} from '../common/utils/operational-day.util';
import { OFFICE_ALERT_ROLE_KEYS } from './ecm-alert.service';
import { OfficeAlertDeliveryService } from './office-alert-delivery.service';
import { officeAlertTier } from './office-alert-tier.util';

const CLOSED: EcmExceptionLifecycle[] = [
  EcmExceptionLifecycle.RESOLVED,
  EcmExceptionLifecycle.MANAGER_REVIEWED,
  EcmExceptionLifecycle.CLOSED,
];

export type DigestRow = {
  kind: string;
  title: string;
  createdAt: Date;
  lifecycle: string;
  jobName: string;
  serviceUserName: string;
};

function kindLabel(kind: string): string {
  return kind
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/^\w/, (c) => c.toUpperCase());
}

/** A6 / D6: the plain-text digest for one branch. Exported for tests. */
export function buildAlertDigest(input: {
  branchName: string;
  dayLabel: string;
  yesterday: DigestRow[];
  stillOpen: DigestRow[];
  timeZone: string;
  link: string | null;
}): { subject: string; text: string } {
  const counts = new Map<string, number>();
  for (const r of input.yesterday)
    counts.set(r.kind, (counts.get(r.kind) ?? 0) + 1);
  const line = (r: DigestRow) =>
    `- ${dayKeyInTimeZone(r.createdAt, input.timeZone)} ${formatHmInTimeZone(r.createdAt, input.timeZone)} · ${kindLabel(r.kind)} · ${r.serviceUserName} (${r.jobName})`;
  const parts = [
    `Office alerts for ${input.branchName}: ${input.dayLabel}.`,
    '',
    input.yesterday.length
      ? `Yesterday: ${input.yesterday.length} ${input.yesterday.length === 1 ? 'alert' : 'alerts'} (${[
          ...counts.entries(),
        ]
          .sort((a, b) => b[1] - a[1])
          .map(([k, n]) => `${kindLabel(k)} ${n}`)
          .join(', ')}).`
      : 'Yesterday: no operational alerts.',
    '',
    input.stillOpen.length
      ? `Still open (${input.stillOpen.length}):`
      : 'Nothing is still open.',
    ...input.stillOpen.slice(0, 50).map(line),
    ...(input.stillOpen.length > 50
      ? [`…and ${input.stillOpen.length - 50} more.`]
      : []),
    ...(input.link ? ['', `Open the exception queue: ${input.link}`] : []),
    '',
    'Urgent alerts (SOS, welfare concerns, unsafe or no answer at the door) are sent straight away, not in this digest.',
  ];
  return {
    subject: `Daily alert digest — ${input.branchName} — ${input.dayLabel}`,
    text: parts.join('\n'),
  };
}

/**
 * A6 (D6): one email a day per branch with yesterday's operational alerts and everything still open,
 * so routine alerts don't each send an email. Hourly; sends in the ALERT_DIGEST_HOUR hour
 * (organisation time). The job run's hourly period means it sends once in that hour.
 */
@Injectable()
export class OfficeAlertDigestJob {
  private readonly logger = new Logger(OfficeAlertDigestJob.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly delivery?: OfficeAlertDeliveryService,
    @Optional() private readonly carePolicy?: CarePolicyService,
    @Optional() private readonly jobRunner?: JobRunner,
  ) {}

  @Cron('50 * * * *', { timeZone: 'UTC' })
  async handle(): Promise<void> {
    await runCronTick(this.jobRunner, 'office-alert-digest', () => this.run());
  }

  private async policy<T>(
    key: string,
    scope: { locationId?: string | null },
    fallback: T,
  ): Promise<T> {
    if (!this.carePolicy) return fallback;
    try {
      return await this.carePolicy.value<T>(key, scope);
    } catch {
      return fallback;
    }
  }

  @JobHandler('office-alert-digest')
  async run(now = new Date()): Promise<JobOutcome> {
    const org = await this.prisma.organisationGeneralSettings.findFirst({
      select: { timezone: true },
    });
    const timeZone = getOperationalTimeZone(org?.timezone);
    const hour = await this.policy<number>('ALERT_DIGEST_HOUR', {}, 8);
    if (hourInTimeZone(now, timeZone) !== hour)
      return jobSuccess({ skipped: 'not the digest hour', hour });
    if (!this.delivery) return jobSuccess({ skipped: 'email not available' });

    const today = dayKeyInTimeZone(now, timeZone);
    const yesterdayIso = addDaysToOperationalIso(today, -1);
    const y = operationalDayBounds(yesterdayIso, timeZone);
    const rows = await this.prisma.ecmException.findMany({
      where: {
        OR: [
          { createdAt: { gte: y.start, lte: y.end } },
          { lifecycle: { notIn: CLOSED } },
        ],
        scheduledJob: { deletedAt: null },
      },
      select: {
        kind: true,
        title: true,
        createdAt: true,
        lifecycle: true,
        context: true,
        scheduledJob: {
          select: {
            jobName: true,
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
      orderBy: { createdAt: 'asc' },
    });
    const byBranch = new Map<
      string,
      { yesterday: DigestRow[]; stillOpen: DigestRow[] }
    >();
    for (const r of rows) {
      const context =
        r.context && typeof r.context === 'object' && !Array.isArray(r.context)
          ? (r.context as Record<string, unknown>)
          : {};
      if (
        context.test === true ||
        officeAlertTier(r.kind, context) === 'URGENT'
      )
        continue;
      const su = r.scheduledJob.serviceUser;
      const row: DigestRow = {
        kind: r.kind,
        title: r.title,
        createdAt: r.createdAt,
        lifecycle: r.lifecycle,
        jobName: r.scheduledJob.jobName,
        serviceUserName:
          su.preferredName?.trim() ||
          [su.firstName, su.lastName].filter(Boolean).join(' ').trim() ||
          'Service user',
      };
      const key = su.locationId ?? '';
      const bucket = byBranch.get(key) ?? { yesterday: [], stillOpen: [] };
      if (r.createdAt >= y.start && r.createdAt <= y.end)
        bucket.yesterday.push(row);
      if (!CLOSED.includes(r.lifecycle)) bucket.stillOpen.push(row);
      byBranch.set(key, bucket);
    }

    const orgWideAll =
      (await this.policy('ALERT_ORG_WIDE_ROLES', {}, 'URGENT_ONLY')) === 'ALL';
    const names = new Map(
      (
        await this.prisma.location.findMany({
          where: { id: { in: [...byBranch.keys()].filter(Boolean) } },
          select: { id: true, name: true },
        })
      ).map((l) => [l.id, l.name] as const),
    );
    let sent = 0;
    const skipped: string[] = [];
    for (const [key, bucket] of byBranch) {
      const locationId = key || null;
      if (
        (await this.policy('ALERT_DIGEST', { locationId }, 'DAILY')) !== 'DAILY'
      ) {
        skipped.push(`${key || 'no branch'}: off`);
        continue;
      }
      const recipients = await resolveManagerUserIds(this.prisma, {
        locationId,
        roleKeys: OFFICE_ALERT_ROLE_KEYS,
        excludeOrgWide: !orgWideAll,
      });
      const mail = buildAlertDigest({
        branchName: (locationId && names.get(locationId)) || 'All branches',
        dayLabel: yesterdayIso,
        yesterday: bucket.yesterday,
        stillOpen: bucket.stillOpen,
        timeZone,
        link: this.delivery.adminLink('/ecm/live?tab=exceptions'),
      });
      const outcome = await this.delivery.emailUsers(recipients, {
        ...mail,
        kind: 'alert-digest',
      });
      if (outcome.sent) sent += 1;
      else
        skipped.push(`${key || 'no branch'}: ${outcome.skipped ?? 'not sent'}`);
    }
    this.logger.log(
      `Office alert digest: ${sent} sent, ${skipped.length} skipped`,
    );
    return jobSuccess({
      day: yesterdayIso,
      branches: byBranch.size,
      sent,
      skipped,
    });
  }
}
