import { Injectable, Logger, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { DataAccessType } from '@prisma/client';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { auditSnapshot } from '../common/utils/audit-snapshot.util';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { UpdateServiceUserAddressDto } from './dto/update-service-user-address.dto';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import {
  encryptKeySafeCode,
  keySafePresentation,
  redactKeySafeForAudit,
  revealKeySafeCode,
} from './key-safe.util';
import { encryptPlainAccessCodes } from './key-safe-encryption.backfill';

@Injectable()
export class ServiceUserAddressesService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ServiceUserAddressesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
    private readonly orgScope: OrgScopeService,
  ) {}

  /** RP-41: any key-safe code still held in plain text (older rows, imports) is encrypted at start-up. */
  async onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    try {
      const n = await encryptPlainAccessCodes(this.prisma);
      if (n) this.logger.log(`Encrypted ${n} key-safe / door code(s) held in plain text`);
    } catch (e) {
      this.logger.error(`Encrypting plain-text key-safe codes failed: ${(e as Error).message}`);
    }
  }

  /** Exists and, for a branch-limited actor, is in one of their branches (404 otherwise). */
  private async ensureServiceUser(actor: RequestUser, serviceUserId: string) {
    await this.orgScope.assertServiceUserInScope(this.orgScope.fromRequestUser(actor), serviceUserId);
    const u = await this.prisma.serviceUser.findFirst({ where: { id: serviceUserId, deletedAt: null } });
    if (!u) throw new NotFoundException('Service user not found');
  }

  /** The address for office staff: the key-safe code masked (the stored value never leaves the API). */
  private present<T extends { keySafeNumber: string | null }>(address: T | null) {
    if (!address) return null;
    const { keySafeNumber, ...rest } = address;
    return { ...rest, ...keySafePresentation(keySafeNumber) };
  }

  async get(actor: RequestUser, serviceUserId: string) {
    await this.ensureServiceUser(actor, serviceUserId);
    const address = await this.prisma.serviceUserAddress.findFirst({
      where: { serviceUserId, deletedAt: null },
    });
    return { data: this.present(address) };
  }

  /**
   * The key-safe code in plain text, for staff holding service_users.key_safe.reveal (RP-41).
   * Every reveal is written to the data access log and the audit log.
   */
  async revealKeySafe(actor: RequestUser, serviceUserId: string, meta?: RequestAuditMeta) {
    await this.ensureServiceUser(actor, serviceUserId);
    const address = await this.prisma.serviceUserAddress.findFirst({
      where: { serviceUserId, deletedAt: null },
      select: { id: true, keySafeNumber: true },
    });
    const keySafeNumber = revealKeySafeCode(address?.keySafeNumber);
    if (!address || !keySafeNumber) return { data: { keySafeNumber: null } };
    const metadata = { serviceUserId, field: 'keySafeNumber', route: 'service_users.address.key_safe.reveal' };
    await this.audit.logDataAccess({
      userId: actor.id,
      module: AuditModule.SERVICE_USER,
      recordType: 'ServiceUserAddress',
      recordId: address.id,
      accessType: DataAccessType.VIEW,
      reason: 'Key-safe code revealed',
      ipAddress: meta?.ipAddress ?? undefined,
      userAgent: meta?.userAgent ?? undefined,
      metadata,
    });
    await this.audit.logAudit({
      userId: actor.id,
      module: AuditModule.SERVICE_USER,
      action: AuditAction.SERVICE_USER_KEY_SAFE_REVEALED,
      recordType: 'ServiceUserAddress',
      recordId: address.id,
      metadata,
      ipAddress: meta?.ipAddress ?? undefined,
      userAgent: meta?.userAgent ?? undefined,
    });
    // Named so the response safety net (which strips keySafeNumber everywhere) leaves this one answer.
    return { data: { keySafeCode: keySafeNumber } };
  }

  private buildAddressFields(dto: UpdateServiceUserAddressDto): Prisma.ServiceUserAddressUpdateInput {
    const data: Prisma.ServiceUserAddressUpdateInput = {};
    if (dto.addressLine1 !== undefined) data.addressLine1 = dto.addressLine1;
    if (dto.addressLine2 !== undefined) data.addressLine2 = dto.addressLine2;
    if (dto.town !== undefined) data.town = dto.town;
    if (dto.county !== undefined) data.county = dto.county;
    if (dto.country !== undefined) data.country = dto.country;
    if (dto.postcode !== undefined) data.postcode = dto.postcode;
    if (dto.secondaryPostcode !== undefined) data.secondaryPostcode = dto.secondaryPostcode;
    if (dto.accessInstructions !== undefined) data.accessInstructions = dto.accessInstructions;
    if (dto.keySafeNumber !== undefined) data.keySafeNumber = encryptKeySafeCode(dto.keySafeNumber);
    if (dto.accessMethod !== undefined) {
      data.accessMethod = dto.accessMethod?.trim() ? dto.accessMethod.trim() : null;
    }
    if (dto.keySafeLocation !== undefined) {
      data.keySafeLocation = dto.keySafeLocation?.trim() ? dto.keySafeLocation.trim() : null;
    }
    if (dto.latitude !== undefined && dto.latitude !== null) {
      data.latitude = new Prisma.Decimal(dto.latitude);
    }
    if (dto.longitude !== undefined && dto.longitude !== null) {
      data.longitude = new Prisma.Decimal(dto.longitude);
    }
    return data;
  }

  async upsert(actor: RequestUser, serviceUserId: string, dto: UpdateServiceUserAddressDto, meta?: RequestAuditMeta) {
    const userId = actor.id;
    await this.ensureServiceUser(actor, serviceUserId);
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.serviceUserAddress.findFirst({
        where: { serviceUserId, deletedAt: null },
      });
      const fields = this.buildAddressFields(dto);
      fields.updatedById = userId;

      const updated = await tx.serviceUserAddress.upsert({
        where: { serviceUserId },
        create: {
          serviceUserId,
          addressLine1: dto.addressLine1 ?? null,
          addressLine2: dto.addressLine2 ?? null,
          town: dto.town ?? null,
          county: dto.county ?? null,
          country: dto.country ?? null,
          postcode: dto.postcode ?? null,
          secondaryPostcode: dto.secondaryPostcode ?? null,
          accessInstructions: dto.accessInstructions ?? null,
          keySafeNumber: encryptKeySafeCode(dto.keySafeNumber),
          accessMethod: dto.accessMethod?.trim() ? dto.accessMethod.trim() : null,
          keySafeLocation: dto.keySafeLocation?.trim() ? dto.keySafeLocation.trim() : null,
          latitude:
            dto.latitude !== undefined && dto.latitude !== null ? new Prisma.Decimal(dto.latitude) : null,
          longitude:
            dto.longitude !== undefined && dto.longitude !== null ? new Prisma.Decimal(dto.longitude) : null,
          createdById: userId,
          updatedById: userId,
        },
        update: fields,
      });

      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.SERVICE_USER,
        action: AuditAction.SERVICE_USER_ADDRESS_UPDATED,
        recordType: 'ServiceUserAddress',
        recordId: updated.id,
        oldValues: auditSnapshot(redactKeySafeForAudit(before)),
        newValues: auditSnapshot(redactKeySafeForAudit(updated)),
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });

      return { message: 'Address saved', data: this.present(updated) };
    });
  }
}
