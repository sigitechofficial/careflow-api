import { ORGANISATION_GENERAL_SETTINGS_ID } from '../organisation-general-settings/organisation-general-settings.constants';
import type { HasRoleKeys } from '../common/auth/system-roles';
import {
  approverRefusal,
  isUnderNewEmployeeRule,
  mayApproveNewEmployeeItem,
  NEW_EMPLOYEE_COMPLIANCE_SELECT,
  parseNewEmployeeComplianceRule,
} from './new-employee-compliance';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  ComplianceVerificationAction,
  DataAccessType,
  EmployeeComplianceStatus,
  Prisma,
} from '@prisma/client';
import { createReadStream, existsSync } from 'fs';
import { join } from 'path';
import type { Response } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { auditSnapshot } from '../common/utils/audit-snapshot.util';
import { CreateEmployeeComplianceDto } from './dto/create-employee-compliance.dto';
import { UpdateEmployeeComplianceDto } from './dto/update-employee-compliance.dto';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { StaffDocumentReviewService } from './staff-document-review.service';
import { awaitsApproval, complianceStatusOf, hasUncheckedCarerFile } from './staff-document-review.util';
import {
  employmentDimsFromEmployment,
  pickBestRequirementsPerType,
  requirementMatchesEmployment,
} from './compliance-requirement.matcher';
import { CARE_COMPLIANCE_CODE_ORDER } from './care-compliance-catalog-order';
import { applyImmigrationRtwRequirementFlags } from './immigration-rtw-requirement.util';
import { defaultExpiryFromValidity } from '../common/utils/validity-default.util';

const documentUploaderSelect = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
} as const;

const complianceInclude = {
  complianceType: true,
  requirement: true,
  documents: {
    where: { deletedAt: null },
    orderBy: { uploadedAt: 'desc' as const },
    include: { uploadedBy: { select: documentUploaderSelect } },
  },
} satisfies Prisma.EmployeeComplianceInclude;

type ComplianceRowFull = Prisma.EmployeeComplianceGetPayload<{ include: typeof complianceInclude }>;

