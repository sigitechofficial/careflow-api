import { EmployeeBecameActive } from '../employees/employee-became-active';
import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import type { Express } from 'express';
import { DataAccessType, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { auditSnapshot } from '../common/utils/audit-snapshot.util';
import { UpdateEmployeePersonalDetailsDto } from './dto/update-employee-personal-details.dto';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import {
  assertNoOtherEmployeeWithEmail,
  normaliseEmployeeEmail,
} from '../common/email/account-email.util';
import { EmployeeMinimumAgeService } from './employee-minimum-age.service';

@Injectable()
export class EmployeePersonalDetailsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
    private readonly minimumAge: EmployeeMinimumAgeService,
    @Optional() private readonly becameActive?: EmployeeBecameActive,
  ) {}

  async get(employeeId: string, audit?: RequestAuditMeta & { actorUserId?: string }) {
    const pd = await this.prisma.employeePersonalDetail.findFirst({
      where: { employeeId, deletedAt: null },
      include: { title: true, gender: true, nationality: true, ethnicity: true, status: true },
    });
    if (!pd) throw new NotFoundException('Personal details not found');

    if (audit?.actorUserId) {
      await this.audit.logDataAccess({
        userId: audit.actorUserId,
        module: AuditModule.EMPLOYEE,
        recordType: 'EmployeePersonalDetail',
        recordId: pd.id,
        accessType: DataAccessType.VIEW,
        ipAddress: audit.ipAddress ?? undefined,
        userAgent: audit.userAgent ?? undefined,
        metadata: { employeeId },
      });
    }

    return { data: pd };
  }

  private buildPersonalDetailFields(
    dto: UpdateEmployeePersonalDetailsDto,
  ): Prisma.EmployeePersonalDetailUncheckedUpdateInput {
    const data: Prisma.EmployeePersonalDetailUncheckedUpdateInput = {};
    if (dto.firstName !== undefined) data.firstName = dto.firstName;
    if (dto.lastName !== undefined) data.lastName = dto.lastName;
    if (dto.titleId !== undefined) data.titleId = dto.titleId;
    if (dto.genderId !== undefined) data.genderId = dto.genderId;
    if (dto.email !== undefined) data.email = normaliseEmployeeEmail(dto.email);
    if (dto.username !== undefined) data.username = dto.username;
    if (dto.dateOfBirth !== undefined) data.dateOfBirth = dto.dateOfBirth;
    if (dto.nationalityId !== undefined) data.nationalityId = dto.nationalityId;
    if (dto.ethnicityId !== undefined) data.ethnicityId = dto.ethnicityId;
    if (dto.addressLine1 !== undefined) data.addressLine1 = dto.addressLine1;
    if (dto.addressLine2 !== undefined) data.addressLine2 = dto.addressLine2;
    if (dto.town !== undefined) data.town = dto.town;
    if (dto.county !== undefined) data.county = dto.county;
    if (dto.country !== undefined) data.country = dto.country;
    if (dto.postcode !== undefined) data.postcode = dto.postcode;
    if (dto.homeTelephone !== undefined) data.homeTelephone = dto.homeTelephone;
    if (dto.mobileTelephone !== undefined) data.mobileTelephone = dto.mobileTelephone;
    if (dto.photoUrl !== undefined) data.photoUrl = dto.photoUrl;
    if (dto.statusId !== undefined) data.statusId = dto.statusId;
    if (dto.latitude !== undefined && dto.latitude !== null) {
      data.latitude = new Prisma.Decimal(dto.latitude);
    }
    if (dto.longitude !== undefined && dto.longitude !== null) {
      data.longitude = new Prisma.Decimal(dto.longitude);
    }
    return data;
  }

  async update(userId: string, employeeId: string, dto: UpdateEmployeePersonalDetailsDto, meta?: RequestAuditMeta) {
    const exists = await this.prisma.employee.findFirst({ where: { id: employeeId, deletedAt: null } });
    if (!exists) throw new NotFoundException('Employee not found');

    let statusBefore: string | null = null;
    const result = await this.prisma.$transaction(async (tx) => {
      // U-1: an employee email is theirs alone, whatever the case it was typed in.
      await assertNoOtherEmployeeWithEmail(
        tx,
        normaliseEmployeeEmail(dto.email),
        employeeId,
      );
      const before = await tx.employeePersonalDetail.findUnique({ where: { employeeId } });
      await this.minimumAge.assertOldEnough(dto.dateOfBirth, before?.dateOfBirth ?? null);
      statusBefore = before?.statusId ?? null;
      const fields = this.buildPersonalDetailFields(dto);
      fields.updatedById = userId;
      const pd = await tx.employeePersonalDetail.upsert({
        where: { employeeId },
        update: fields,
        create: {
          employeeId,
          firstName: dto.firstName ?? 'Unknown',
          lastName: dto.lastName ?? 'Unknown',
          username: dto.username ?? `employee-${employeeId}`,
          email: normaliseEmployeeEmail(dto.email),
          titleId: dto.titleId,
          genderId: dto.genderId,
          nationalityId: dto.nationalityId,
          ethnicityId: dto.ethnicityId,
          statusId: dto.statusId,
          addressLine1: dto.addressLine1,
          addressLine2: dto.addressLine2,
          town: dto.town,
          county: dto.county,
          country: dto.country,
          postcode: dto.postcode,
          latitude:
            dto.latitude !== undefined && dto.latitude !== null ? new Prisma.Decimal(dto.latitude) : null,
          longitude:
            dto.longitude !== undefined && dto.longitude !== null ? new Prisma.Decimal(dto.longitude) : null,
          homeTelephone: dto.homeTelephone,
          mobileTelephone: dto.mobileTelephone,
          photoUrl: dto.photoUrl,
          dateOfBirth: dto.dateOfBirth,
          createdById: userId,
        },
      });
      const oldS = auditSnapshot(before);
      const newS = auditSnapshot(pd);
      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.EMPLOYEE,
        action: AuditAction.EMPLOYEE_UPDATED,
        recordType: 'EmployeePersonalDetail',
        recordId: pd.id,
        oldValues: before ? oldS : {},
        newValues: newS,
        metadata: {
          employeeId,
          changedFields: this.audit.getChangedFields(before ? oldS : {}, newS),
        },
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });
      return { message: 'Personal details updated', data: pd };
    });
    await this.becameActive?.afterStatusChange(employeeId, statusBefore, result.data.statusId);
    return result;
  }

  /** Persists `photoUrl` after multer has written the file under `/uploads/employees/photos/`. */
  async uploadPhoto(
    userId: string,
    employeeId: string,
    file: Express.Multer.File,
    meta?: RequestAuditMeta,
  ) {
    const photoUrl = `/uploads/employees/photos/${file.filename}`;
    return this.update(userId, employeeId, { photoUrl }, meta);
  }
}
