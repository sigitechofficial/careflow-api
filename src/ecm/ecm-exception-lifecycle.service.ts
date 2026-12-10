import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import {
  EcmExceptionKind,
  EcmExceptionLifecycle,
  Prisma,
  type EcmException,
} from '@prisma/client';
import { VisitTimelineService } from '../employee-app/visit-timeline.service';
import { sosOfficeTimelineEvent } from '../employee-app/visit-timeline-events.util';
import {
  FOLLOW_UP_REQUIRED_MESSAGE,
  followUpRequiredBeforeResolve,
  takesFollowUps,
} from './ecm-follow-up.util';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { CarePolicyService } from '../care-policies/care-policy.service';

type Db = PrismaService | Prisma.TransactionClient;

/** Who moved the alert: an office user, or the system (with a reason the office can read). */
export type EcmLifecycleActor = {
  userId?: string | null;
  /** Shown as "Handled by …" when there is no user (e.g. "the carer's check-in"). */
  systemLabel?: string;
};

/** Once an alert reaches one of these, nobody else needs to act on it (D5). */
export const HANDLED_LIFECYCLES: readonly EcmExceptionLifecycle[] = [
  EcmExceptionLifecycle.ACKNOWLEDGED,
  EcmExceptionLifecycle.ACTION_TAKEN,
  EcmExceptionLifecycle.RESOLVED,
  EcmExceptionLifecycle.MANAGER_REVIEWED,
  EcmExceptionLifecycle.CLOSED,
];

const STAMP_FIELDS = {
  acknowledgedAt: true,
  acknowledgedById: true,
  firstActionAt: true,
  resolvedAt: true,
  resolvedById: true,
  closedAt: true,
  closedById: true,
} as const;

type StampRow = Pick<EcmException, keyof typeof STAMP_FIELDS>;

/**
 * The timestamps a transition sets. A value already on the alert is kept (the first
 * acknowledgement stays the first), and an explicit value from the caller always wins.
 */
export function lifecycleStamps(
  to: EcmExceptionLifecycle,
  current: StampRow,
  userId: string | null,
  at: Date,
): Prisma.EcmExceptionUncheckedUpdateInput {
  const out: Prisma.EcmExceptionUncheckedUpdateInput = {};
  const handled = HANDLED_LIFECYCLES.includes(to);
  if (handled && !current.firstActionAt) out.firstActionAt = at;
  if (to === EcmExceptionLifecycle.ACKNOWLEDGED && !current.acknowledgedAt) {
    out.acknowledgedAt = at;
    out.acknowledgedById = userId;
  }
  // Closing does not imply resolving (an alert can be closed as not needed): no resolvedAt here.
  if (to === EcmExceptionLifecycle.RESOLVED && !current.resolvedAt) {
    out.resolvedAt = at;
    out.resolvedById = userId;
  }
  if (to === EcmExceptionLifecycle.CLOSED && !current.closedAt) {
    out.closedAt = at;
    out.closedById = userId;
  }
  return out;
}

/**
 * A1: the one way an ECM alert changes state. Every acknowledge, action, resolve and close goes
 * through here, so the office bell always follows: each recipient's notification about the
 * alert is shown as "Handled by {name} · {time}" (D5) instead of waiting for someone else to act.
 * Callers keep their own ECM audit events (what was decided and why).
 */
