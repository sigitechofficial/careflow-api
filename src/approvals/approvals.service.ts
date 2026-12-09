import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  ApprovalDecisionMode,
  ApprovalKind,
  ApprovalRequest,
  ApprovalRequestStatus,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { AuditEventType } from '@prisma/client';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import { isSuperAdmin } from '../common/auth/system-roles';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import {
  APPROVAL_KIND_INFO,
  APPROVAL_KINDS,
  type ApprovalKindPolicy,
  type FinancialApprovalPolicy,
  needsSecondPerson,
  parseFinancialApprovalPolicy,
  validateFinancialApprovalPolicyInput,
} from './approval-policy';
import { type ApprovalSnapshot, canonicalSnapshot, snapshotHash } from './approval-snapshot.util';

type Db = Prisma.TransactionClient | PrismaService;


/** Who is acting: an office user, or the system (automatic quotes) acting under a user's name. */
export type ApprovalActor = Pick<RequestUser, 'id'> & Partial<Pick<RequestUser, 'roles' | 'roleKeys' | 'permissions' | 'assignedLocationIds'>>;

export type ApplyContext = {
  /** The checker (or, for a single-person / system approval, the maker; null for SYSTEM). */
  approverId: string | null;
  mode: ApprovalDecisionMode;
  at: Date;
  reason: string | null;
};

/**
 * What a feature registers for its kind. `currentSnapshot` must build the snapshot exactly as the
 * feature did when it asked (same keys, same money format), so an unchanged record hashes the same.
 */
export interface ApprovalHandler {
  kind: ApprovalKind;
  /** When one kind covers several records (RATE_CHANGE: charge cards and standard quote rates), the record type this handler serves. */
  subjectType?: string;
  /** The record as it is now (what would be approved), or null when it no longer exists / can't be approved. */
  currentSnapshot(tx: Prisma.TransactionClient, request: ApprovalRequest): Promise<ApprovalSnapshot | null>;
  /** Carry out what was approved, inside the decision's transaction (refuse with an HTTP exception). */
  apply(tx: Prisma.TransactionClient, request: ApprovalRequest, ctx: ApplyContext): Promise<void>;
  /** Optional: undo anything the request put on hold when it is rejected, cancelled or superseded. */
  onClosed?(tx: Prisma.TransactionClient, request: ApprovalRequest, status: ApprovalRequestStatus): Promise<void>;
  /** Optional: work after the decision committed (e.g. re-pricing visits). Errors are not the checker's problem. */
  afterCommit?(request: ApprovalRequest): Promise<void>;
  /** Admin path of the record (shown in the queue). */
  link?(request: Pick<ApprovalRequest, 'subjectId' | 'subjectType' | 'snapshot' | 'serviceUserId'>): string | null;
}

export type ApprovalRequestInput = {
  kind: ApprovalKind;
  subjectType: string;
  subjectId: string;
  title: string;
  amount?: Prisma.Decimal | null;
  /** Compared with the policy threshold (in the kind's unit). Defaults to `amount`. */
  measure?: Prisma.Decimal | null;
  snapshot: ApprovalSnapshot;
  locationId?: string | null;
  serviceUserId?: string | null;
  actor: ApprovalActor;
  /**
   * Everyone who prepared the record, latest first (the drafter, the last editor, who calculated it).
   * None of them can approve it. The actor is added when they only ask.
   */
  preparedByIds: Array<string | null | undefined>;
  reason?: string | null;
  /** True when the actor pressed "Approve" (approve now if they are allowed to); false = they only ask. */
  actorApproves: boolean;
  /** An automatic request by the system: approved as SYSTEM only when the policy does not need a second person. */
  system?: boolean;
  meta?: RequestAuditMeta;
};

export type ApprovalOutcome =
  | { outcome: 'APPLIED'; request: ApprovalRequest; mode: ApprovalDecisionMode }
  | { outcome: 'PENDING'; request: ApprovalRequest };

/** Raised after a transaction that superseded a stale request (so the supersession is kept). */
class StaleApprovalError extends Error {
  constructor(readonly requestId: string) {
    super('stale');
  }
}

export function hasPermission(actor: ApprovalActor, permission: string): boolean {
  return Boolean(isSuperAdmin(actor) || actor.permissions?.includes(permission));
}

