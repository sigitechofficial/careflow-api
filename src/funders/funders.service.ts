import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { buildPaginationMeta } from '../common/utils/pagination.util';
import { auditSnapshot } from '../common/utils/audit-snapshot.util';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { FunderQueryDto } from './dto/funder-query.dto';
import { CreateFunderDto } from './dto/create-funder.dto';
import { UpdateFunderDto } from './dto/update-funder.dto';
import { assertDefaultChargeCard } from '../billing/charge-card-assignment.util';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { fundersVisibleFor } from './funder-scope.util';
import { BILLING_ORGANISATION_SCOPE_PERMISSION } from '../common/scope/organisation-scope-permissions';

@Injectable()
export class FundersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
    private readonly orgScope: OrgScopeService,
  ) {}

  async list(query: FunderQueryDto, actor?: RequestUser) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;
    if (query.serviceUserId) {
      if (!actor) throw new NotFoundException('Service user not found');
      await this.orgScope.assertServiceUserInScope(this.orgScope.fromRequestUser(actor), query.serviceUserId);
    }
    // Private payer accounts belong to one person's record; never in the organisation's list.
    const where: Prisma.FunderWhereInput = { deletedAt: null, AND: [fundersVisibleFor(query.serviceUserId)] };
    if (query.isActive !== undefined) where.isActive = query.isActive;
    if (query.fundingTypeId) where.fundingTypeId = query.fundingTypeId;
    if (query.search?.trim()) {
      const s = query.search.trim();
      where.OR = [
        { name: { contains: s, mode: 'insensitive' } },
        { code: { contains: s, mode: 'insensitive' } },
        { contactName: { contains: s, mode: 'insensitive' } },
        { email: { contains: s, mode: 'insensitive' } },
      ];
    }
    const sortBy = query.sortBy ?? 'name';
    const sortOrder = query.sortOrder ?? 'asc';
    const orderBy: Prisma.FunderOrderByWithRelationInput = { [sortBy]: sortOrder };
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.funder.count({ where }),
      this.prisma.funder.findMany({
        where,
        orderBy,
        skip,
        take: limit,
        include: {
          fundingType: { select: { id: true, name: true, code: true } },
          defaultChargeCard: { select: { id: true, name: true } },
        },
      }),
    ]);
    return { data: rows, meta: buildPaginationMeta({ page, limit, total }) };
  }

  /**
   * RP-58: a private payer account is its person's data (404 outside their branches); an organisation
   * funder is readable by every branch and changed only organisation-wide. The route declares the same
   * rule (`FunderScope`); this is the service's own check, for every caller.
   */
  private async assertFunderAccess(actor: RequestUser, id: string, access: 'read' | 'write') {
    await this.orgScope.assertFunderInScope(this.orgScope.fromRequestUser(actor), id, access);
  }

  async getById(id: string, actor: RequestUser) {
    await this.assertFunderAccess(actor, id, 'read');
    const row = await this.prisma.funder.findFirst({
      where: { id, deletedAt: null },
      include: { fundingType: { select: { id: true, name: true, code: true } } },
    });
    if (!row) throw new NotFoundException('Funder not found');
    return { data: row };
  }

  private async assertFundingType(fundingTypeId: string | undefined) {
    if (!fundingTypeId) return;
    const ft = await this.prisma.fundingType.findFirst({ where: { id: fundingTypeId, deletedAt: null } });
    if (!ft) throw new NotFoundException('Funding type not found');
  }

  /** Creates an organisation funder (private payer accounts are made only by the quote carry-over). */
  async create(actor: RequestUser, dto: CreateFunderDto, meta?: RequestAuditMeta) {
    const userId = actor.id;
    this.orgScope.assertOrganisationAccess(this.orgScope.fromRequestUser(actor), [BILLING_ORGANISATION_SCOPE_PERMISSION]);
    await this.assertFundingType(dto.fundingTypeId);
    try {
      return await this.prisma.$transaction(async (tx) => {
        if (dto.defaultChargeCardId) await assertDefaultChargeCard(tx, dto.defaultChargeCardId);
        const created = await tx.funder.create({
          data: {
            name: dto.name.trim(),
            code: dto.code?.trim() || null,
            fundingTypeId: dto.fundingTypeId ?? null,
            contactName: dto.contactName?.trim() ?? null,
            email: dto.email?.trim() ?? null,
            phone: dto.phone?.trim() ?? null,
            addressLine1: dto.addressLine1?.trim() ?? null,
            addressLine2: dto.addressLine2?.trim() ?? null,
            town: dto.town?.trim() ?? null,
            county: dto.county?.trim() ?? null,
            country: dto.country?.trim() ?? null,
            postcode: dto.postcode?.trim() ?? null,
            notes: dto.notes?.trim() ?? null,
            paymentTerms: dto.paymentTerms?.trim() || null,
            defaultChargeCardId: dto.defaultChargeCardId ?? null,
            createdById: userId,
          },
          include: { fundingType: { select: { id: true, name: true, code: true } } },
        });
        await this.audit.logAudit({
          tx,
          userId,
          module: AuditModule.FUNDER,
          action: AuditAction.FUNDER_CREATED,
          recordType: 'Funder',
          recordId: created.id,
          newValues: auditSnapshot(created),
          ipAddress: meta?.ipAddress,
          userAgent: meta?.userAgent,
        });
        return { message: 'Funder created', data: created };
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException('A funder with this code already exists');
      }
      throw e;
    }
  }

  async update(actor: RequestUser, id: string, dto: UpdateFunderDto, meta?: RequestAuditMeta) {
    const userId = actor.id;
    await this.assertFunderAccess(actor, id, 'write');
    const existing = await this.prisma.funder.findFirst({
      where: { id, deletedAt: null },
      include: { fundingType: { select: { id: true, name: true, code: true } } },
    });
    if (!existing) throw new NotFoundException('Funder not found');
    if (dto.fundingTypeId !== undefined) await this.assertFundingType(dto.fundingTypeId ?? undefined);
    try {
      return await this.prisma.$transaction(async (tx) => {
        if (dto.defaultChargeCardId !== undefined) {
          await assertDefaultChargeCard(tx, dto.defaultChargeCardId);
        }
        const updated = await tx.funder.update({
          where: { id },
          data: {
            ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
            ...(dto.code !== undefined ? { code: dto.code?.trim() || null } : {}),
            ...(dto.fundingTypeId !== undefined ? { fundingTypeId: dto.fundingTypeId ?? null } : {}),
            ...(dto.contactName !== undefined ? { contactName: dto.contactName?.trim() ?? null } : {}),
            ...(dto.email !== undefined ? { email: dto.email?.trim() ?? null } : {}),
            ...(dto.phone !== undefined ? { phone: dto.phone?.trim() ?? null } : {}),
            ...(dto.addressLine1 !== undefined ? { addressLine1: dto.addressLine1?.trim() ?? null } : {}),
            ...(dto.addressLine2 !== undefined ? { addressLine2: dto.addressLine2?.trim() ?? null } : {}),
            ...(dto.town !== undefined ? { town: dto.town?.trim() ?? null } : {}),
            ...(dto.county !== undefined ? { county: dto.county?.trim() ?? null } : {}),
            ...(dto.country !== undefined ? { country: dto.country?.trim() ?? null } : {}),
            ...(dto.postcode !== undefined ? { postcode: dto.postcode?.trim() ?? null } : {}),
            ...(dto.notes !== undefined ? { notes: dto.notes?.trim() ?? null } : {}),
            ...(dto.paymentTerms !== undefined
              ? { paymentTerms: dto.paymentTerms?.trim() || null }
              : {}),
            ...(dto.defaultChargeCardId !== undefined ? { defaultChargeCardId: dto.defaultChargeCardId } : {}),
            updatedById: userId,
          },
          include: { fundingType: { select: { id: true, name: true, code: true } } },
        });
        await this.audit.logAudit({
          tx,
          userId,
          module: AuditModule.FUNDER,
          action: AuditAction.FUNDER_UPDATED,
          recordType: 'Funder',
          recordId: id,
          oldValues: auditSnapshot(existing),
          newValues: auditSnapshot(updated),
          metadata: { changedFields: this.audit.getChangedFields(auditSnapshot(existing), auditSnapshot(updated)) },
          ipAddress: meta?.ipAddress,
          userAgent: meta?.userAgent,
        });
        return { message: 'Funder updated', data: updated };
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException('A funder with this code already exists');
      }
      throw e;
    }
  }

  async remove(actor: RequestUser, id: string, meta?: RequestAuditMeta) {
    const userId = actor.id;
    await this.assertFunderAccess(actor, id, 'write');
    const existing = await this.prisma.funder.findFirst({ where: { id, deletedAt: null } });
    if (!existing) throw new NotFoundException('Funder not found');
    const inUse = await this.prisma.serviceUserFunding.count({ where: { funderId: id, deletedAt: null } });
    if (inUse > 0) {
      throw new ConflictException(
        `${existing.name} is on ${inUse} funding line${inUse === 1 ? '' : 's'}. Move those lines to another funder before deleting it.`,
      );
    }
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      await tx.funder.update({
        where: { id },
        data: { deletedAt: now, deletedById: userId, isActive: false, updatedById: userId },
      });
      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.FUNDER,
        action: AuditAction.FUNDER_DELETED,
        recordType: 'Funder',
        recordId: id,
        oldValues: auditSnapshot(existing),
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
      });
      return { message: 'Funder deleted', data: {} };
    });
  }
}
