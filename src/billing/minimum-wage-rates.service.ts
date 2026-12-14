import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { CarePolicyService } from '../care-policies/care-policy.service';
import { dayKeyInTimeZone } from '../common/utils/operational-day.util';
import { nmwCategoryForPeriod } from './nmw-period.util';
import type { NmwWorkerCategory } from './pay-compliance.util';
import {
  MINIMUM_WAGE_CATEGORIES,
  MINIMUM_WAGE_CATEGORY_LABELS,
  loadMinimumWageRates,
  minimumWageFindingText,
  minimumWageRateOn,
  payRulesBelowMinimumWage,
  type MinimumWageFinding,
  type PayRuleForCheck,
} from './minimum-wage-rates.util';
import type { MinimumWageRateDto, UpdateMinimumWageRateDto } from './dto/minimum-wage-rates.dto';

export type MinimumWageCheckMode = 'WARN' | 'BLOCK' | 'OFF';

export type PayCardForCheck = {
  assignmentLevel?: string | null;
  assignmentTargetId?: string | null;
  status?: string | null;
  rules: PayRuleForCheck[];
  /** The day the rates are used from (card start, or the new version's start). */
  appliesFrom: Date;
};

const parseDay = (value: string) => {
  const d = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime())) throw new BadRequestException('Use a date like 2027-04-01.');
  return d;
};

