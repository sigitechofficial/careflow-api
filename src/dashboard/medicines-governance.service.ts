import { Injectable } from '@nestjs/common';
import { MedicationPackStatus, MedicationRecordStatus, Prisma, QualityAuditStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import { OrganisationGeneralSettingsService } from '../organisation-general-settings/organisation-general-settings.service';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { addDaysToOperationalIso, dayKeyInTimeZone, operationalDayBounds, operationalTodayIso } from '../common/utils/operational-day.util';
import { CarePolicyService } from '../care-policies/care-policy.service';
import { CONTROLLED_DRUG_COUNT_DAYS_KEY } from '../care-policies/care-policy.catalog';
import { ledgerBalance } from '../medications/medication-stock-ledger.util';
import { latestStockCount, stockCountDueOn } from '../medications/stock-count.util';
import type { LocationFilterDto } from './dto/home-signals-query.dto';
import { MarCompletionService } from './mar-completion.service';
import { MedicationOverviewService } from './medication-overview.service';

const PERIOD_DAYS = 30;
/** A refusal is the person's choice, not an error. */
const NOT_AN_ERROR = ['REFUSED'];
/** Library and custom audit templates about medicines give evidence for this CQC quality statement. */
const MEDICINES_STATEMENT = 'SAFE_MEDICINES';

const PERSON = { id: true, firstName: true, lastName: true, location: { select: { name: true } } } as const;
type PersonRow = { id: string; firstName: string | null; lastName: string | null; location: { name: string } | null };
const person = (p: PersonRow) => ({ serviceUserId: p.id, firstName: p.firstName, lastName: p.lastName, branch: p.location?.name ?? null });
const day = (d: Date) => d.toISOString().slice(0, 10);

/** Errors for every 1,000 doses due, to one decimal; null when no doses were due. */
export function errorsPerThousand(errors: number, dosesDue: number): number | null {
  return dosesDue ? Math.round((errors / dosesDue) * 10_000) / 10 : null;
}

/**
 * M-2: the medicines governance measures: covert agreements to review, pharmacy orders outstanding,
 * controlled-drug counts due, errors per 1,000 doses and the medicines audit score. Every figure comes
 * from a record someone made; where there is none the figure is empty, not zero.
 */
@Injectable()
export class MedicinesGovernanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orgScope: OrgScopeService,
    private readonly orgSettings: OrganisationGeneralSettingsService,
    private readonly policies: CarePolicyService,
    private readonly overview: MedicationOverviewService,
    private readonly marCompletion: MarCompletionService,
  ) {}

  private async clock() {
    const timeZone = await this.orgSettings.getOperationalTimezone();
    const { medicationReviewDueSoonDays } = await this.orgSettings.getReviewSettings();
    const today = operationalTodayIso(new Date(), timeZone);
    return { timeZone, today, dueSoonDays: medicationReviewDueSoonDays, dueSoonDay: addDaysToOperationalIso(today, medicationReviewDueSoonDays) };
  }

  /** Agreements in force by review date, then packs marked covert with no agreement for any of their medicines. */
  async covert(user: RequestUser, q: LocationFilterDto) {
    const { today, dueSoonDays, dueSoonDay } = await this.clock();
    const su = this.overview.serviceUserWhere(user, q.locationId);
    const counts = { inForce: 0, overdue: 0, dueSoon: 0, noAgreement: 0 };
    if (!su) return { data: { counts, dueSoonDays, items: [] } };
    const activeMedicine = { deletedAt: null, isActive: true, status: MedicationRecordStatus.ACTIVE } as const;
    const [agreements, covertPacks] = await Promise.all([
      this.prisma.medicationCovertAgreement.findMany({
        where: { endedAt: null, serviceUser: su, medication: activeMedicine },
        select: {
          id: true,
          decisionDate: true,
          reviewDate: true,
          serviceUser: { select: PERSON },
          medication: { select: { medicationName: true } },
        },
        orderBy: { reviewDate: 'asc' },
      }),
      this.prisma.medicationPack.findMany({
        where: {
          deletedAt: null,
          isActive: true,
          status: MedicationPackStatus.ACTIVE,
          adminRules: { path: ['covert'], equals: 'yes' },
          serviceUser: su,
          medications: { some: activeMedicine, none: { ...activeMedicine, covertAgreements: { some: { endedAt: null } } } },
        },
        select: { id: true, name: true, serviceUser: { select: PERSON } },
      }),
    ]);
    const items = [
      ...covertPacks.map((p) => ({
        id: p.id,
        ...person(p.serviceUser),
        medicine: p.name,
        decisionDate: null as string | null,
        reviewDate: null as string | null,
        state: 'NO_AGREEMENT' as 'NO_AGREEMENT' | 'OVERDUE' | 'DUE_SOON' | 'OK',
      })),
      ...agreements.map((a) => {
        const reviewDate = day(a.reviewDate);
        return {
          id: a.id,
          ...person(a.serviceUser),
          medicine: a.medication.medicationName,
          decisionDate: day(a.decisionDate),
          reviewDate,
          state: reviewDate < today ? ('OVERDUE' as const) : reviewDate <= dueSoonDay ? ('DUE_SOON' as const) : ('OK' as const),
        };
      }),
    ];
    const n = (s: string) => items.filter((i) => i.state === s).length;
    return {
      data: {
        counts: { inForce: agreements.length, overdue: n('OVERDUE'), dueSoon: n('DUE_SOON'), noAgreement: n('NO_AGREEMENT') },
        dueSoonDays,
        items,
      },
    };
  }

  /** Orders not yet received or cancelled, the most overdue first. */
  async orders(user: RequestUser, q: LocationFilterDto) {
    const { today } = await this.clock();
    const su = this.overview.serviceUserWhere(user, q.locationId);
    if (!su) return { data: { counts: { outstanding: 0, overdue: 0 }, items: [] } };
    const rows = await this.prisma.medicationOrder.findMany({
      where: { receivedOn: null, cancelledAt: null, serviceUser: su },
      select: { id: true, medicationIds: true, pharmacyName: true, orderedOn: true, dueOn: true, serviceUser: { select: PERSON } },
      orderBy: { dueOn: 'asc' },
    });
    const medicines = await this.prisma.serviceUserMedication.findMany({
      where: { id: { in: [...new Set(rows.flatMap((r) => r.medicationIds))] } },
      select: { id: true, medicationName: true },
    });
    const name = new Map(medicines.map((m) => [m.id, m.medicationName]));
    const items = rows.map((r) => ({
      id: r.id,
      ...person(r.serviceUser),
      medicines: r.medicationIds.map((id) => name.get(id) ?? 'Medicine no longer listed'),
      pharmacyName: r.pharmacyName,
      orderedOn: day(r.orderedOn),
      dueOn: day(r.dueOn),
      overdue: day(r.dueOn) < today,
    }));
    return { data: { counts: { outstanding: items.length, overdue: items.filter((i) => i.overdue).length }, items } };
  }

  /** Every active controlled drug with its balance, last count and when the next is due. */
  async controlledDrugs(user: RequestUser, q: LocationFilterDto) {
    const { today, timeZone } = await this.clock();
    const su = this.overview.serviceUserWhere(user, q.locationId);
    if (!su) return { data: { counts: { total: 0, withInterval: 0, countDue: 0, neverCounted: 0, lastCountDiffered: 0 }, items: [] } };
    const rows = await this.prisma.serviceUserMedication.findMany({
      where: { deletedAt: null, isActive: true, status: MedicationRecordStatus.ACTIVE, isControlledMedication: true, serviceUser: su },
      select: {
        id: true,
        medicationName: true,
        strength: true,
        serviceUser: { select: PERSON },
        stockRecords: {
          where: { deletedAt: null, isActive: true },
          select: {
            movementType: true,
            quantity: true,
            administrationEventId: true,
            countedQuantity: true,
            reason: true,
            movementDate: true,
          },
        },
      },
      orderBy: [{ serviceUser: { lastName: 'asc' } }, { medicationName: 'asc' }],
    });
    const everyDays = new Map<string, number | null>();
    for (const id of new Set(rows.map((r) => r.serviceUser.id))) {
      everyDays.set(id, await this.policies.value<number | null>(CONTROLLED_DRUG_COUNT_DAYS_KEY, { serviceUserId: id }));
    }
    const items = rows.map((r) => {
      const last = latestStockCount(r.stockRecords);
      const lastDay = last ? dayKeyInTimeZone(last.at, timeZone) : null;
      const every = everyDays.get(r.serviceUser.id) ?? null;
      const dueOn = stockCountDueOn(lastDay, every, today);
      return {
        id: r.id,
        ...person(r.serviceUser),
        medicine: [r.medicationName, r.strength].filter(Boolean).join(' '),
        balance: ledgerBalance(r.stockRecords).balance,
        lastCountedAt: last?.at ?? null,
        lastDifference: last?.difference ?? null,
        everyDays: every,
        dueOn,
        countDue: dueOn !== null && dueOn <= today,
      };
    });
    const n = (f: (i: (typeof items)[number]) => boolean) => items.filter(f).length;
    return {
      data: {
        counts: {
          total: items.length,
          withInterval: n((i) => i.everyDays !== null),
          countDue: n((i) => i.countDue),
          neverCounted: n((i) => i.lastCountedAt === null),
          lastCountDiffered: n((i) => Boolean(i.lastDifference)),
        },
        items: items.sort((a, b) => Number(b.countDue) - Number(a.countDue)),
      },
    };
  }

  /** The figures for the dashboard tiles. Errors and audits need the permission to see those records. */
  async summary(user: RequestUser, q: LocationFilterDto) {
    const [covert, orders, controlled, errors, audits] = await Promise.all([
      this.covert(user, q),
      this.orders(user, q),
      this.controlledDrugs(user, q),
      user.permissions.includes('incidents.read') ? this.errors(user, q) : null,
      user.permissions.includes('quality_audits.read') ? this.audits(user, q) : null,
    ]);
    return {
      data: {
        days: PERIOD_DAYS,
        covert: { ...covert.data.counts, dueSoonDays: covert.data.dueSoonDays },
        orders: orders.data.counts,
        controlledDrugs: controlled.data.counts,
        errors,
        audits,
      },
    };
  }

  private async errors(user: RequestUser, q: LocationFilterDto) {
    const { range, result } = await this.marCompletion.count(user, { ...q, days: PERIOD_DAYS });
    if (!result) return { errors: 0, dosesDue: 0, perThousand: null };
    const timeZone = await this.orgSettings.getOperationalTimezone();
    const scope = this.orgScope.fromRequestUser(user);
    const ids = this.orgScope.resolveListLocationIds(scope, q.locationId);
    const inScope = await this.orgScope.incidentScopeWhere({ ...scope, locationIds: ids ?? null });
    const errors = await this.prisma.incident.count({
      where: {
        AND: [
          inScope ?? {},
          { OR: [{ subtypeId: null }, { subtype: { key: { notIn: NOT_AN_ERROR } } }] },
        ],
        deletedAt: null,
        category: { key: 'MEDICATION' },
        occurredAt: { gte: operationalDayBounds(range.fromDay, timeZone).start, lte: operationalDayBounds(range.toDay, timeZone).end },
      } as Prisma.IncidentWhereInput,
    });
    return { errors, dosesDue: result.due, perThousand: errorsPerThousand(errors, result.due) };
  }

  /** The average frozen score of medicines audits completed in the period. */
  private async audits(user: RequestUser, q: LocationFilterDto) {
    const { today, timeZone } = await this.clock();
    const ids = this.orgScope.resolveListLocationIds(this.orgScope.fromRequestUser(user), q.locationId);
    const base: Prisma.QualityAuditWhereInput = {
      template: { cqcStatementCodes: { has: MEDICINES_STATEMENT } },
      ...(ids ? { locationId: { in: ids } } : {}),
    };
    const since = operationalDayBounds(addDaysToOperationalIso(today, -(PERIOD_DAYS - 1)), timeZone).start;
    const [completed, open] = await Promise.all([
      this.prisma.qualityAudit.findMany({
        where: { ...base, status: QualityAuditStatus.COMPLETED, completedAt: { gte: since } },
        select: { result: true },
      }),
      this.prisma.qualityAudit.count({ where: { ...base, status: { in: [QualityAuditStatus.DUE, QualityAuditStatus.IN_PROGRESS] } } }),
    ]);
    const scores = completed.flatMap((a) => {
      const percent = (a.result as { percent?: number | null } | null)?.percent;
      return typeof percent === 'number' ? [percent] : [];
    });
    return {
      completed: scores.length,
      open,
      percent: scores.length ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10 : null,
    };
  }
}