function uniqueIds(ids: Array<string | null | undefined>): string[] {
  return [...new Set(ids.filter((v): v is string => typeof v === 'string' && v.length > 0))];
}

/**
 * RP-37: the one maker / checker mechanism for money (invoice runs, funding, visit charge changes,
 * quotes, rate changes, credit notes).
 *
 * Rules, the same for every kind:
 *  - the checker is never the maker nor anyone who prepared the record, whatever their role (there is
 *    no Super Admin exception here: an organisation with one approver turns the kind off in the policy,
 *    which is itself audited);
 *  - the checker needs the kind's approve permission and the record in their branch scope;
 *  - the checker approves the snapshot: a record that changed since the request is refused and the
 *    request is superseded;
 *  - the feature's change, the request's decision and the audit entries are written in one transaction;
 *  - requests are never deleted (database trigger), so the queue is also the approval history.
 */
@Injectable()
export class ApprovalsService {
  private readonly handlers = new Map<string, ApprovalHandler>();
  private readonly logger = new Logger(ApprovalsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
    private readonly orgScope: OrgScopeService,
  ) {}

  /** Features register their handler once (in their service constructor or onModuleInit). */
  register(handler: ApprovalHandler): void {
    this.handlers.set(handler.subjectType ? `${handler.kind}:${handler.subjectType}` : handler.kind, handler);
  }

  private findHandler(kind: ApprovalKind, subjectType?: string): ApprovalHandler | undefined {
    return (subjectType ? this.handlers.get(`${kind}:${subjectType}`) : undefined) ?? this.handlers.get(kind);
  }

  private handler(kind: ApprovalKind, subjectType?: string): ApprovalHandler {
    const h = this.findHandler(kind, subjectType);
    if (!h) throw new Error(`No approval handler registered for ${kind}${subjectType ? ` (${subjectType})` : ''}`);
    return h;
  }

  /* ─── policy ─────────────────────────────────────────────────────────── */

  async policy(db: Db = this.prisma): Promise<FinancialApprovalPolicy> {
    const row = await db.organisationGeneralSettings.findFirst({ select: { financialApprovalPolicy: true } });
    return parseFinancialApprovalPolicy(row?.financialApprovalPolicy ?? {});
  }

  async policyLine(kind: ApprovalKind, db: Db = this.prisma): Promise<ApprovalKindPolicy> {
    return (await this.policy(db))[kind];
  }

  async getPolicy() {
    return { data: this.describePolicy(await this.policy()) };
  }

  private describePolicy(policy: FinancialApprovalPolicy) {
    return APPROVAL_KINDS.map((kind) => ({
      kind,
      ...policy[kind],
      label: APPROVAL_KIND_INFO[kind].label,
      unit: APPROVAL_KIND_INFO[kind].unit,
      measureLabel: APPROVAL_KIND_INFO[kind].measureLabel,
      approvePermission: APPROVAL_KIND_INFO[kind].approvePermission,
    }));
  }

