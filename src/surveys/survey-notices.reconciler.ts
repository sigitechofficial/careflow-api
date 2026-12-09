import { Injectable, Logger, Optional } from '@nestjs/common';
import { SurveyStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SURVEY_EVENT_DUE_TASK_SOURCE } from './survey-event-triggers.service';
import { SURVEY_CALL_LIST_TASK_SOURCE } from './survey-reminders.service';

const OPEN_TASK = ['OPEN', 'IN_PROGRESS'] as const;
const CLOSED_SURVEY = new Set<SurveyStatus>([SurveyStatus.CLOSED]);

/**
 * Survey notices follow what they ask for (NTF-026). Run with the survey job (every minute, bounded):
 * - a follow-up alert is resolved once its outcome is recorded;
 * - an action notice once the action is closed, or given to someone else;
 * - "survey to offer" / "calls to make" once their task is done;
 * - "survey not sent" once a later send went out or the survey closed;
 * - "please collect answers" and the daily answer count once the survey closed.
 */
@Injectable()
export class SurveyNoticesReconciler {
  private readonly logger = new Logger(SurveyNoticesReconciler.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  async run(limit = 200): Promise<number> {
    if (!this.notifications) return 0;
    const open = await this.prisma.notification.findMany({
      where: { resolvedAt: null, kind: { startsWith: 'survey.' } },
      select: {
        id: true,
        kind: true,
        recordType: true,
        recordId: true,
        metadata: true,
        createdAt: true,
        recipients: { select: { userId: true } },
      },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
    let resolved = 0;
    for (const n of open) {
      const reason = await this.reasonFor(n).catch((e) => {
        this.logger.warn(`Survey notice ${n.id} not checked: ${String(e)}`);
        return null;
      });
      if (reason) resolved += await this.notifications.resolve({ ids: [n.id], reason });
    }
    return resolved;
  }

  private surveyIdOf(n: { recordType: string | null; recordId: string | null; metadata: unknown }): string | null {
    const meta = (n.metadata ?? {}) as Record<string, unknown>;
    if (typeof meta.surveyId === 'string') return meta.surveyId;
    return n.recordType === 'Survey' ? n.recordId : null;
  }

  private async reasonFor(n: {
    kind: string | null;
    recordType: string | null;
    recordId: string | null;
    metadata: unknown;
    createdAt: Date;
    recipients: Array<{ userId: string }>;
  }): Promise<string | null> {
    if (n.recordType === 'SurveyAlert' && n.recordId) {
      const a = await this.prisma.surveyAlert.findUnique({ where: { id: n.recordId }, select: { outcomeKind: true } });
      if (!a) return 'The follow-up was removed';
      return a.outcomeKind ? 'Follow-up dealt with' : null;
    }
    if (n.recordType === 'SurveyAction' && n.recordId) {
      const a = await this.prisma.surveyAction.findUnique({ where: { id: n.recordId }, select: { status: true, ownerUserId: true } });
      if (!a) return 'The action was removed';
      if (a.status !== 'OPEN') return 'Action closed';
      if (a.ownerUserId && !n.recipients.some((r) => r.userId === a.ownerUserId)) return 'Given to someone else';
      return null;
    }
    const surveyId = this.surveyIdOf(n);
    if (!surveyId) return null;
    const survey = await this.prisma.survey.findUnique({ where: { id: surveyId }, select: { status: true, distributedAt: true, deletedAt: true } });
    if (!survey || survey.deletedAt) return 'The survey was removed';
    const closed = CLOSED_SURVEY.has(survey.status);
    switch (n.kind) {
      case 'survey.event_due':
      case 'survey.call_list': {
        const source = n.kind === 'survey.event_due' ? SURVEY_EVENT_DUE_TASK_SOURCE : SURVEY_CALL_LIST_TASK_SOURCE;
        const task = await this.prisma.roleTask.findFirst({
          where: { sourceType: source, sourceId: surveyId, status: { in: [...OPEN_TASK] } },
          select: { id: true },
        });
        return task ? null : closed ? 'The survey closed' : 'Done';
      }
      case 'survey.distribution_failed':
        if (closed) return 'The survey closed';
        return survey.distributedAt && survey.distributedAt > n.createdAt ? 'Sent since' : null;
      case 'survey.collect_asked':
      case 'survey.response_submitted':
      case 'survey.unlinked_answers_day':
        return closed ? 'The survey closed' : null;
      default:
        return null;
    }
  }
}
