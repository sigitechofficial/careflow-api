import { Injectable } from '@nestjs/common';
import type { LearningFailedAttemptFeedback } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { UpsertLearningSettingsDto } from './dto/learning.dto';

/**
 * LS-A: the fields a Learning settings save changed, as { field: value } before and after.
 * Only fields in the request whose value actually changes; nothing when nothing changes.
 */
export function learningSettingsChanges(
  before: Record<string, unknown>,
  dto: Record<string, unknown>,
): { oldValues: Record<string, unknown>; newValues: Record<string, unknown> } | null {
  const oldValues: Record<string, unknown> = {};
  const newValues: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(dto)) {
    if (value === undefined) continue;
    const was = before[field] ?? null;
    if (was === (value ?? null)) continue;
    oldValues[field] = was;
    newValues[field] = value ?? null;
  }
  return Object.keys(newValues).length ? { oldValues, newValues } : null;
}

@Injectable()
export class LearningSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
  ) {}

  private map(row: {
    id: string;
    defaultExpiryWarningDays: number;
    defaultAssignmentDueDays: number;
    assignmentDueSoonDays: number;
    allowEmployeeExternalTrainingSubmission: boolean;
    requireManagerApprovalForExternalTraining: boolean;
    automaticRefresherAssignment: boolean;
    automaticOverdueEscalation: boolean;
    defaultCertificateValidityDays: number;
    allowCourseAccessAfterExpiry: boolean;
    allowCourseRetakeAfterPass: boolean;
    defaultFailedAttemptFeedback: LearningFailedAttemptFeedback;
    complianceCalculationMode: string;
    taskRoleId: string | null;
    updatedAt: Date;
  }) {
    return {
      id: row.id,
      defaultExpiryWarningDays: row.defaultExpiryWarningDays,
      defaultAssignmentDueDays: row.defaultAssignmentDueDays,
      assignmentDueSoonDays: row.assignmentDueSoonDays,
      allowEmployeeExternalTrainingSubmission: row.allowEmployeeExternalTrainingSubmission,
      requireManagerApprovalForExternalTraining: row.requireManagerApprovalForExternalTraining,
      automaticRefresherAssignment: row.automaticRefresherAssignment,
      automaticOverdueEscalation: row.automaticOverdueEscalation,
      defaultCertificateValidityDays: row.defaultCertificateValidityDays,
      allowCourseAccessAfterExpiry: row.allowCourseAccessAfterExpiry,
      allowCourseRetakeAfterPass: row.allowCourseRetakeAfterPass,
      defaultFailedAttemptFeedback: row.defaultFailedAttemptFeedback,
      complianceCalculationMode: row.complianceCalculationMode,
      taskRoleId: row.taskRoleId,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async getOrCreate() {
    const existing = await this.prisma.learningSettings.findFirst();
    if (existing) return existing;

    return this.prisma.learningSettings.create({ data: {} });
  }

  async get() {
    const row = await this.getOrCreate();
    // Roles for "Learning tasks go to" (18 Nov 2026).
    const roles = await this.prisma.role.findMany({
      where: { deletedAt: null, isActive: true },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
    return { ...this.map(row), taskRoleOptions: roles };
  }

  /** Every change is audited (who, when, each field old → new) in the same transaction (LS-A). */
  async upsert(userId: string, dto: UpsertLearningSettingsDto, meta?: RequestAuditMeta) {
    const existing = await this.getOrCreate();
    const changes = learningSettingsChanges(
      existing,
      dto as unknown as Record<string, unknown>,
    );
    const row = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.learningSettings.update({
        where: { id: existing.id },
        data: { ...dto, updatedById: userId },
      });
      if (changes) {
        await this.audit.logAudit({
          tx,
          userId,
          module: AuditModule.LEARNING,
          action: 'learning_settings_updated',
          recordType: 'LearningSettings',
          recordId: saved.id,
          oldValues: changes.oldValues,
          newValues: changes.newValues,
          ...meta,
        });
      }
      return saved;
    });
    return this.map(row);
  }
}
