import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { auditSnapshot } from '../common/utils/audit-snapshot.util';
import { operationalTodayIso } from '../common/utils/operational-day.util';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { loadMarTimeZone } from '../medications/mar-due-time.util';
import type { CreateCovertAgreementDto, EndCovertAgreementDto } from './dto/covert-agreement.dto';
import { requiredDateOnly } from '../common/utils/date-only.util';

/** The decision is not in the future; the review is after it and not already past. */
export function resolveCovertDates(decisionDay: string, reviewDay: string, today: string): { decisionDate: Date; reviewDate: Date } {
  const decisionDate = requiredDateOnly(decisionDay, 'The decision date');
  const reviewDate = requiredDateOnly(reviewDay, 'The review date');
  if (decisionDay > today) throw new BadRequestException('The decision date cannot be in the future');
  if (reviewDay <= decisionDay) throw new BadRequestException('The review date must be after the decision date');
  if (reviewDay < today) throw new BadRequestException('The review date cannot be in the past');
  return { decisionDate, reviewDate };
}

/**
 * M-2: agreements to give a medicine covertly. Each is kept as it was made: a review is a new agreement,
 * which ends the one in force for that medicine, so the history shows every decision.
 */
@Injectable()
export class MedicationCovertAgreementsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
  ) {}

  async list(serviceUserId: string) {
    const rows = await this.prisma.medicationCovertAgreement.findMany({
      where: { serviceUserId },
      include: { medication: { select: { medicationName: true, strength: true } } },
      orderBy: [{ decisionDate: 'desc' }, { createdAt: 'desc' }],
    });
    return { data: rows };
  }

  async create(userId: string, serviceUserId: string, dto: CreateCovertAgreementDto, meta: RequestAuditMeta) {
    const today = operationalTodayIso(new Date(), await loadMarTimeZone(this.prisma));
    const dates = resolveCovertDates(dto.decisionDate, dto.reviewDate, today);
    const med = await this.prisma.serviceUserMedication.findFirst({
      where: { id: dto.medicationId, serviceUserId, deletedAt: null },
      select: { id: true },
    });
    if (!med) throw new NotFoundException('Medicine not found on this person’s record');
    const row = await this.prisma.$transaction(async (tx) => {
      const ended = await tx.medicationCovertAgreement.findFirst({ where: { serviceUserMedicationId: med.id, endedAt: null } });
      if (ended) {
        await tx.medicationCovertAgreement.update({
          where: { id: ended.id },
          data: { endedAt: new Date(), endedReason: 'Replaced by a new decision', endedById: userId },
        });
      }
      const created = await tx.medicationCovertAgreement.create({
        data: {
          serviceUserId,
          serviceUserMedicationId: med.id,
          ...dates,
          bestInterestsReason: dto.bestInterestsReason,
          peopleInvolved: dto.peopleInvolved,
          prescriberName: dto.prescriberName,
          pharmacistName: dto.pharmacistName || null,
          howGiven: dto.howGiven,
          createdById: userId,
        },
      });
      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.MEDICATION,
        action: AuditAction.MEDICATION_COVERT_AGREEMENT_RECORDED,
        recordType: 'MedicationCovertAgreement',
        recordId: created.id,
        newValues: auditSnapshot(created),
        metadata: { serviceUserId, medicationId: med.id, replacedAgreementId: ended?.id ?? null },
        ...meta,
      });
      return created;
    });
    return { message: 'Covert agreement recorded', data: row };
  }

  async end(userId: string, serviceUserId: string, id: string, dto: EndCovertAgreementDto, meta: RequestAuditMeta) {
    const row = await this.prisma.medicationCovertAgreement.findFirst({ where: { id, serviceUserId } });
    if (!row) throw new NotFoundException('Agreement not found');
    if (row.endedAt) throw new BadRequestException('This agreement has already ended');
    const updated = await this.prisma.$transaction(async (tx) => {
      const next = await tx.medicationCovertAgreement.update({
        where: { id },
        data: { endedAt: new Date(), endedReason: dto.reason, endedById: userId },
      });
      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.MEDICATION,
        action: AuditAction.MEDICATION_COVERT_AGREEMENT_ENDED,
        recordType: 'MedicationCovertAgreement',
        recordId: id,
        oldValues: auditSnapshot(row),
        newValues: auditSnapshot(next),
        metadata: { serviceUserId, medicationId: row.serviceUserMedicationId },
        ...meta,
      });
      return next;
    });
    return { message: 'Covert agreement ended', data: updated };
  }
}