@Injectable()
export class EcmExceptionLifecycleService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly carePolicy?: CarePolicyService,
    /** RC12 (X20): SOS acknowledged / closed go into the visit log with the state change. */
    @Optional() private readonly visitTimeline?: VisitTimelineService,
  ) {}

  async transition(
    id: string,
    to: EcmExceptionLifecycle,
    actor: EcmLifecycleActor,
    opts: {
      data?: Prisma.EcmExceptionUncheckedUpdateInput;
      tx?: Prisma.TransactionClient;
      at?: Date;
    } = {},
  ): Promise<EcmException> {
    const db: Db = opts.tx ?? this.prisma;
    const at = opts.at ?? new Date();
    const current = await db.ecmException.findUnique({
      where: { id },
      select: STAMP_FIELDS,
    });
    if (!current) throw new NotFoundException('Exception not found');
    await this.assertFollowUpBeforeResolve(db, id, to, actor);
    const step =
      to === EcmExceptionLifecycle.ACKNOWLEDGED
        ? ('acknowledged' as const)
        : to === EcmExceptionLifecycle.CLOSED
          ? ('closed' as const)
          : null;
    const write = async (client: Db) => {
      const row = await client.ecmException.update({
        where: { id },
        data: {
          ...lifecycleStamps(to, current, actor.userId ?? null, at),
          ...(opts.data ?? {}),
          lifecycle: to,
        },
      });
      // RC12 (X20): the office's answer to an SOS is in the visit log, saved with the state change.
      if (step && this.visitTimeline && row.kind === EcmExceptionKind.CARER_SOS && client !== this.prisma) {
        await this.visitTimeline.record(
          sosOfficeTimelineEvent({
            scheduledJobId: row.scheduledJobId,
            exceptionId: row.id,
            step,
            byName: await this.actorName(actor),
            byUserId: actor.userId ?? null,
            occurredAt: at,
            note: step === 'closed' ? row.resolutionNote : null,
          }),
          client,
        );
      }
      return row;
    };
    const sos = step && this.visitTimeline ? await this.isSos(db, id) : false;
    const updated = opts.tx
      ? await write(opts.tx)
      : sos
        ? await this.prisma.$transaction((tx) => write(tx))
        : await write(this.prisma);
    // Inside a caller's transaction the bell is updated by publishHandled() after commit.
    if (!opts.tx && HANDLED_LIFECYCLES.includes(to)) {
      await this.publishHandled([id], to, actor, at);
    }
    return updated;
  }

  /** Several alerts at once (e.g. a visit reset closes every open alert on it). */
  async transitionMany(
    ids: string[],
    to: EcmExceptionLifecycle,
    actor: EcmLifecycleActor,
    opts: {
      data?: Prisma.EcmExceptionUncheckedUpdateInput;
      tx?: Prisma.TransactionClient;
      at?: Date;
    } = {},
  ): Promise<void> {
    for (const id of ids) {
      await this.transition(id, to, actor, opts);
    }
  }

  /** Marks the bell notifications about these alerts as handled, for every recipient. */
  async publishHandled(
    ids: string[],
    to: EcmExceptionLifecycle,
    actor: EcmLifecycleActor,
    at: Date = new Date(),
  ): Promise<void> {
    if (!ids.length || !this.notifications || !HANDLED_LIFECYCLES.includes(to))
      return;
    try {
      // D5 / D19: the organisation chooses whether others keep it greyed or lose it.
      const mode = this.carePolicy
        ? await this.carePolicy.value<string>('HANDLED_ALERT_IN_BELL')
        : 'KEEP';
      await this.notifications.markHandledForRecords(
        'EcmException',
        ids,
        { action: to, byName: await this.actorName(actor), at },
        {
          removeForOthers: mode === 'REMOVE_FOR_OTHERS',
          actorUserId: actor.userId ?? null,
        },
      );
    } catch {
      // The alert's own state is already saved; a bell refresh failure must not undo it.
    }
  }

  /**
   * RC1 / D2 (X14, A9): an office user can't resolve or close "Unable to start" until a follow-up step
   * is logged, when UNABLE_TO_START_FOLLOW_UP_REQUIRED asks for one. System transitions (a visit reset,
   * a re-evaluation) are not office decisions and pass.
   */
  private async assertFollowUpBeforeResolve(
    db: Db,
    id: string,
    to: EcmExceptionLifecycle,
    actor: EcmLifecycleActor,
  ): Promise<void> {
    if (!actor.userId) return;
    if (
      to !== EcmExceptionLifecycle.RESOLVED &&
      to !== EcmExceptionLifecycle.CLOSED &&
      to !== EcmExceptionLifecycle.MANAGER_REVIEWED
    ) {
      return;
    }
    const row = await db.ecmException.findUnique({
      where: { id },
      select: { kind: true, lifecycle: true, context: true, scheduledJob: { select: { serviceUserId: true } } },
    });
    if (!row || !takesFollowUps(row.kind)) return;
    // Closing an alert already resolved was checked when it was resolved.
    if (row.lifecycle === EcmExceptionLifecycle.RESOLVED || row.lifecycle === EcmExceptionLifecycle.MANAGER_REVIEWED) {
      return;
    }
    const policy = this.carePolicy
      ? await this.carePolicy.value<string>('UNABLE_TO_START_FOLLOW_UP_REQUIRED', {
          serviceUserId: row.scheduledJob?.serviceUserId ?? null,
        })
      : 'ALL';
    const ctx = row.context && typeof row.context === 'object' ? (row.context as Record<string, unknown>) : {};
    const reasonCode = typeof ctx.reasonCode === 'string' ? ctx.reasonCode : null;
    if (!followUpRequiredBeforeResolve(policy, reasonCode)) return;
    const steps = await db.ecmExceptionFollowUp.count({ where: { ecmExceptionId: id } });
    if (steps === 0) throw new BadRequestException(FOLLOW_UP_REQUIRED_MESSAGE);
  }

  private async isSos(db: Db, id: string): Promise<boolean> {
    const row = await db.ecmException.findUnique({ where: { id }, select: { kind: true } });
    return row?.kind === EcmExceptionKind.CARER_SOS;
  }

  private async actorName(actor: EcmLifecycleActor): Promise<string> {
    if (actor.userId) {
      const u = await this.prisma.user.findUnique({
        where: { id: actor.userId },
        select: { firstName: true, lastName: true, email: true },
      });
      const name = [u?.firstName, u?.lastName].filter(Boolean).join(' ').trim();
      if (name) return name;
      if (u?.email) return u.email;
    }
    return actor.systemLabel ?? 'the system';
  }
}
