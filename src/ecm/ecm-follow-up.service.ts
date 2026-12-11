import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { EcmAuditEventType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CarePolicyService } from '../care-policies/care-policy.service';
import {
  DEFAULT_UNABLE_TO_START_FOLLOW_UP_ACTIONS,
  type TaskOutcomeReason,
} from '../care-policies/care-policy.catalog';
import { EcmAuditService } from './ecm-audit.service';
import { takesFollowUps } from './ecm-follow-up.util';

export type EcmFollowUpRow = {
  id: string;
  actionCode: string;
  actionLabel: string;
  note: string | null;
  occurredAt: string;
  createdByUserId: string;
  createdByName: string;
};

/**
 * RC1 / D2 (X14, A9): the office's follow-up log on an alert. A step comes from the
 * UNABLE_TO_START_FOLLOW_UP_ACTIONS policy; resolving is gated in EcmExceptionLifecycleService.
 */
@Injectable()
export class EcmFollowUpService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: EcmAuditService,
    @Optional() private readonly carePolicies?: CarePolicyService,
  ) {}

  async actions(): Promise<TaskOutcomeReason[]> {
    if (!this.carePolicies) return DEFAULT_UNABLE_TO_START_FOLLOW_UP_ACTIONS;
    return this.carePolicies.value<TaskOutcomeReason[]>(
      'UNABLE_TO_START_FOLLOW_UP_ACTIONS',
    );
  }

  async list(
    exceptionId: string,
  ): Promise<{ data: EcmFollowUpRow[]; actions: TaskOutcomeReason[] }> {
    await this.requireException(exceptionId);
    const rows = await this.prisma.ecmExceptionFollowUp.findMany({
      where: { ecmExceptionId: exceptionId },
      orderBy: [{ occurredAt: 'asc' }, { createdAt: 'asc' }],
    });
    const names = await this.userNames(rows.map((r) => r.createdByUserId));
    return {
      data: rows.map((r) => ({
        id: r.id,
        actionCode: r.actionCode,
        actionLabel: r.actionLabel,
        note: r.note,
        occurredAt: r.occurredAt.toISOString(),
        createdByUserId: r.createdByUserId,
        createdByName: names.get(r.createdByUserId) ?? 'Office',
      })),
      actions: (await this.actions()).filter((a) => a.active),
    };
  }

  async add(
    exceptionId: string,
    userId: string,
    input: {
      actionCode: string;
      note?: string | null;
      occurredAt?: string | null;
    },
  ) {
    const exception = await this.requireException(exceptionId);
    if (!takesFollowUps(exception.kind)) {
      throw new BadRequestException(
        'Follow-up steps are logged on "Unable to start" alerts',
      );
    }
    const code = input.actionCode?.trim().toUpperCase();
    const action = (await this.actions()).find(
      (a) => a.code === code && a.active,
    );
    if (!action)
      throw new BadRequestException('Choose a follow-up step from the list');
    const note = input.note?.trim() || null;
    if (action.needsNote && !note) {
      throw new BadRequestException(`Add a note for "${action.label}"`);
    }
    const occurredAt = input.occurredAt
      ? new Date(input.occurredAt)
      : new Date();
    if (
      Number.isNaN(occurredAt.getTime()) ||
      occurredAt.getTime() > Date.now() + 5 * 60_000
    ) {
      throw new BadRequestException(
        'The time of the step must be now or earlier',
      );
    }
    const row = await this.prisma.ecmExceptionFollowUp.create({
      data: {
        ecmExceptionId: exceptionId,
        actionCode: action.code,
        actionLabel: action.label.slice(0, 120),
        note,
        occurredAt,
        createdByUserId: userId,
      },
    });
    // The first step is the office's first action on the alert (response time).
    if (!exception.firstActionAt) {
      await this.prisma.ecmException.update({
        where: { id: exceptionId },
        data: { firstActionAt: new Date() },
      });
    }
    await this.audit.append({
      eventType: EcmAuditEventType.OTHER,
      scheduledJobId: exception.scheduledJobId,
      ecmExceptionId: exceptionId,
      actorUserId: userId,
      summary: `Follow-up: ${action.label}`,
      detail: { actionCode: action.code, note },
    });
    return row;
  }

  private async requireException(id: string) {
    const row = await this.prisma.ecmException.findUnique({
      where: { id },
      select: {
        id: true,
        kind: true,
        scheduledJobId: true,
        firstActionAt: true,
      },
    });
    if (!row) throw new NotFoundException('Exception not found');
    return row;
  }

  private async userNames(ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const users = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(ids)] } },
      select: { id: true, firstName: true, lastName: true, email: true },
    });
    return new Map(
      users.map((u) => [
        u.id,
        [u.firstName, u.lastName].filter(Boolean).join(' ').trim() ||
          u.email ||
          'Office',
      ]),
    );
  }
}