@Injectable()
export class MinimumWageRatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
    @Optional() private readonly carePolicies?: CarePolicyService,
  ) {}

  async list() {
    const rows = await this.prisma.minimumWageRate.findMany({
      where: { deletedAt: null },
      orderBy: [{ effectiveFrom: 'desc' }, { category: 'asc' }],
    });
    const today = new Date(`${dayKeyInTimeZone(new Date())}T00:00:00.000Z`);
    const rates = rows.map((r) => ({ category: r.category, effectiveFrom: r.effectiveFrom, hourlyRate: Number(r.hourlyRate) }));
    return {
      message: 'Minimum wage rates',
      data: {
        categories: MINIMUM_WAGE_CATEGORIES.map((c) => ({
          value: c,
          label: MINIMUM_WAGE_CATEGORY_LABELS[c],
          currentRate: minimumWageRateOn(rates, c, today),
        })),
        rates: rows.map((r) => ({
          id: r.id,
          category: r.category,
          effectiveFrom: r.effectiveFrom.toISOString().slice(0, 10),
          hourlyRate: Number(r.hourlyRate),
          note: r.note,
          inForce: r.effectiveFrom.getTime() <= today.getTime(),
        })),
        checkMode: await this.checkMode(),
      },
    };
  }

  async create(userId: string, dto: MinimumWageRateDto, meta?: RequestAuditMeta) {
    const effectiveFrom = parseDay(dto.effectiveFrom);
    await this.assertFree(dto.category, effectiveFrom);
    const row = await this.prisma.minimumWageRate.create({
      data: {
        category: dto.category,
        effectiveFrom,
        hourlyRate: new Prisma.Decimal(dto.hourlyRate),
        note: dto.note?.trim() || null,
        createdById: userId,
        updatedById: userId,
      },
    });
    await this.log(userId, row.id, null, row, meta);
    return { message: 'Minimum wage rate added', data: row };
  }

  async update(userId: string, id: string, dto: UpdateMinimumWageRateDto, meta?: RequestAuditMeta) {
    const existing = await this.prisma.minimumWageRate.findFirst({ where: { id, deletedAt: null } });
    if (!existing) throw new NotFoundException('Minimum wage rate not found');
    const effectiveFrom = dto.effectiveFrom ? parseDay(dto.effectiveFrom) : existing.effectiveFrom;
    const category = dto.category ?? existing.category;
    if (category !== existing.category || effectiveFrom.getTime() !== existing.effectiveFrom.getTime()) {
      await this.assertFree(category, effectiveFrom, id);
    }
    const row = await this.prisma.minimumWageRate.update({
      where: { id },
      data: {
        category,
        effectiveFrom,
        ...(dto.hourlyRate != null ? { hourlyRate: new Prisma.Decimal(dto.hourlyRate) } : {}),
        ...(dto.note !== undefined ? { note: dto.note?.trim() || null } : {}),
        updatedById: userId,
      },
    });
    await this.log(userId, id, existing, row, meta);
    return { message: 'Minimum wage rate updated', data: row };
  }

  async remove(userId: string, id: string, meta?: RequestAuditMeta) {
    const existing = await this.prisma.minimumWageRate.findFirst({ where: { id, deletedAt: null } });
    if (!existing) throw new NotFoundException('Minimum wage rate not found');
    await this.prisma.minimumWageRate.update({ where: { id }, data: { deletedAt: new Date(), updatedById: userId } });
    await this.log(userId, id, existing, null, meta);
    return { message: 'Minimum wage rate removed' };
  }

  /** The setting PAY_RATE_MIN_WAGE_CHECK (Settings > Care policies > Pay and charges). */
  async checkMode(): Promise<MinimumWageCheckMode> {
    const value = this.carePolicies ? await this.carePolicies.value<string>('PAY_RATE_MIN_WAGE_CHECK', {}) : 'WARN';
    return value === 'BLOCK' || value === 'OFF' ? value : 'WARN';
  }

  /**
   * The band a pay card is checked against: the carer's own band (age on the day, apprenticeship)
   * for a card of one carer; the 21-and-over rate for any card shared by several carers, since it may
   * pay any of them.
   */
  async categoryForCard(card: Pick<PayCardForCheck, 'assignmentLevel' | 'assignmentTargetId'>, on: Date): Promise<NmwWorkerCategory> {
    if (card.assignmentLevel !== 'INDIVIDUAL' || !card.assignmentTargetId) return 'AGE_21_AND_OVER';
    const [employment, profile] = await Promise.all([
      this.prisma.employeeEmployment.findFirst({
        where: { employeeId: card.assignmentTargetId, deletedAt: null },
        select: {
          contractType: { select: { name: true } },
          employee: { select: { personalDetail: { select: { dateOfBirth: true } } } },
        },
      }),
      this.prisma.employeePayrollProfile.findFirst({
        where: { employeeId: card.assignmentTargetId, deletedAt: null },
        select: { apprenticeshipStartDate: true },
      }),
    ]);
    return nmwCategoryForPeriod({
      dateOfBirth: employment?.employee?.personalDetail?.dateOfBirth ?? null,
      periodStart: on,
      apprenticeContract: /apprentice/i.test(employment?.contractType?.name ?? ''),
      apprenticeshipStartDate: profile?.apprenticeshipStartDate ?? null,
    }).category;
  }

  async findingsForCard(card: PayCardForCheck): Promise<MinimumWageFinding[]> {
    const today = new Date(`${dayKeyInTimeZone(new Date())}T00:00:00.000Z`);
    const from = card.appliesFrom.getTime() > today.getTime() ? card.appliesFrom : today;
    const [rates, category] = await Promise.all([loadMinimumWageRates(this.prisma), this.categoryForCard(card, from)]);
    return payRulesBelowMinimumWage(card.rules, rates, category, from);
  }

  /**
   * Check run when a pay card is saved. Warn: the save goes ahead and the warnings are returned.
   * Block: an active card is not saved (a draft is not used for pay, so it only warns); on an edit
   * that leaves the rates, status and owner as they were (a rename), it only warns. Off: nothing.
   */
  async checkPayCardOnSave(card: PayCardForCheck, options: { mayBlock?: boolean } = {}): Promise<string[]> {
    const mode = await this.checkMode();
    if (mode === 'OFF') return [];
    const findings = await this.findingsForCard(card);
    const messages = findings.map(minimumWageFindingText);
    const mayBlock = options.mayBlock ?? true;
    if (messages.length && mode === 'BLOCK' && mayBlock && (card.status ?? 'DRAFT') !== 'DRAFT') {
      throw new BadRequestException(
        `${messages.join(' ')} Raise the rate, or change "Pay rate below the minimum wage" in Settings › Care policies.`,
      );
    }
    return messages;
  }

  /** Every active pay card with an hourly rate below the minimum wage, today or from a published later rate. */
  async payCardsBelowMinimumWage() {
    const cards = await this.prisma.payCard.findMany({
      where: { deletedAt: null, status: 'ACTIVE' },
      select: {
        id: true,
        code: true,
        name: true,
        status: true,
        assignmentLevel: true,
        assignmentTargetId: true,
        effectiveFrom: true,
        rules: {
          where: { supersededAt: null },
          select: {
            label: true,
            rateType: true,
            amount: true,
            appliesToVisit: true,
            appliesToTravel: true,
            appliesToWaiting: true,
            appliesToTraining: true,
          },
        },
      },
      orderBy: { code: 'asc' },
    });
    const out: Array<{ id: string; code: string; name: string; findings: Array<MinimumWageFinding & { message: string }> }> = [];
    for (const card of cards) {
      const findings = await this.findingsForCard({ ...card, appliesFrom: card.effectiveFrom });
      if (findings.length) {
        out.push({ id: card.id, code: card.code, name: card.name, findings: findings.map((f) => ({ ...f, message: minimumWageFindingText(f) })) });
      }
    }
    return { message: 'Pay cards below the minimum wage', data: out };
  }

  private async assertFree(category: string, effectiveFrom: Date, exceptId?: string) {
    const clash = await this.prisma.minimumWageRate.findFirst({
      where: { category, effectiveFrom, deletedAt: null, ...(exceptId ? { id: { not: exceptId } } : {}) },
      select: { id: true },
    });
    if (clash) throw new ConflictException('There is already a rate for this band starting on that date.');
  }

  private async log(
    userId: string,
    id: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null,
    meta?: RequestAuditMeta,
  ) {
    const view = (r: Record<string, unknown> | null) =>
      r
        ? {
            category: r.category,
            effectiveFrom: (r.effectiveFrom as Date).toISOString().slice(0, 10),
            hourlyRate: Number(r.hourlyRate).toFixed(2),
            note: r.note ?? null,
          }
        : undefined;
    await this.audit.logAudit({
      userId,
      module: AuditModule.BILLING,
      action: AuditAction.MINIMUM_WAGE_RATE_CHANGED,
      recordType: 'MinimumWageRate',
      recordId: id,
      oldValues: view(before),
      newValues: view(after),
      ipAddress: meta?.ipAddress ?? undefined,
      userAgent: meta?.userAgent ?? undefined,
    });
  }
}