  async updatePolicy(actor: RequestUser, input: Record<string, unknown>, meta?: RequestAuditMeta) {
    const errors = validateFinancialApprovalPolicyInput(input);
    if (errors.length) throw new BadRequestException(errors.join('; '));
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.organisationGeneralSettings.findFirst({ select: { id: true, financialApprovalPolicy: true } });
      if (!row) throw new NotFoundException('Organisation settings not found');
      const before = parseFinancialApprovalPolicy(row.financialApprovalPolicy);
      const merged: Record<string, unknown> = { ...before };
      for (const [kind, line] of Object.entries(input)) {
        merged[kind] = { ...before[kind as ApprovalKind], ...(line as object) };
      }
      const next = parseFinancialApprovalPolicy(merged);
      await tx.organisationGeneralSettings.update({
        where: { id: row.id },
        data: { financialApprovalPolicy: next as unknown as Prisma.InputJsonValue },
      });
      await this.audit.logAudit({
        tx,
        userId: actor.id,
        module: AuditModule.SETTINGS,
        action: AuditAction.FINANCIAL_APPROVAL_POLICY_UPDATED,
        eventType: AuditEventType.UPDATE,
        recordType: 'OrganisationGeneralSettings',
        recordId: row.id,
        description: 'Financial approval policy changed',
        oldValues: before as unknown as Record<string, unknown>,
        newValues: next as unknown as Record<string, unknown>,
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });
      return { message: 'Financial approval policy saved', data: this.describePolicy(next) };
    });
  }

  /* ─── asking ─────────────────────────────────────────────────────────── */

  /**
   * Ask for (or give) approval inside the feature's transaction.
   *
   *  - No second person needed (policy): the change is applied now and recorded as POLICY_SINGLE_PERSON
   *    (or SYSTEM for an automatic request).
   *  - Second person needed, and the actor pressed Approve, holds the permission and prepared nothing:
   *    the change is applied now, recorded as SECOND_PERSON (maker = whoever prepared the record).
   *  - Otherwise a PENDING request is made (or the open one kept, when nothing changed) and the record
   *    waits for someone else.
   */
  async request(tx: Prisma.TransactionClient, input: ApprovalRequestInput): Promise<ApprovalOutcome> {
    const handler = this.handler(input.kind, input.subjectType);
    const info = APPROVAL_KIND_INFO[input.kind];
    const line = await this.policyLine(input.kind, tx);
    const measure = input.measure !== undefined ? input.measure : (input.amount ?? null);
    const snapshot = canonicalSnapshot(input.snapshot);
    const hash = snapshotHash(snapshot);
    const prepared = uniqueIds(input.preparedByIds);
    const at = new Date();

    const open = await tx.approvalRequest.findFirst({
      where: { kind: input.kind, subjectId: input.subjectId, status: ApprovalRequestStatus.PENDING },
    });
    if (open && open.snapshotHash !== hash) {
      await this.closePending(tx, open, ApprovalRequestStatus.SUPERSEDED, input.actor.id, 'The record changed after approval was asked for', input.meta);
    } else if (open) {
      // Same record, same values: the actor approves the open request, or it simply keeps waiting.
      if (input.actorApproves && this.canDecide(input.actor, open).ok) {
        await this.applyDecision(tx, handler, open, input.actor.id, ApprovalDecisionMode.SECOND_PERSON, input.reason ?? null, at, input.meta);
        const decided = await tx.approvalRequest.findUniqueOrThrow({ where: { id: open.id } });
        return { outcome: 'APPLIED', request: decided, mode: ApprovalDecisionMode.SECOND_PERSON };
      }
      return { outcome: 'PENDING', request: open };
    }

    const base = {
      kind: input.kind,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      title: input.title.slice(0, 300),
      amount: input.amount ?? null,
      measure,
      snapshot: snapshot as Prisma.InputJsonValue,
      snapshotHash: hash,
      policy: line as unknown as Prisma.InputJsonValue,
      locationId: input.locationId ?? null,
      serviceUserId: input.serviceUserId ?? null,
      requestReason: input.reason?.trim() || null,
      requestedAt: at,
    };

    if (!needsSecondPerson(line, measure)) {
      const mode = input.system ? ApprovalDecisionMode.SYSTEM : ApprovalDecisionMode.POLICY_SINGLE_PERSON;
      const created = await tx.approvalRequest.create({
        data: {
          ...base,
          status: ApprovalRequestStatus.APPROVED,
          requestedById: input.actor.id,
          preparedByIds: prepared,
          decidedById: input.system ? null : input.actor.id,
          decidedAt: at,
          decisionMode: mode,
          decisionReason: input.system
            ? 'Approved automatically within the organisation\'s approval policy'
            : 'No second approver needed under the organisation\'s approval policy',
        },
      });
      await handler.apply(tx, created, { approverId: created.decidedById, mode, at, reason: created.decisionReason });
      await this.auditRequest(tx, created, AuditAction.FINANCIAL_APPROVAL_APPROVED, input.actor.id, input.meta);
      return { outcome: 'APPLIED', request: created, mode };
    }

    const actorPrepared = prepared.includes(input.actor.id);
    const approveNow =
      input.actorApproves && !input.system && prepared.length > 0 && !actorPrepared && hasPermission(input.actor, info.approvePermission);
    if (approveNow) {
      const created = await tx.approvalRequest.create({
        data: {
          ...base,
          status: ApprovalRequestStatus.APPROVED,
          requestedById: prepared[0],
          preparedByIds: prepared,
          decidedById: input.actor.id,
          decidedAt: at,
          decisionMode: ApprovalDecisionMode.SECOND_PERSON,
          decisionReason: input.reason?.trim() || null,
        },
      });
      await handler.apply(tx, created, { approverId: input.actor.id, mode: ApprovalDecisionMode.SECOND_PERSON, at, reason: created.decisionReason });
      await this.auditRequest(tx, created, AuditAction.FINANCIAL_APPROVAL_APPROVED, input.actor.id, input.meta);
      return { outcome: 'APPLIED', request: created, mode: ApprovalDecisionMode.SECOND_PERSON };
    }

    const created = await tx.approvalRequest
      .create({
        data: {
          ...base,
          status: ApprovalRequestStatus.PENDING,
          requestedById: input.actor.id,
          preparedByIds: uniqueIds([...prepared, input.actor.id]),
        },
      })
      .catch((e: unknown) => {
        // One pending request per kind and record (partial unique index): two people asked at once.
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
          throw new ConflictException('Someone asked for approval of this record at the same moment. Reload it to see the request.');
        }
        throw e;
      });
    await this.auditRequest(tx, created, AuditAction.FINANCIAL_APPROVAL_REQUESTED, input.actor.id, input.meta);
    return { outcome: 'PENDING', request: created };
  }

  /** A feature changed the record: its open request (if any) can no longer be approved. */
  async supersedePending(
    tx: Prisma.TransactionClient,
    kind: ApprovalKind,
    subjectId: string,
    actorId: string | null,
    reason: string,
  ): Promise<number> {
    const open = await tx.approvalRequest.findMany({ where: { kind, subjectId, status: ApprovalRequestStatus.PENDING } });
    for (const r of open) await this.closePending(tx, r, ApprovalRequestStatus.SUPERSEDED, actorId, reason);
    return open.length;
  }

  async pendingFor(kind: ApprovalKind, subjectId: string, db: Db = this.prisma) {
    return db.approvalRequest.findFirst({ where: { kind, subjectId, status: ApprovalRequestStatus.PENDING } });
  }

  /** Pending requests for several records of one kind (for list badges). */
  async pendingForMany(kind: ApprovalKind, subjectIds: string[], db: Db = this.prisma) {
    if (!subjectIds.length) return new Map<string, ApprovalRequest>();
    const rows = await db.approvalRequest.findMany({
      where: { kind, subjectId: { in: subjectIds }, status: ApprovalRequestStatus.PENDING },
    });
    return new Map(rows.map((r) => [r.subjectId, r]));
  }

  /* ─── deciding ───────────────────────────────────────────────────────── */

  /** Whether the actor may approve or reject the request (permission + not the maker). */
  canDecide(actor: ApprovalActor, request: Pick<ApprovalRequest, 'kind' | 'requestedById' | 'preparedByIds'>): { ok: boolean; reason?: string } {
    const info = APPROVAL_KIND_INFO[request.kind];
    if (!hasPermission(actor, info.approvePermission)) {
      return { ok: false, reason: `Needs the "${info.approvePermission}" permission.` };
    }
    if (request.requestedById === actor.id) {
      return { ok: false, reason: 'You asked for this approval. Someone else must approve it.' };
    }
    if ((request.preparedByIds ?? []).includes(actor.id)) {
      return { ok: false, reason: 'You prepared this record. Someone else must approve it.' };
    }
    return { ok: true };
  }

  async approve(actor: RequestUser, id: string, reason: string | undefined, meta?: RequestAuditMeta) {
    return this.decide(actor, id, 'APPROVE', reason, meta);
  }

  async reject(actor: RequestUser, id: string, reason: string, meta?: RequestAuditMeta) {
    if (!reason || reason.trim().length < 5) {
      throw new BadRequestException('Say why the request is rejected (at least 5 characters)');
    }
    return this.decide(actor, id, 'REJECT', reason, meta);
  }

  private async decide(actor: RequestUser, id: string, decision: 'APPROVE' | 'REJECT', reason: string | undefined, meta?: RequestAuditMeta) {
    await this.assertInScope(actor, id);
    let approved: ApprovalRequest | null = null;
    try {
      await this.prisma.$transaction(async (tx) => {
        const request = await this.lockPending(tx, id);
        const allowed = this.canDecide(actor, request);
        if (!allowed.ok) throw new ForbiddenException(allowed.reason);
        const handler = this.handler(request.kind, request.subjectType);
        const at = new Date();
        if (decision === 'REJECT') {
          await this.closePending(tx, request, ApprovalRequestStatus.REJECTED, actor.id, reason!.trim(), meta);
          return;
        }
        await this.applyDecision(tx, handler, request, actor.id, ApprovalDecisionMode.SECOND_PERSON, reason?.trim() || null, at, meta);
        approved = request;
      });
    } catch (e) {
      if (e instanceof StaleApprovalError) {
        await this.prisma.$transaction(async (tx) => {
          const request = await tx.approvalRequest.findUnique({ where: { id: e.requestId } });
          if (request?.status === ApprovalRequestStatus.PENDING) {
            await this.closePending(tx, request, ApprovalRequestStatus.SUPERSEDED, actor.id, 'The record changed after approval was asked for', meta);
          }
        });
        throw new ConflictException(
          'The record changed after approval was asked for, so this request can no longer be approved. It has been marked superseded: check the record and ask again.',
        );
      }
      throw e;
    }
    if (approved) await this.runAfterCommit(approved);
    return this.getById(actor, id);
  }

  /** Follow-up work after an approval committed (the approval itself stands whatever happens here). */
  async runAfterCommit(request: ApprovalRequest) {
    try {
      await this.findHandler(request.kind, request.subjectType)?.afterCommit?.(request);
    } catch (e) {
      this.logger.warn(`After-approval work for ${request.kind} ${request.subjectId} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** The maker withdraws their request (or an approver clears it). */
  async cancel(actor: RequestUser, id: string, reason: string | undefined, meta?: RequestAuditMeta) {
    await this.assertInScope(actor, id);
    await this.prisma.$transaction(async (tx) => {
      const request = await this.lockPending(tx, id);
      const isMaker = request.requestedById === actor.id;
      if (!isMaker && !hasPermission(actor, APPROVAL_KIND_INFO[request.kind].approvePermission)) {
        throw new ForbiddenException('Only the person who asked, or an approver, can withdraw this request');
      }
      await this.closePending(tx, request, ApprovalRequestStatus.CANCELLED, actor.id, reason?.trim() || 'Withdrawn', meta);
    });
    return this.getById(actor, id);
  }

  private async lockPending(tx: Prisma.TransactionClient, id: string): Promise<ApprovalRequest> {
    await tx.$queryRaw`SELECT "id" FROM "billing"."ApprovalRequest" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const request = await tx.approvalRequest.findUnique({ where: { id } });
    if (!request) throw new NotFoundException('Approval request not found');
    if (request.status !== ApprovalRequestStatus.PENDING) {
      throw new ConflictException(`This request is already ${request.status.toLowerCase()}`);
    }
    return request;
  }

  private async applyDecision(
    tx: Prisma.TransactionClient,
    handler: ApprovalHandler,
    request: ApprovalRequest,
    approverId: string,
    mode: ApprovalDecisionMode,
    reason: string | null,
    at: Date,
    meta?: RequestAuditMeta,
  ) {
    const current = await handler.currentSnapshot(tx, request);
    if (!current || snapshotHash(current) !== request.snapshotHash) throw new StaleApprovalError(request.id);
    const done = await tx.approvalRequest.updateMany({
      where: { id: request.id, status: ApprovalRequestStatus.PENDING },
      data: { status: ApprovalRequestStatus.APPROVED, decidedById: approverId, decidedAt: at, decisionMode: mode, decisionReason: reason },
    });
    if (!done.count) throw new ConflictException('This request was decided by someone else — reload it');
    const decided = await tx.approvalRequest.findUniqueOrThrow({ where: { id: request.id } });
    await handler.apply(tx, decided, { approverId, mode, at, reason });
    await this.auditRequest(tx, decided, AuditAction.FINANCIAL_APPROVAL_APPROVED, approverId, meta);
  }

  private async closePending(
    tx: Prisma.TransactionClient,
    request: ApprovalRequest,
    status: 'REJECTED' | 'CANCELLED' | 'SUPERSEDED',
    actorId: string | null,
    reason: string,
    meta?: RequestAuditMeta,
  ) {
    const at = new Date();
    const done = await tx.approvalRequest.updateMany({
      where: { id: request.id, status: ApprovalRequestStatus.PENDING },
      data: {
        status,
        decidedById: status === ApprovalRequestStatus.REJECTED ? actorId : status === 'CANCELLED' ? actorId : null,
        decidedAt: at,
        decisionReason: reason.slice(0, 2000),
      },
    });
    if (!done.count) return;
    const closed = await tx.approvalRequest.findUniqueOrThrow({ where: { id: request.id } });
    await this.findHandler(request.kind, request.subjectType)?.onClosed?.(tx, closed, status);
    const action =
      status === 'REJECTED'
        ? AuditAction.FINANCIAL_APPROVAL_REJECTED
        : status === 'CANCELLED'
          ? AuditAction.FINANCIAL_APPROVAL_CANCELLED
          : AuditAction.FINANCIAL_APPROVAL_SUPERSEDED;
    await this.auditRequest(tx, closed, action, actorId, meta);
  }

  private async auditRequest(
    tx: Prisma.TransactionClient,
    request: ApprovalRequest,
    action: AuditAction,
    actorId: string | null,
    meta?: RequestAuditMeta,
  ) {
    await this.audit.logAudit({
      tx,
      userId: actorId ?? undefined,
      module: AuditModule.BILLING,
      action,
      eventType: action === AuditAction.FINANCIAL_APPROVAL_REQUESTED ? AuditEventType.CREATE : AuditEventType.UPDATE,
      recordType: request.subjectType,
      recordId: request.subjectId,
      description: `${APPROVAL_KIND_INFO[request.kind].label}: ${request.title} — ${request.status.toLowerCase()}`,
      newValues: {
        approvalRequestId: request.id,
        kind: request.kind,
        status: request.status,
        amount: request.amount?.toFixed(2) ?? null,
        requestedById: request.requestedById,
        decidedById: request.decidedById,
        decisionMode: request.decisionMode,
        reason: request.decisionReason ?? request.requestReason,
        snapshot: request.snapshot as Record<string, unknown>,
      },
      metadata: { approvalRequestId: request.id, serviceUserId: request.serviceUserId, locationId: request.locationId },
      ipAddress: meta?.ipAddress ?? undefined,
      userAgent: meta?.userAgent ?? undefined,
    });
  }

  /* ─── reading (the Approvals queue) ──────────────────────────────────── */

  private async assertInScope(actor: RequestUser, id: string) {
    await this.orgScope.assertApprovalRequestInScope(this.orgScope.fromRequestUser(actor), id);
  }

  /** Branch scope of the queue: company-wide users see all; others their branches' requests and the
   * organisation-wide kinds they hold the organisation permission for. */
  scopeWhere(actor: RequestUser): Prisma.ApprovalRequestWhereInput | undefined {
    const scope = this.orgScope.fromRequestUser(actor);
    if (scope.locationIds === null) return undefined;
    const orgKinds = APPROVAL_KINDS.filter((k) => {
      const p = APPROVAL_KIND_INFO[k].organisationPermission;
      return p ? scope.permissions.includes(p) : false;
    });
    return {
      OR: [
        { locationId: { in: scope.locationIds } },
        ...(orgKinds.length ? [{ locationId: null, serviceUserId: null, kind: { in: orgKinds } }] : []),
      ],
    };
  }

  async list(
    actor: RequestUser,
    query: { status?: string; kind?: string; locationId?: string; subjectId?: string; mine?: string; limit?: number },
  ) {
    const and: Prisma.ApprovalRequestWhereInput[] = [];
    const scoped = this.scopeWhere(actor);
    if (scoped) and.push(scoped);
    const status = (query.status ?? 'PENDING').toUpperCase();
    if (status !== 'ALL') {
      if (!(Object.values(ApprovalRequestStatus) as string[]).includes(status)) throw new BadRequestException('Unknown status');
      and.push({ status: status as ApprovalRequestStatus });
    }
    if (query.kind) {
      if (!APPROVAL_KINDS.includes(query.kind as ApprovalKind)) throw new BadRequestException('Unknown approval kind');
      and.push({ kind: query.kind as ApprovalKind });
    }
    if (query.locationId) {
      this.orgScope.assertLocationAccess(this.orgScope.fromRequestUser(actor), query.locationId);
      and.push({ locationId: query.locationId });
    }
    if (query.subjectId) and.push({ subjectId: query.subjectId });
    if (query.mine === 'true') and.push({ requestedById: actor.id });
    const rows = await this.prisma.approvalRequest.findMany({
      where: and.length ? { AND: and } : {},
      orderBy: [{ requestedAt: status === 'PENDING' ? 'asc' : 'desc' }],
      take: Math.min(Math.max(query.limit ?? 200, 1), 500),
    });
    return { data: await this.present(actor, rows) };
  }

  async summary(actor: RequestUser) {
    const scoped = this.scopeWhere(actor);
    const rows = await this.prisma.approvalRequest.findMany({
      where: { AND: [{ status: ApprovalRequestStatus.PENDING }, ...(scoped ? [scoped] : [])] },
      select: { kind: true, requestedById: true, preparedByIds: true },
    });
    const forMe = rows.filter((r) => this.canDecide(actor, r).ok).length;
    const byKind = Object.fromEntries(APPROVAL_KINDS.map((k) => [k, rows.filter((r) => r.kind === k).length]));
    return { data: { pending: rows.length, awaitingMe: forMe, byKind } };
  }

  async getById(actor: RequestUser, id: string) {
    await this.assertInScope(actor, id);
    const row = await this.prisma.approvalRequest.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Approval request not found');
    const [presented] = await this.present(actor, [row]);
    return { data: presented };
  }

  /** History of requests for one record (shown on the record's page). */
  async historyFor(actor: RequestUser, kind: ApprovalKind, subjectId: string) {
    const rows = await this.prisma.approvalRequest.findMany({
      where: { kind, subjectId },
      orderBy: { requestedAt: 'desc' },
    });
    return this.present(actor, rows);
  }

  async present(actor: ApprovalActor, rows: ApprovalRequest[]) {
    const userIds = uniqueIds(rows.flatMap((r) => [r.requestedById, r.decidedById, ...(r.preparedByIds ?? [])]));
    const users = userIds.length
      ? await this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, firstName: true, lastName: true, email: true } })
      : [];
    const name = (id: string | null) => {
      if (!id) return null;
      const u = users.find((x) => x.id === id);
      return u ? [u.firstName, u.lastName].filter(Boolean).join(' ') || u.email : 'Unknown user';
    };
    return rows.map((r) => {
      const info = APPROVAL_KIND_INFO[r.kind];
      const decide = r.status === ApprovalRequestStatus.PENDING ? this.canDecide(actor, r) : { ok: false };
      return {
        id: r.id,
        kind: r.kind,
        kindLabel: info.label,
        status: r.status,
        title: r.title,
        amount: r.amount?.toFixed(2) ?? null,
        measure: r.measure?.toFixed(2) ?? null,
        unit: info.unit,
        subjectType: r.subjectType,
        subjectId: r.subjectId,
        serviceUserId: r.serviceUserId,
        locationId: r.locationId,
        link: this.findHandler(r.kind, r.subjectType)?.link?.(r) ?? null,
        snapshot: r.snapshot,
        policy: r.policy,
        requestedBy: { id: r.requestedById, name: name(r.requestedById) },
        requestedAt: r.requestedAt.toISOString(),
        requestReason: r.requestReason,
        preparedBy: (r.preparedByIds ?? []).map((id) => ({ id, name: name(id) })),
        decidedBy: r.decidedById ? { id: r.decidedById, name: name(r.decidedById) } : null,
        decidedAt: r.decidedAt?.toISOString() ?? null,
        decisionMode: r.decisionMode,
        decisionReason: r.decisionReason,
        canApprove: decide.ok,
        cannotApproveReason: r.status === ApprovalRequestStatus.PENDING && !decide.ok ? (decide.reason ?? null) : null,
        canCancel:
          r.status === ApprovalRequestStatus.PENDING &&
          (r.requestedById === actor.id || hasPermission(actor, info.approvePermission)),
      };
    });
  }
}
