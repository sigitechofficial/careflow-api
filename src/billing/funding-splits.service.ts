import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { AuditEventType, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { VisitReconciliationsService } from './visit-reconciliations.service';
import {
  assertFundingSplitCoverage,
  assertSplitPercentValue,
  findFundingSplitCoverageViolations,
  loadSplitCoverageLines,
  lockServiceUserFunding,
} from './funding-contract.util';
import type { UpdateFundingSplitsDto } from './dto/funding-splits.dto';

/**
 * RP-21: split percentages for a person's funding lines. Splits must total exactly 100% wherever
 * lines overlap, so changing a 60/40 to 70/30 has to change both lines in one transaction.
 */
@Injectable()
export class FundingSplitsService {
  private readonly logger = new Logger(FundingSplitsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
    private readonly orgScope: OrgScopeService,
    private readonly visitReconciliations: VisitReconciliationsService,
  ) {}

  /** Ranges on the record where overlapping lines do not split exactly 100% (Funding tab check). */
  async coverage(actor: RequestUser, serviceUserId: string) {
    await this.orgScope.assertServiceUserInScope(this.orgScope.fromRequestUser(actor), serviceUserId);
    const violations = findFundingSplitCoverageViolations(await loadSplitCoverageLines(this.prisma, serviceUserId));
    return { data: { ok: violations.length === 0, violations } };
  }

  async updateSplits(
    actor: RequestUser,
    serviceUserId: string,
    dto: UpdateFundingSplitsDto,
    meta?: RequestAuditMeta,
  ) {
    await this.orgScope.assertServiceUserInScope(this.orgScope.fromRequestUser(actor), serviceUserId);
    const ids = dto.lines.map((l) => l.fundingId);
    if (new Set(ids).size !== ids.length) {
      throw new BadRequestException('Each funding line can appear only once');
    }
    for (const line of dto.lines) assertSplitPercentValue(line.splitPercent);

    const result = await this.prisma.$transaction(async (tx) => {
      await lockServiceUserFunding(tx, serviceUserId);
      const rows = await tx.serviceUserFunding.findMany({
        where: { id: { in: ids }, serviceUserId, deletedAt: null },
        select: { id: true, splitPercent: true, splitPriority: true, startDate: true, endDate: true },
      });
      if (rows.length !== ids.length) throw new NotFoundException('Funding record not found');
      const before = new Map(rows.map((r) => [r.id, r]));

      for (const line of dto.lines) {
        await tx.serviceUserFunding.update({
          where: { id: line.fundingId },
          data: {
            splitPercent: line.splitPercent == null ? null : new Prisma.Decimal(line.splitPercent),
            ...(line.splitPriority !== undefined ? { splitPriority: line.splitPriority } : {}),
            updatedById: actor.id,
          },
        });
      }
      await assertFundingSplitCoverage(tx, serviceUserId, rows);

      await this.audit.logAudit({
        tx,
        userId: actor.id,
        module: AuditModule.SERVICE_USER,
        action: AuditAction.SERVICE_USER_FUNDING_SPLITS_UPDATED,
        eventType: AuditEventType.UPDATE,
        recordType: 'ServiceUser',
        recordId: serviceUserId,
        description: `Funding splits changed on ${dto.lines.length} line(s)`,
        oldValues: rows.map((r) => ({
          fundingId: r.id,
          splitPercent: r.splitPercent?.toFixed(2) ?? null,
          splitPriority: r.splitPriority,
        })),
        newValues: dto.lines.map((l) => ({
          fundingId: l.fundingId,
          splitPercent: l.splitPercent == null ? null : new Prisma.Decimal(l.splitPercent).toFixed(2),
          splitPriority: l.splitPriority ?? before.get(l.fundingId)!.splitPriority,
        })),
        metadata: { serviceUserId },
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
      });

      return tx.serviceUserFunding.findMany({
        where: { id: { in: ids } },
        select: { id: true, splitPercent: true, splitPriority: true },
      });
    });

    try {
      await this.visitReconciliations.reEvaluateForServiceUser(serviceUserId);
    } catch (err) {
      this.logger.warn(
        `Failed to refresh visit reconciliations after split change for ${serviceUserId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    return { message: 'Funding splits updated', data: result };
  }
}