@Injectable()
export class EmployeeComplianceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
    /** Tells the approvers and keeps their tasks; every change to an item goes through it once saved. */
    @Optional() private readonly review?: StaffDocumentReviewService,
  ) {}

  /**
   * TODO: Wire `@nestjs/schedule` daily cron to call this (see README).
   * Recomputes persisted `status` for all active compliance rows (UTC expiry rules).
   */
  async runDailyComplianceCheck(): Promise<{ updated: number }> {
    const rows = await this.prisma.employeeCompliance.findMany({
      where: { deletedAt: null },
      include: complianceInclude,
    });
    let updated = 0;
    for (const row of rows) {
      const next = this.computePersistedStatus(row);
      if (next !== row.status) {
        await this.prisma.employeeCompliance.update({
          where: { id: row.id },
          data: { status: next },
        });
        updated++;
      }
    }
    return { updated };
  }

  private assertIssueBeforeExpiry(issueDate?: Date | null, expiryDate?: Date | null) {
    if (issueDate && expiryDate && expiryDate < issueDate) {
      throw new BadRequestException('expiryDate must be on or after issueDate');
    }
  }

  private computePersistedStatus(row: ComplianceRowFull): EmployeeComplianceStatus {
    return complianceStatusOf(row);
  }

  private decorateRow(row: ComplianceRowFull) {
    const effectiveStatus = this.computePersistedStatus(row);
    return {
      ...row,
      status: effectiveStatus,
      persistedStatus: row.status,
      /** Someone has to approve or reject it now (also a new file from the carer on an item decided before). */
      awaitingApproval: awaitsApproval(row),
    };
  }

  async getRequiredComplianceTypesForEmployee(employeeId: string) {
    const employee = await this.prisma.employee.findFirst({
      where: { id: employeeId, deletedAt: null },
      include: { employment: true },
    });
    if (!employee) throw new NotFoundException('Employee not found');
    if (!employee.employment) return { data: [] as { complianceTypeId: string; requirementId: string | null }[] };

    const reqs = await this.prisma.complianceRequirement.findMany({
      where: { deletedAt: null, isActive: true, complianceType: { deletedAt: null, isActive: true } },
    });
    const dims = employmentDimsFromEmployment(employee.employment);
    const best = pickBestRequirementsPerType(reqs, dims);
    return {
      data: [...best.entries()].map(([complianceTypeId, r]) => ({
        complianceTypeId,
        requirementId: r.id,
      })),
    };
  }

  private async resolveRequirementId(
    employeeId: string,
    complianceTypeId: string,
    explicitRequirementId?: string,
  ): Promise<string | null> {
    if (explicitRequirementId) {
      const r = await this.prisma.complianceRequirement.findFirst({
        where: { id: explicitRequirementId, complianceTypeId, deletedAt: null },
      });
      if (!r) throw new BadRequestException('Invalid requirementId for this compliance type');
      return r.id;
    }
    const { data } = await this.getRequiredComplianceTypesForEmployee(employeeId);
    const hit = data.find((d) => d.complianceTypeId === complianceTypeId);
    return hit?.requirementId ?? null;
  }

  async list(employeeId: string, audit?: RequestAuditMeta & { actorUserId?: string }) {
    await this.ensureEmployee(employeeId);
    const items = await this.prisma.employeeCompliance.findMany({
      where: { employeeId, deletedAt: null },
      include: complianceInclude,
      orderBy: { createdAt: 'desc' },
    });
    if (audit?.actorUserId) {
      await this.audit.logDataAccess({
        userId: audit.actorUserId,
        module: AuditModule.EMPLOYEE_COMPLIANCE,
        recordType: 'EmployeeComplianceList',
        recordId: employeeId,
        accessType: DataAccessType.VIEW,
        ipAddress: audit.ipAddress ?? undefined,
        userAgent: audit.userAgent ?? undefined,
        metadata: { count: items.length },
      });
    }
    return { data: await this.markCarerAppUploads(employeeId, items.map((r) => this.decorateRow(r))) };
  }

  async getOne(employeeId: string, complianceId: string, audit?: RequestAuditMeta & { actorUserId?: string }) {
    await this.ensureEmployee(employeeId);
    const row = await this.prisma.employeeCompliance.findFirst({
      where: { id: complianceId, employeeId, deletedAt: null },
      include: complianceInclude,
    });
    if (!row) throw new NotFoundException('Compliance record not found');
    if (audit?.actorUserId) {
      await this.audit.logDataAccess({
        userId: audit.actorUserId,
        module: AuditModule.EMPLOYEE_COMPLIANCE,
        recordType: 'EmployeeCompliance',
        recordId: complianceId,
        accessType: DataAccessType.VIEW,
        ipAddress: audit.ipAddress ?? undefined,
        userAgent: audit.userAgent ?? undefined,
      });
    }
    const [marked] = await this.markCarerAppUploads(employeeId, [this.decorateRow(row)]);
    return { data: marked };
  }

  /**
   * Files the carer uploaded from the app have no staff uploader (their login is not a staff user), which
   * the office saw as "Unknown uploader" (1 Dec 2026). The same file is the carer's Documents entry tagged
   * 'carer-app' with the same fileUrl, so mark those files `uploadedVia: 'CARER_APP'`. Read-only; no new column.
   */
  private async markCarerAppUploads<T extends { documents: Array<{ uploadedById: string | null; fileUrl: string }> }>(
    employeeId: string,
    rows: T[],
  ): Promise<Array<T & { documents: Array<T['documents'][number] & { uploadedVia: 'CARER_APP' | null }> }>> {
    const urls = rows.flatMap((r) => r.documents.filter((d) => !d.uploadedById).map((d) => d.fileUrl));
    const appUrls = new Set(
      urls.length
        ? (
            await this.prisma.employeeDocument.findMany({
              where: { employeeId, fileUrl: { in: urls }, tags: { has: 'carer-app' } },
              select: { fileUrl: true },
            })
          ).map((d) => d.fileUrl)
        : [],
    );
    return rows.map((r) => ({
      ...r,
      documents: r.documents.map((d) => ({
        ...d,
        uploadedVia: !d.uploadedById && appUrls.has(d.fileUrl) ? ('CARER_APP' as const) : null,
      })),
    }));
  }

  async create(userId: string, employeeId: string, dto: CreateEmployeeComplianceDto, meta?: RequestAuditMeta) {
    await this.ensureEmployee(employeeId);
    const type = await this.prisma.complianceType.findFirst({
      where: { id: dto.complianceTypeId, deletedAt: null },
    });
    if (!type) throw new NotFoundException('Compliance type not found');
    // No expiry sent: the type's validity period from the start date (Settings → Compliance types).
    const expiryDate =
      dto.expiryDate !== undefined
        ? dto.expiryDate
        : type.hasExpiry
          ? defaultExpiryFromValidity(dto.issueDate, type.defaultValidityMonths)
          : null;
    this.assertIssueBeforeExpiry(dto.issueDate, expiryDate);

    const requirementId = await this.resolveRequirementId(
      employeeId,
      dto.complianceTypeId,
      dto.requirementId,
    );

    return this.prisma.$transaction(async (tx) => {
      const created = await tx.employeeCompliance.create({
        data: {
          employeeId,
          complianceTypeId: dto.complianceTypeId,
          requirementId,
          issueDate: dto.issueDate ?? null,
          expiryDate: expiryDate ?? null,
          notes: dto.notes ?? null,
          createdById: userId,
          status: EmployeeComplianceStatus.REQUIRED,
        },
        include: complianceInclude,
      });
      const status = this.computePersistedStatus(created);
      const updated = await tx.employeeCompliance.update({
        where: { id: created.id },
        data: { status },
        include: complianceInclude,
      });
      await tx.complianceVerification.create({
        data: {
          employeeComplianceId: updated.id,
          action: ComplianceVerificationAction.UPDATED,
          previousStatus: null,
          newStatus: status,
          performedById: userId,
          metadata: { source: 'create' },
        },
      });
      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.EMPLOYEE_COMPLIANCE,
        action: AuditAction.EMPLOYEE_COMPLIANCE_ADDED,
        recordType: 'EmployeeCompliance',
        recordId: updated.id,
        newValues: auditSnapshot(updated),
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });
      return { message: 'Compliance record created', data: this.decorateRow(updated) };
    });
  }

  async update(
    userId: string,
    employeeId: string,
    complianceId: string,
    dto: UpdateEmployeeComplianceDto,
    meta?: RequestAuditMeta,
  ) {
    await this.ensureEmployee(employeeId);
    let startedWaiting = false;
    const result = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.employeeCompliance.findFirst({
        where: { id: complianceId, employeeId, deletedAt: null },
        include: complianceInclude,
      });
      if (!existing) throw new NotFoundException('Compliance record not found');

      const issueDate = dto.issueDate === undefined ? existing.issueDate : dto.issueDate;
      let expiryDate = dto.expiryDate === undefined ? existing.expiryDate : dto.expiryDate;
      // A start date added to a record with no expiry (and none sent): default it from the type.
      let defaultedExpiry: Date | null = null;
      if (dto.expiryDate === undefined && !existing.expiryDate && dto.issueDate) {
        const type =
          dto.complianceTypeId && dto.complianceTypeId !== existing.complianceTypeId
            ? await tx.complianceType.findFirst({ where: { id: dto.complianceTypeId, deletedAt: null } })
            : existing.complianceType;
        if (type?.hasExpiry) defaultedExpiry = defaultExpiryFromValidity(dto.issueDate, type.defaultValidityMonths);
        if (defaultedExpiry) expiryDate = defaultedExpiry;
      }
      this.assertIssueBeforeExpiry(issueDate, expiryDate);

      let requirementId = existing.requirementId;
      if (dto.complianceTypeId && dto.complianceTypeId !== existing.complianceTypeId) {
        requirementId = await this.resolveRequirementId(employeeId, dto.complianceTypeId, dto.requirementId ?? undefined);
      } else if (dto.requirementId !== undefined) {
        requirementId = dto.requirementId
          ? await this.resolveRequirementId(
              employeeId,
              dto.complianceTypeId ?? existing.complianceTypeId!,
              dto.requirementId,
            )
          : null;
      }

      const data: Prisma.EmployeeComplianceUncheckedUpdateInput = {
        updatedById: userId,
      };
      if (dto.complianceTypeId !== undefined) data.complianceTypeId = dto.complianceTypeId;
      if (dto.requirementId !== undefined || dto.complianceTypeId !== undefined) {
        data.requirementId = requirementId;
      }
      if (dto.issueDate !== undefined) data.issueDate = dto.issueDate;
      if (dto.expiryDate !== undefined) data.expiryDate = dto.expiryDate;
      else if (defaultedExpiry) data.expiryDate = defaultedExpiry;
      if (dto.notes !== undefined) data.notes = dto.notes;
      if (dto.submittedAt !== undefined) data.submittedAt = dto.submittedAt;
      if (dto.clearVerification) {
        data.verifiedAt = null;
        data.verifiedById = null;
        data.rejectedAt = null;
        data.rejectedById = null;
        data.rejectionReason = null;
      }

      let updated = await tx.employeeCompliance.update({
        where: { id: complianceId },
        data,
        include: complianceInclude,
      });
      const status = this.computePersistedStatus(updated);
      updated = await tx.employeeCompliance.update({
        where: { id: complianceId },
        data: { status },
        include: complianceInclude,
      });

      startedWaiting = !awaitsApproval(existing) && awaitsApproval(updated);
      const oldS = auditSnapshot(existing);
      const newS = auditSnapshot(updated);
      await tx.complianceVerification.create({
        data: {
          employeeComplianceId: complianceId,
          action: ComplianceVerificationAction.UPDATED,
          previousStatus: existing.status,
          newStatus: status,
          performedById: userId,
          metadata: { changedFields: this.audit.getChangedFields(oldS, newS) },
        },
      });
      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.EMPLOYEE_COMPLIANCE,
        action: AuditAction.EMPLOYEE_COMPLIANCE_UPDATED,
        recordType: 'EmployeeCompliance',
        recordId: complianceId,
        oldValues: oldS,
        newValues: newS,
        metadata: { changedFields: this.audit.getChangedFields(oldS, newS), employeeId },
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });
      return { message: 'Compliance record updated', data: this.decorateRow(updated) };
    });
    await this.review?.sync(complianceId, { actorId: userId, notify: startedWaiting });
    return result;
  }

  async remove(userId: string, employeeId: string, complianceId: string, meta?: RequestAuditMeta) {
    await this.ensureEmployee(employeeId);
    const result = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.employeeCompliance.findFirst({
        where: { id: complianceId, employeeId, deletedAt: null },
      });
      if (!existing) throw new NotFoundException('Compliance record not found');
      await tx.employeeCompliance.update({
        where: { id: complianceId },
        data: { deletedAt: new Date(), deletedById: userId, isActive: false },
      });
      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.EMPLOYEE_COMPLIANCE,
        action: AuditAction.EMPLOYEE_COMPLIANCE_DELETED,
        recordType: 'EmployeeCompliance',
        recordId: complianceId,
        oldValues: auditSnapshot(existing),
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });
      return { message: 'Compliance record deleted', data: {} };
    });
    await this.review?.sync(complianceId);
    return result;
  }

  /**
   * SET-2: who may approve (or waive) the items of a new employee held back by "New employees must complete their
   * compliance first". Everyone else follows the usual permissions alone.
   */
  private async assertMayApprove(actor: HasRoleKeys, employeeId: string): Promise<void> {
    const [settings, employee] = await Promise.all([
      this.prisma.organisationGeneralSettings.findUnique({
        where: { id: ORGANISATION_GENERAL_SETTINGS_ID },
        select: NEW_EMPLOYEE_COMPLIANCE_SELECT,
      }),
      this.prisma.employee.findFirst({ where: { id: employeeId }, select: { createdAt: true } }),
    ]);
    const rule = parseNewEmployeeComplianceRule(settings);
    if (isUnderNewEmployeeRule(rule, employee?.createdAt) && !mayApproveNewEmployeeItem(rule, actor)) {
      throw new ForbiddenException(approverRefusal(rule));
    }
  }

  async verify(
    actor: { id: string } & HasRoleKeys,
    employeeId: string,
    complianceId: string,
    notes: string | undefined,
    meta?: RequestAuditMeta,
  ) {
    const userId = actor.id;
    await this.ensureEmployee(employeeId);
    await this.assertMayApprove(actor, employeeId);
    let carerSentIt = false;
    const result = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.employeeCompliance.findFirst({
        where: { id: complianceId, employeeId, deletedAt: null },
        include: complianceInclude,
      });
      if (!existing) throw new NotFoundException('Compliance record not found');
      const prev = existing.status;
      carerSentIt = awaitsApproval(existing) && hasUncheckedCarerFile(existing);
      const updated = await tx.employeeCompliance.update({
        where: { id: complianceId },
        data: {
          verifiedAt: new Date(),
          verifiedById: userId,
          rejectedAt: null,
          rejectedById: null,
          rejectionReason: null,
          updatedById: userId,
        },
        include: complianceInclude,
      });
      const status = this.computePersistedStatus(updated);
      const finalRow = await tx.employeeCompliance.update({
        where: { id: complianceId },
        data: { status },
        include: complianceInclude,
      });
      await tx.complianceVerification.create({
        data: {
          employeeComplianceId: complianceId,
          action: ComplianceVerificationAction.VERIFIED,
          previousStatus: prev,
          newStatus: status,
          notes: notes ?? null,
          performedById: userId,
        },
      });
      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.EMPLOYEE_COMPLIANCE,
        action: AuditAction.EMPLOYEE_COMPLIANCE_VERIFIED,
        recordType: 'EmployeeCompliance',
        recordId: complianceId,
        newValues: auditSnapshot(finalRow),
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });
      return { message: 'Compliance verified', data: this.decorateRow(finalRow) };
    });
    await this.review?.sync(complianceId);
    if (carerSentIt) await this.review?.tellCarer(result.data, { approved: true });
    return result;
  }

  async reject(
    userId: string,
    employeeId: string,
    complianceId: string,
    rejectionReason: string,
    meta?: RequestAuditMeta,
  ) {
    await this.ensureEmployee(employeeId);
    let carerSentIt = false;
    const result = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.employeeCompliance.findFirst({
        where: { id: complianceId, employeeId, deletedAt: null },
        include: complianceInclude,
      });
      if (!existing) throw new NotFoundException('Compliance record not found');
      const prev = existing.status;
      carerSentIt = awaitsApproval(existing) && hasUncheckedCarerFile(existing);
      const updated = await tx.employeeCompliance.update({
        where: { id: complianceId },
        data: {
          rejectedAt: new Date(),
          rejectedById: userId,
          rejectionReason,
          verifiedAt: null,
          verifiedById: null,
          updatedById: userId,
        },
        include: complianceInclude,
      });
      const status = this.computePersistedStatus(updated);
      const finalRow = await tx.employeeCompliance.update({
        where: { id: complianceId },
        data: { status },
        include: complianceInclude,
      });
      await tx.complianceVerification.create({
        data: {
          employeeComplianceId: complianceId,
          action: ComplianceVerificationAction.REJECTED,
          previousStatus: prev,
          newStatus: status,
          notes: rejectionReason,
          performedById: userId,
        },
      });
      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.EMPLOYEE_COMPLIANCE,
        action: AuditAction.EMPLOYEE_COMPLIANCE_REJECTED,
        recordType: 'EmployeeCompliance',
        recordId: complianceId,
        newValues: auditSnapshot(finalRow),
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });
      return { message: 'Compliance rejected', data: this.decorateRow(finalRow) };
    });
    await this.review?.sync(complianceId);
    if (carerSentIt) await this.review?.tellCarer(result.data, { approved: false, reason: rejectionReason });
    return result;
  }

  async markNoLongerRequired(
    actor: { id: string } & HasRoleKeys,
    employeeId: string,
    complianceId: string,
    reason: string,
    meta?: RequestAuditMeta,
  ) {
    const userId = actor.id;
    await this.ensureEmployee(employeeId);
    await this.assertMayApprove(actor, employeeId);
    const result = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.employeeCompliance.findFirst({
        where: { id: complianceId, employeeId, deletedAt: null },
        include: complianceInclude,
      });
      if (!existing) throw new NotFoundException('Compliance record not found');
      const prev = existing.status;
      const updated = await tx.employeeCompliance.update({
        where: { id: complianceId },
        data: {
          isNoLongerRequired: true,
          noLongerRequiredReason: reason,
          noLongerRequiredAt: new Date(),
          noLongerRequiredById: userId,
          updatedById: userId,
        },
        include: complianceInclude,
      });
      const status = this.computePersistedStatus(updated);
      const finalRow = await tx.employeeCompliance.update({
        where: { id: complianceId },
        data: { status },
        include: complianceInclude,
      });
      await tx.complianceVerification.create({
        data: {
          employeeComplianceId: complianceId,
          action: ComplianceVerificationAction.MARKED_NO_LONGER_REQUIRED,
          previousStatus: prev,
          newStatus: status,
          notes: reason,
          performedById: userId,
        },
      });
      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.EMPLOYEE_COMPLIANCE,
        action: AuditAction.EMPLOYEE_COMPLIANCE_MARKED_NO_LONGER_REQUIRED,
        recordType: 'EmployeeCompliance',
        recordId: complianceId,
        newValues: auditSnapshot(finalRow),
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });
      return { message: 'Marked as no longer required', data: this.decorateRow(finalRow) };
    });
    await this.review?.sync(complianceId);
    return result;
  }

  async addDocument(
    userId: string,
    employeeId: string,
    complianceId: string,
    file: Express.Multer.File,
    fileUrl: string,
    meta?: RequestAuditMeta,
  ) {
    await this.ensureEmployee(employeeId);
    const result = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.employeeCompliance.findFirst({
        where: { id: complianceId, employeeId, deletedAt: null },
        include: complianceInclude,
      });
      if (!existing) throw new NotFoundException('Compliance record not found');

      const createdDoc = await tx.employeeComplianceDocument.create({
        data: {
          employeeComplianceId: complianceId,
          fileName: file.filename,
          originalName: file.originalname,
          fileUrl,
          fileSize: file.size,
          mimeType: file.mimetype,
          uploadedById: userId,
        },
      });
      const doc = await tx.employeeComplianceDocument.findFirstOrThrow({
        where: { id: createdDoc.id },
        include: { uploadedBy: { select: documentUploaderSelect } },
      });

      let updated = await tx.employeeCompliance.findFirst({
        where: { id: complianceId },
        include: complianceInclude,
      });
      if (!updated) throw new NotFoundException('Compliance record not found');

      const needsSubmit = updated.complianceType?.requiresVerification !== false;
      await tx.employeeCompliance.update({
        where: { id: complianceId },
        data: {
          submittedAt: needsSubmit ? new Date() : updated.submittedAt ?? new Date(),
          updatedById: userId,
          // A new file answers the rejection, so the item is checked again (the reason stays in its history).
          ...(updated.rejectedAt ? { rejectedAt: null, rejectedById: null, rejectionReason: null } : {}),
          ...(needsSubmit
            ? {}
            : {
                verifiedAt: updated.verifiedAt ?? new Date(),
                verifiedById: updated.verifiedById ?? userId,
              }),
        },
      });
      updated = await tx.employeeCompliance.findFirst({
        where: { id: complianceId },
        include: complianceInclude,
      });
      if (!updated) throw new NotFoundException('Compliance record not found');
      const status = this.computePersistedStatus(updated);
      const finalRow = await tx.employeeCompliance.update({
        where: { id: complianceId },
        data: { status },
        include: complianceInclude,
      });

      await tx.complianceVerification.create({
        data: {
          employeeComplianceId: complianceId,
          action: ComplianceVerificationAction.DOCUMENT_UPLOADED,
          previousStatus: existing.status,
          newStatus: status,
          performedById: userId,
          metadata: { documentId: doc.id },
        },
      });
      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.EMPLOYEE_COMPLIANCE,
        action: AuditAction.EMPLOYEE_COMPLIANCE_DOCUMENT_UPLOADED,
        recordType: 'EmployeeComplianceDocument',
        recordId: doc.id,
        newValues: auditSnapshot(doc),
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });
      return { message: 'Document uploaded', data: { document: doc, compliance: this.decorateRow(finalRow) } };
    });
    await this.review?.sync(complianceId, { actorId: userId, notify: true });
    return result;
  }

  async removeDocument(
    userId: string,
    employeeId: string,
    complianceId: string,
    documentId: string,
    meta?: RequestAuditMeta,
  ) {
    await this.ensureEmployee(employeeId);
    const result = await this.prisma.$transaction(async (tx) => {
      const doc = await tx.employeeComplianceDocument.findFirst({
        where: {
          id: documentId,
          employeeComplianceId: complianceId,
          deletedAt: null,
          employeeCompliance: { employeeId, deletedAt: null },
        },
      });
      if (!doc) throw new NotFoundException('Document not found');

      await tx.employeeComplianceDocument.update({
        where: { id: documentId },
        data: { deletedAt: new Date() },
      });

      const existing = await tx.employeeCompliance.findFirst({
        where: { id: complianceId },
        include: complianceInclude,
      });
      if (!existing) throw new NotFoundException('Compliance record not found');
      const prev = existing.status;
      const status = this.computePersistedStatus(existing);
      const finalRow = await tx.employeeCompliance.update({
        where: { id: complianceId },
        data: { status, updatedById: userId },
        include: complianceInclude,
      });

      await tx.complianceVerification.create({
        data: {
          employeeComplianceId: complianceId,
          action: ComplianceVerificationAction.DOCUMENT_DELETED,
          previousStatus: prev,
          newStatus: status,
          performedById: userId,
          metadata: { documentId },
        },
      });
      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.EMPLOYEE_COMPLIANCE,
        action: AuditAction.EMPLOYEE_COMPLIANCE_DOCUMENT_DELETED,
        recordType: 'EmployeeComplianceDocument',
        recordId: documentId,
        oldValues: auditSnapshot(doc),
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });
      return { message: 'Document deleted', data: this.decorateRow(finalRow) };
    });
    await this.review?.sync(complianceId);
    return result;
  }

  async downloadDocument(
    userId: string,
    employeeId: string,
    complianceId: string,
    documentId: string,
    res: Response,
    meta?: RequestAuditMeta,
  ) {
    const doc = await this.prisma.employeeComplianceDocument.findFirst({
      where: {
        id: documentId,
        employeeComplianceId: complianceId,
        deletedAt: null,
        employeeCompliance: { employeeId, deletedAt: null },
      },
    });
    if (!doc) throw new NotFoundException('Document not found');

    const rel = doc.fileUrl.startsWith('/uploads/')
      ? doc.fileUrl.replace('/uploads/', '')
      : doc.fileUrl.replace(/^\//, '');
    const abs = join(process.cwd(), 'uploads', rel);
    if (!existsSync(abs)) throw new NotFoundException('File not found on disk');

    await this.audit.logDataAccess({
      userId,
      module: AuditModule.EMPLOYEE_COMPLIANCE,
      recordType: 'EmployeeComplianceDocument',
      recordId: documentId,
      accessType: DataAccessType.DOWNLOAD,
      ipAddress: meta?.ipAddress ?? undefined,
      userAgent: meta?.userAgent ?? undefined,
      metadata: { employeeId, complianceId },
    });
    await this.audit.logAudit({
      userId,
      module: AuditModule.EMPLOYEE_COMPLIANCE,
      action: AuditAction.EMPLOYEE_COMPLIANCE_DOCUMENT_DOWNLOADED,
      recordType: 'EmployeeComplianceDocument',
      recordId: documentId,
      metadata: { employeeId, complianceId },
      ipAddress: meta?.ipAddress ?? undefined,
      userAgent: meta?.userAgent ?? undefined,
    });

    res.setHeader('Content-Type', doc.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(doc.originalName)}"`);
    createReadStream(abs).pipe(res);
  }

  private async buildChecklistItems(employeeId: string) {
    const employee = await this.prisma.employee.findFirst({
      where: { id: employeeId, deletedAt: null },
      include: { employment: true },
    });
    if (!employee) throw new NotFoundException('Employee not found');

    const dims = employee.employment
      ? employmentDimsFromEmployment(employee.employment)
      : { roleId: null, workAreaId: null, jobTitleId: null, contractTypeId: null, locationId: null };

    const allReqs = await this.prisma.complianceRequirement.findMany({
      where: { deletedAt: null, isActive: true },
    });
    const matched = allReqs.filter((r) => requirementMatchesEmployment(r, dims));
    const best = pickBestRequirementsPerType(matched, dims);

    const records = await this.prisma.employeeCompliance.findMany({
      where: { employeeId, deletedAt: null },
      include: complianceInclude,
    });
    // Mark files the carer uploaded from the app (shown as "Carer (app)", 1 Dec 2026).
    const decorated = await this.markCarerAppUploads(employeeId, records.map((r) => this.decorateRow(r)));
    const recordByTypeId = new Map(decorated.map((r) => [r.complianceTypeId, r] as const));

    const types = await this.prisma.complianceType.findMany({
      where: { deletedAt: null, isActive: true },
    });
    const typeByCode = new Map(types.filter((t) => t.code).map((t) => [t.code!, t]));
    const typeById = new Map(types.map((t) => [t.id, t]));

    const orderedTypeIds: string[] = [];
    for (const code of CARE_COMPLIANCE_CODE_ORDER) {
      const t = typeByCode.get(code);
      if (t && best.has(t.id)) orderedTypeIds.push(t.id);
    }
    for (const typeId of best.keys()) {
      if (!orderedTypeIds.includes(typeId)) orderedTypeIds.push(typeId);
    }

    let workAreaName: string | null = null;
    if (dims.workAreaId) {
      const wa = await this.prisma.workArea.findFirst({ where: { id: dims.workAreaId } });
      workAreaName = wa?.name ?? null;
    }

    const items = orderedTypeIds.map((typeId) => {
      const type = typeById.get(typeId);
      const req = best.get(typeId);
      const record = recordByTypeId.get(typeId) ?? null;
      const baseMandatory = req?.isMandatory ?? type?.isMandatoryByDefault ?? false;
      const { isMandatory } = applyImmigrationRtwRequirementFlags(
        type?.code,
        employee.employment?.visaTypeId,
        { isMandatory: baseMandatory, blocksAllocation: baseMandatory },
      );
      return {
        complianceTypeId: typeId,
        code: type?.code ?? null,
        name: type?.name ?? '—',
        /** The form pre-fills expiry = start date + this many months (null = no default). */
        hasExpiry: type?.hasExpiry ?? true,
        defaultValidityMonths: type?.hasExpiry === false ? null : (type?.defaultValidityMonths ?? null),
        isMandatory,
        requirementId: req?.id ?? null,
        record,
      };
    });

    // A document on file that their role does not ask for (the carer may send any type) still has to be seen and decided.
    const extras = decorated
      .filter((r) => r.complianceTypeId && !best.has(r.complianceTypeId) && r.documents.length && !r.isNoLongerRequired)
      .map((record) => ({
        complianceTypeId: record.complianceTypeId!,
        code: record.complianceType?.code ?? null,
        name: record.complianceType?.name ?? '—',
        hasExpiry: record.complianceType?.hasExpiry ?? true,
        defaultValidityMonths:
          record.complianceType?.hasExpiry === false ? null : (record.complianceType?.defaultValidityMonths ?? null),
        isMandatory: false,
        requirementId: record.requirementId,
        record,
      }));

    return { workAreaId: dims.workAreaId, workAreaName, items: [...items, ...extras] };
  }

  /**
   * One record per piece of staff evidence: when a document tagged with a compliance type, or a certificate of a
   * matching type, is added elsewhere (Documents, Certifications), it is filed against that compliance item here
   * (created if missing) instead of sitting apart from it. It still needs checking like any upload.
   */
  async attachEvidence(input: {
    /** Null for evidence the carer uploaded from the app (1 Dec 2026). */
    userId: string | null;
    employeeId: string;
    complianceTypeId: string;
    issueDate?: Date | null;
    expiryDate?: Date | null;
    file?: { fileUrl: string; fileName: string; originalName: string; fileSize: number; mimeType: string } | null;
    source: 'employee_document' | 'certification';
    sourceId: string;
  }): Promise<{ complianceId: string } | null> {
    const type = await this.prisma.complianceType.findFirst({
      where: { id: input.complianceTypeId, deletedAt: null },
    });
    if (!type) return null;
    const result = await this.prisma.$transaction(async (tx) => {
      let row = await tx.employeeCompliance.findFirst({
        where: { employeeId: input.employeeId, complianceTypeId: type.id, deletedAt: null },
        orderBy: { updatedAt: 'desc' },
        include: complianceInclude,
      });
      const previousStatus = row?.status ?? null;
      if (!row) {
        const requirementId = await this.resolveRequirementId(input.employeeId, type.id, undefined);
        row = await tx.employeeCompliance.create({
          data: {
            employeeId: input.employeeId,
            complianceTypeId: type.id,
            requirementId,
            issueDate: input.issueDate ?? null,
            expiryDate: input.expiryDate ?? null,
            createdById: input.userId,
            status: EmployeeComplianceStatus.REQUIRED,
          },
          include: complianceInclude,
        });
      } else {
        // Newer evidence replaces the dates; older evidence is only filed.
        const newer =
          !row.expiryDate || (input.expiryDate && input.expiryDate.getTime() > row.expiryDate.getTime());
        if (newer && (input.issueDate || input.expiryDate)) {
          row = await tx.employeeCompliance.update({
            where: { id: row.id },
            data: {
              ...(input.issueDate ? { issueDate: input.issueDate } : {}),
              ...(input.expiryDate ? { expiryDate: input.expiryDate } : {}),
              // New evidence needs checking again.
              verifiedAt: null,
              verifiedById: null,
              rejectedAt: null,
              rejectedById: null,
              rejectionReason: null,
              updatedById: input.userId,
            },
            include: complianceInclude,
          });
        }
      }
      if (input.file) {
        await tx.employeeComplianceDocument.create({
          data: {
            employeeComplianceId: row.id,
            fileName: input.file.fileName,
            originalName: input.file.originalName,
            fileUrl: input.file.fileUrl,
            fileSize: input.file.fileSize,
            mimeType: input.file.mimeType,
            uploadedById: input.userId,
          },
        });
      }
      const withDocs = await tx.employeeCompliance.update({
        where: { id: row.id },
        data: {
          submittedAt: input.file || input.expiryDate || input.issueDate ? new Date() : row.submittedAt,
          // A new file answers the rejection, so the item is checked again (the reason stays in its history).
          ...(input.file && row.rejectedAt ? { rejectedAt: null, rejectedById: null, rejectionReason: null } : {}),
        },
        include: complianceInclude,
      });
      const status = this.computePersistedStatus(withDocs);
      await tx.employeeCompliance.update({ where: { id: row.id }, data: { status } });
      await tx.complianceVerification.create({
        data: {
          employeeComplianceId: row.id,
          action: ComplianceVerificationAction.UPDATED,
          previousStatus,
          newStatus: status,
          performedById: input.userId,
          metadata: { source: input.source, sourceId: input.sourceId },
        },
      });
      return { complianceId: row.id };
    });
    await this.review?.sync(result.complianceId, { actorId: input.userId, notify: Boolean(input.file || input.issueDate || input.expiryDate) });
    return result;
  }

  async getChecklist(employeeId: string) {
    await this.ensureEmployee(employeeId);
    const data = await this.buildChecklistItems(employeeId);
    return { data };
  }

  async ensureChecklist(userId: string, employeeId: string, meta?: RequestAuditMeta) {
    await this.ensureEmployee(employeeId);
    const built = await this.buildChecklistItems(employeeId);
    let createdCount = 0;
    for (const item of built.items) {
      if (item.record) continue;
      await this.create(
        userId,
        employeeId,
        {
          complianceTypeId: item.complianceTypeId,
          requirementId: item.requirementId ?? undefined,
        },
        meta,
      );
      createdCount++;
    }
    const refreshed = await this.buildChecklistItems(employeeId);
    return {
      message: createdCount > 0 ? `Created ${createdCount} compliance placeholder(s).` : 'Checklist already complete.',
      data: { createdCount, ...refreshed },
    };
  }

  async ensureEmployee(employeeId: string) {
    const exists = await this.prisma.employee.findFirst({ where: { id: employeeId, deletedAt: null } });
    if (!exists) throw new NotFoundException('Employee not found');
  }
}
