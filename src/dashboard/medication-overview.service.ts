import { Injectable } from '@nestjs/common';
import {
  LearningCompetencyAssessmentStatus,
  LearningCompetencyOutcome,
  MedicationAdministrationStatus,
  MedicationKind,
  MedicationPackCondition,
  MedicationPackDeliveryStatus,
  MedicationPackStatus,
  MedicationRecordStatus,
  MedicationStockMovementType,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import { OrganisationGeneralSettingsService } from '../organisation-general-settings/organisation-general-settings.service';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { operationalDayBounds, operationalTodayIso } from '../common/utils/operational-day.util';
import type { MedicationOverviewQueryDto, MedicationPeopleFilter, MedicationPeopleQueryDto } from './dto/home-signals-query.dto';
import { CARER_VISIBLE_IA_STATUSES } from '../employee-app/employee-app-ia-source.util';
import { classifyGivenDose, GIVEN_DOSE_TIMING_SELECT } from '../medications/given-dose-timing.util';
import { MAR_SETTINGS_SELECT, parseMarSettings } from '../organisation-general-settings/mar-settings.util';
import { medicineIsTimeSensitive } from '../scheduling/time-sensitive-visit.util';
import { IA_SUPPORT_LEVEL_QUESTION, latestByServiceUser, resolveSupportLevels, reviewState } from './medication-people.util';
import { ledgerBalance, type StockLedgerRow } from '../medications/medication-stock-ledger.util';

const DAY_MS = 86_400_000;
/** Learning category whose competencies count as medication competency (seeded, see learning-catalog). */
const MEDICATION_LEARNING_CATEGORY = 'MEDICATION';
/** Upper bound on given doses read to work out on-time %, so a huge range cannot stall the dashboard. */
const ON_TIME_SAMPLE = 20_000;

const RECORDED_STATUSES = [
  MedicationAdministrationStatus.GIVEN,
  MedicationAdministrationStatus.MISSED,
  MedicationAdministrationStatus.REFUSED,
  MedicationAdministrationStatus.NOT_GIVEN,
  MedicationAdministrationStatus.HELD,
] as const;
type RecordedStatus = (typeof RECORDED_STATUSES)[number];

const EXCEPTION_STATUSES: RecordedStatus[] = [
  MedicationAdministrationStatus.MISSED,
  MedicationAdministrationStatus.REFUSED,
  MedicationAdministrationStatus.NOT_GIVEN,
  MedicationAdministrationStatus.HELD,
];

/** Service user statuses that mean care has ended. */
const LEFT_SERVICE_STATUS_CODES = ['DISCHARGED', 'DECEASED', 'INACTIVE'] as const;

function addDaysIso(dayIso: string, days: number): string {
  const d = new Date(`${dayIso}T00:00:00.000Z`);
  return new Date(d.getTime() + days * DAY_MS).toISOString().slice(0, 10);
}

function countOf(g: { _count?: unknown }): number {
  const c = g._count;
  return typeof c === 'object' && c !== null ? Number((c as { _all?: number })._all ?? 0) : 0;
}

/**
 * Medication (eMAR) module dashboard: dose outcomes, medicines on record, support levels,
 * reviews, packs and stock — in one call, scoped to the caller's branches.
 */
@Injectable()
export class MedicationOverviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orgScope: OrgScopeService,
    private readonly orgSettings: OrganisationGeneralSettingsService,
  ) {}

  /** People in the caller's branches who are still with the service. */
  serviceUserWhere(user: RequestUser, locationId?: string): Prisma.ServiceUserWhereInput | null {
    const scope = this.orgScope.fromRequestUser(user);
    const ids = this.orgScope.resolveListLocationIds(scope, locationId);
    if (ids && ids.length === 0) return null;
    const base: Prisma.ServiceUserWhereInput = {
      deletedAt: null,
      isActive: true,
      // People who have left the service no longer have medicines to manage.
      NOT: { status: { code: { in: [...LEFT_SERVICE_STATUS_CODES] } } },
    };
    if (!ids) return base;
    return {
      ...base,
      OR: [{ locationId: { in: ids } }, { assignments: { some: { deletedAt: null, locationId: { in: ids } } } }],
    };
  }

  async overview(user: RequestUser, q: MedicationOverviewQueryDto) {
    const days = q.days ?? 30;
    const timeZone = await this.orgSettings.getOperationalTimezone();
    const today = operationalTodayIso(new Date(), timeZone);
    const from = addDaysIso(today, -(days - 1));
    const periodStart = operationalDayBounds(from, timeZone).start;
    const todayBounds = operationalDayBounds(today, timeZone);
    const periodEnd = todayBounds.end;
    const now = new Date();
    // Settings → Reviews & reminders: courses ending / pack reviews, and medication reviews.
    const { medicationDueSoonDays, medicationReviewDueSoonDays } = await this.orgSettings.getReviewSettings();
    // M-1: "on time" uses the window carers are held to (Settings › General › Medication recording).
    const marSettings = parseMarSettings(
      await this.prisma.organisationGeneralSettings.findFirst({ select: MAR_SETTINGS_SELECT }),
    );
    const dueSoonEnd = new Date(now.getTime() + medicationDueSoonDays * DAY_MS);
    const reviewDueSoonEnd = new Date(now.getTime() + medicationReviewDueSoonDays * DAY_MS);

    const result = this.blank(from, today, days, {
      dueSoonDays: medicationDueSoonDays,
      reviewDueSoonDays: medicationReviewDueSoonDays,
    });
    const su = this.serviceUserWhere(user, q.locationId);
    if (!su) return { data: result };

    const doseWindow = (start: Date, end: Date): Prisma.MedicationAdministrationEventWhereInput => ({
      deletedAt: null,
      supersededAt: null,
      isActive: true,
      serviceUser: su,
      OR: [
        { scheduledDateTime: { gte: start, lte: end } },
        { scheduledDateTime: null, actualDateTime: { gte: start, lte: end } },
      ],
    });
    const periodWhere = doseWindow(periodStart, periodEnd);
    const todayWhere = doseWindow(todayBounds.start, todayBounds.end);
    const activeMed: Prisma.ServiceUserMedicationWhereInput = {
      deletedAt: null,
      isActive: true,
      status: MedicationRecordStatus.ACTIVE,
      serviceUser: su,
    };

    const [
      periodGroups,
      todayGroups,
      awaitingReview,
      prnGiven,
      controlledGiven,
      controlledNoWitness,
      givenRegular,
      medsByKind,
      onMedication,
      controlledMeds,
      timeCriticalMeds,
      endingSoon,
      expired,
      profiles,
      profileAllergyUsers,
      iaSupportAnswers,
      reviews,
      packGroups,
      packReviewDue,
      prescriptionNotChecked,
      deliveriesUnsigned,
      deliveriesFlagged,
      deliveriesDamaged,
      stockGroups,
      controlledStock,
      givingCarers,
    ] = await this.prisma.$transaction([
      this.prisma.medicationAdministrationEvent.groupBy({
        by: ['status'],
        where: periodWhere,
        orderBy: { status: 'asc' },
        _count: { _all: true },
      }),
      this.prisma.medicationAdministrationEvent.groupBy({
        by: ['status'],
        where: todayWhere,
        orderBy: { status: 'asc' },
        _count: { _all: true },
      }),
      this.prisma.medicationAdministrationEvent.count({
        // Same as the review queue: exceptions plus (MD4 / MD5) doses flagged for a timing review.
        where: {
          AND: [periodWhere, { OR: [{ status: { in: EXCEPTION_STATUSES } }, { timingNeedsReview: true }] }],
          managerReviewedAt: null,
        },
      }),
      this.prisma.medicationAdministrationEvent.count({
        where: { ...periodWhere, status: MedicationAdministrationStatus.GIVEN, isPrn: true },
      }),
      this.prisma.medicationAdministrationEvent.count({
        where: { ...periodWhere, status: MedicationAdministrationStatus.GIVEN, medication: { isControlledMedication: true } },
      }),
      this.prisma.medicationAdministrationEvent.count({
        where: {
          ...periodWhere,
          status: MedicationAdministrationStatus.GIVEN,
          medication: { isControlledMedication: true },
          NOT: { witnessPresent: true },
        },
      }),
      this.prisma.medicationAdministrationEvent.findMany({
        where: {
          ...periodWhere,
          status: MedicationAdministrationStatus.GIVEN,
          isPrn: false,
        },
        select: GIVEN_DOSE_TIMING_SELECT,
        take: ON_TIME_SAMPLE,
      }),
      this.prisma.serviceUserMedication.groupBy({
        by: ['medicationKind'],
        where: activeMed,
        orderBy: { medicationKind: 'asc' },
        _count: { _all: true },
      }),
      this.prisma.serviceUserMedication.groupBy({
        by: ['serviceUserId'],
        where: activeMed,
        orderBy: { serviceUserId: 'asc' },
      }),
      this.prisma.serviceUserMedication.count({ where: { ...activeMed, isControlledMedication: true } }),
      this.prisma.serviceUserMedication.count({ where: { ...activeMed, timeCritical: true } }),
      this.prisma.serviceUserMedication.count({ where: { ...activeMed, endDate: { gte: now, lte: dueSoonEnd } } }),
      this.prisma.serviceUserMedication.count({ where: { ...activeMed, expiryDate: { lt: now } } }),
      this.prisma.medicationSupportProfile.findMany({
        where: { deletedAt: null, isActive: true, serviceUser: su },
        select: {
          serviceUserId: true,
          selfAdministersMedication: true,
          requiresPrompting: true,
          requiresSupervision: true,
          requiresCarerAdministration: true,
          familyMemberOrCarerSupportsMedication: true,
        },
        orderBy: { updatedAt: 'desc' },
      }),
      // Medicine allergies are part of this one allergy list (the Meds tab shows a filtered view of it).
      // General allergies on the profile (what carers see on visits) — counted alongside medication allergies.
      this.prisma.serviceUserAllergy.groupBy({
        by: ['serviceUserId'],
        where: { deletedAt: null, isActive: true, serviceUser: su },
        orderBy: { serviceUserId: 'asc' },
      }),
      // IA §9.2 medication support level (the source the Medication care plan uses).
      this.prisma.initialAssessmentAnswer.findMany({
        where: {
          submission: { deletedAt: null, isActive: true, status: { in: CARER_VISIBLE_IA_STATUSES }, serviceUser: su },
          question: IA_SUPPORT_LEVEL_QUESTION,
        },
        select: {
          textValue: true,
          selectedOptions: true,
          submission: { select: { serviceUserId: true, updatedAt: true } },
        },
        orderBy: { submission: { updatedAt: 'desc' } },
      }),
      this.prisma.medicationReview.findMany({
        where: { deletedAt: null, isActive: true, serviceUser: su },
        select: { serviceUserId: true, reviewDate: true, nextReviewDate: true },
        orderBy: { reviewDate: 'desc' },
      }),
      this.prisma.medicationPack.groupBy({
        by: ['status'],
        where: { deletedAt: null, isActive: true, serviceUser: su },
        orderBy: { status: 'asc' },
        _count: { _all: true },
      }),
      this.prisma.medicationPack.count({
        where: { deletedAt: null, isActive: true, serviceUser: su, status: MedicationPackStatus.ACTIVE, reviewDate: { lte: dueSoonEnd } },
      }),
      this.prisma.medicationPack.count({
        where: { deletedAt: null, isActive: true, serviceUser: su, status: MedicationPackStatus.ACTIVE, prescriptionChecked: false },
      }),
      this.prisma.medicationPackDelivery.count({
        where: { deletedAt: null, isActive: true, countersignedAt: null, medicationPack: { serviceUser: su, deletedAt: null } },
      }),
      this.prisma.medicationPackDelivery.count({
        where: {
          deletedAt: null,
          isActive: true,
          status: MedicationPackDeliveryStatus.FLAGGED,
          medicationPack: { serviceUser: su, deletedAt: null },
        },
      }),
      this.prisma.medicationPackDelivery.count({
        where: {
          deletedAt: null,
          isActive: true,
          condition: MedicationPackCondition.DAMAGED,
          receivedAt: { gte: periodStart, lte: periodEnd },
          medicationPack: { serviceUser: su, deletedAt: null },
        },
      }),
      this.prisma.medicationStockRecord.groupBy({
        by: ['movementType'],
        where: {
          deletedAt: null,
          isActive: true,
          movementDate: { gte: periodStart, lte: periodEnd },
          medication: { serviceUser: su },
        },
        orderBy: { movementType: 'asc' },
        _count: { _all: true },
      }),
      this.prisma.medicationStockRecord.findMany({
        where: { deletedAt: null, isActive: true, medication: { ...activeMed, isControlledMedication: true } },
        select: { serviceUserMedicationId: true, movementType: true, quantity: true, administrationEventId: true },
      }),
      this.prisma.medicationAdministrationEvent.groupBy({
        by: ['administeredById'],
        where: {
          ...periodWhere,
          status: MedicationAdministrationStatus.GIVEN,
          administeredById: { not: null },
        },
        orderBy: { administeredById: 'asc' },
      }),
    ]);

    /* Doses */
    for (const g of periodGroups) {
      if ((RECORDED_STATUSES as readonly string[]).includes(g.status)) {
        result.doses.byStatus[g.status as RecordedStatus] = countOf(g);
      }
    }
    for (const g of todayGroups) {
      if ((RECORDED_STATUSES as readonly string[]).includes(g.status)) {
        result.today.byStatus[g.status as RecordedStatus] = countOf(g);
      }
    }
    const sum = (b: Record<RecordedStatus, number>) => RECORDED_STATUSES.reduce((n, s) => n + b[s], 0);
    result.doses.recorded = sum(result.doses.byStatus);
    result.today.recorded = sum(result.today.byStatus);
    result.doses.exceptions = result.doses.recorded - result.doses.byStatus.GIVEN;
    result.today.exceptions = result.today.recorded - result.today.byStatus.GIVEN;
    result.doses.awaitingReview = awaitingReview;
    result.doses.prnGiven = prnGiven;
    result.doses.controlledGiven = controlledGiven;
    result.doses.controlledWithoutWitness = controlledNoWitness;

    let onTime = 0;
    let late = 0;
    let early = 0;
    let timeCriticalLate = 0;
    let noDueTime = 0;
    for (const e of givenRegular) {
      const { timing } = classifyGivenDose(e, marSettings, timeZone);
      if (timing === 'LATE') {
        late += 1;
        if (medicineIsTimeSensitive({ timeCritical: e.medication.timeCritical, adminRules: e.medication.medicationPack?.adminRules })) {
          timeCriticalLate += 1;
        }
      } else if (timing === 'EARLY') early += 1;
      else if (timing === 'ON_TIME') onTime += 1;
      else noDueTime += 1;
    }
    const timed = onTime + late + early;
    result.doses.timed = timed;
    result.doses.noDueTime = noDueTime;
    result.doses.onTime = onTime;
    result.doses.late = late;
    result.doses.early = early;
    result.doses.timeCriticalLate = timeCriticalLate;
    result.doses.onTimePct = timed ? Math.round((onTime / timed) * 100) : null;
    result.doses.givenPct = result.doses.recorded
      ? Math.round((result.doses.byStatus.GIVEN / result.doses.recorded) * 100)
      : null;

    /* Medicines on record */
    for (const g of medsByKind) {
      if (g.medicationKind === MedicationKind.PRN) result.medicines.prn = countOf(g);
      else result.medicines.regular = countOf(g);
    }
    result.medicines.active = result.medicines.prn + result.medicines.regular;
    result.medicines.serviceUsersOnMedication = onMedication.length;
    result.medicines.controlled = controlledMeds;
    result.medicines.timeCritical = timeCriticalMeds;
    result.medicines.endingSoon = endingSoon;
    result.medicines.expired = expired;

    /* Support level per service user on medication: the latest IA §9.2 answer (what carers and the medication
       care plan use), else the Meds-tab support ticks for people with no assessment level yet */
    const onMedIds = new Set(onMedication.map((g) => g.serviceUserId));
    const levels = resolveSupportLevels(onMedIds, iaSupportAnswers, profiles);
    for (const l of levels.values()) {
      result.support[l.bucket] += 1;
      if (l.source === 'assessment') result.support.fromAssessment += 1;
      else result.support.fromProfile += 1;
    }
    result.support.recorded = levels.size;
    result.support.notRecorded = onMedIds.size - levels.size;

    const allergyIds = new Set([
      ...profileAllergyUsers.map((g) => g.serviceUserId),
    ]);
    result.allergies.serviceUsersWithAllergies = allergyIds.size;
    result.allergies.onMedicationWithAllergies = [...onMedIds].filter((id) => allergyIds.has(id)).length;

    /* Medication reviews: latest review per service user decides */
    const latest = latestByServiceUser(reviews);
    for (const id of onMedIds) {
      const state = reviewState(latest.get(id), todayBounds.start, reviewDueSoonEnd);
      if (state === 'OVERDUE') result.reviews.overdue += 1;
      else if (state === 'DUE_SOON') result.reviews.dueSoon += 1;
      else if (state === 'NEVER_REVIEWED') result.reviews.neverReviewed += 1;
    }

    /* Controlled drugs: running balance from the stock register (JRY-81) */
    const ledgers = new Map<string, StockLedgerRow[]>();
    for (const r of controlledStock) {
      const list = ledgers.get(r.serviceUserMedicationId) ?? [];
      list.push(r);
      ledgers.set(r.serviceUserMedicationId, list);
    }
    for (const rows of ledgers.values()) {
      const { balance } = ledgerBalance(rows);
      if (balance == null) continue;
      result.controlledStock.withBalance += 1;
      if (balance < 0) result.controlledStock.belowZero += 1;
    }
    result.controlledStock.noBalance = controlledMeds - result.controlledStock.withBalance;

    /* Carers who gave medicines in the period, and those with a current medication competency */
    const carerIds = givingCarers.flatMap((g) => (g.administeredById ? [g.administeredById] : []));
    result.competency = await this.medicationCompetency(carerIds, todayBounds.start);

    /* Packs & deliveries */
    for (const g of packGroups) {
      if (g.status === MedicationPackStatus.ACTIVE) result.packs.active = countOf(g);
      if (g.status === MedicationPackStatus.DRAFT) result.packs.draft = countOf(g);
    }
    result.packs.reviewDue = packReviewDue;
    result.packs.prescriptionNotChecked = prescriptionNotChecked;
    result.packs.deliveriesAwaitingCountersign = deliveriesUnsigned;
    result.packs.deliveriesFlagged = deliveriesFlagged;
    result.packs.deliveriesDamaged = deliveriesDamaged;

    /* Stock movements */
    for (const g of stockGroups) {
      result.stock[g.movementType as MedicationStockMovementType] = countOf(g);
    }

    return { data: result };
  }

  /**
   * Of these carers, how many have a current medication competency: an approved Learning assessment
   * ("Competent") for an active competency in the Medication Management category, not past its end date.
   */
  private async medicationCompetency(carerIds: string[], todayStart: Date) {
    const competencies = await this.prisma.learningCompetency.findMany({
      where: { deletedAt: null, isActive: true, category: { code: MEDICATION_LEARNING_CATEGORY } },
      select: { id: true },
    });
    const none = { setUp: competencies.length > 0, carers: carerIds.length, current: 0 };
    if (competencies.length === 0 || carerIds.length === 0) return none;
    const rows = await this.prisma.learningCompetencyAssessment.groupBy({
      by: ['employeeId'],
      where: {
        employeeId: { in: carerIds },
        competencyId: { in: competencies.map((c) => c.id) },
        status: LearningCompetencyAssessmentStatus.APPROVED,
        outcome: LearningCompetencyOutcome.COMPETENT,
        OR: [{ validUntil: null }, { validUntil: { gte: todayStart } }],
      },
      orderBy: { employeeId: 'asc' },
    });
    return { ...none, current: rows.length };
  }

  /** People on medication, with their support level and review date (the list behind the dashboard counts). */
  async people(user: RequestUser, q: MedicationPeopleQueryDto) {
    const timeZone = await this.orgSettings.getOperationalTimezone();
    const now = new Date();
    const todayStart = operationalDayBounds(operationalTodayIso(now, timeZone), timeZone).start;
    const { medicationReviewDueSoonDays } = await this.orgSettings.getReviewSettings();
    const dueSoonEnd = new Date(now.getTime() + medicationReviewDueSoonDays * DAY_MS);
    const su = this.serviceUserWhere(user, q.locationId);
    const empty = { noSupportLevel: 0, reviewOverdue: 0, reviewDueSoon: 0, neverReviewed: 0 };
    if (!su) return { data: { total: 0, counts: empty, reviewDueSoonDays: medicationReviewDueSoonDays, people: [] } };

    const people = await this.prisma.serviceUser.findMany({
      where: {
        AND: [su, { medications: { some: { deletedAt: null, isActive: true, status: MedicationRecordStatus.ACTIVE } } }],
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        location: { select: { name: true } },
        _count: {
          select: {
            medications: { where: { deletedAt: null, isActive: true, status: MedicationRecordStatus.ACTIVE } },
          },
        },
      },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
    });
    const ids = people.map((p) => p.id);
    const [answers, profiles, reviews, submissions] = await Promise.all([
      this.prisma.initialAssessmentAnswer.findMany({
        where: {
          submission: { deletedAt: null, isActive: true, status: { in: CARER_VISIBLE_IA_STATUSES }, serviceUserId: { in: ids } },
          question: IA_SUPPORT_LEVEL_QUESTION,
        },
        select: { textValue: true, selectedOptions: true, submission: { select: { serviceUserId: true } } },
        orderBy: { submission: { updatedAt: 'desc' } },
      }),
      this.prisma.medicationSupportProfile.findMany({
        where: { deletedAt: null, isActive: true, serviceUserId: { in: ids } },
        orderBy: { updatedAt: 'desc' },
      }),
      this.prisma.medicationReview.findMany({
        where: { deletedAt: null, isActive: true, serviceUserId: { in: ids } },
        select: { serviceUserId: true, reviewDate: true, nextReviewDate: true },
        orderBy: { reviewDate: 'desc' },
      }),
      this.prisma.initialAssessmentSubmission.groupBy({
        by: ['serviceUserId'],
        where: { deletedAt: null, isActive: true, status: { in: CARER_VISIBLE_IA_STATUSES }, serviceUserId: { in: ids } },
        orderBy: { serviceUserId: 'asc' },
      }),
    ]);
    const levels = resolveSupportLevels(new Set(ids), answers, profiles);
    const latest = latestByServiceUser(reviews);
    const withAssessment = new Set(submissions.map((s) => s.serviceUserId));
    const all = people.map((p) => {
      const review = latest.get(p.id);
      return {
        id: p.id,
        firstName: p.firstName,
        lastName: p.lastName,
        branch: p.location?.name ?? null,
        activeMedicines: p._count.medications,
        supportLevel: levels.get(p.id)?.bucket ?? null,
        supportSource: levels.get(p.id)?.source ?? null,
        /** An assessment carers use exists, so §9.2 is the place to record the level. */
        hasAssessment: withAssessment.has(p.id),
        lastReviewDate: review?.reviewDate ?? null,
        nextReviewDate: review?.nextReviewDate ?? null,
        reviewState: reviewState(review, todayStart, dueSoonEnd),
      };
    });
    const matches: Record<MedicationPeopleFilter, (r: (typeof all)[number]) => boolean> = {
      NO_SUPPORT_LEVEL: (r) => r.supportLevel === null,
      REVIEW_OVERDUE: (r) => r.reviewState === 'OVERDUE',
      REVIEW_DUE_SOON: (r) => r.reviewState === 'DUE_SOON',
      NEVER_REVIEWED: (r) => r.reviewState === 'NEVER_REVIEWED',
    };
    const count = (f: MedicationPeopleFilter) => all.filter(matches[f]).length;
    return {
      data: {
        total: all.length,
        counts: {
          noSupportLevel: count('NO_SUPPORT_LEVEL'),
          reviewOverdue: count('REVIEW_OVERDUE'),
          reviewDueSoon: count('REVIEW_DUE_SOON'),
          neverReviewed: count('NEVER_REVIEWED'),
        },
        reviewDueSoonDays: medicationReviewDueSoonDays,
        people: q.filter ? all.filter(matches[q.filter]) : all,
      },
    };
  }

  private blank(
    from: string,
    to: string,
    days: number,
    windows: { dueSoonDays: number; reviewDueSoonDays: number },
  ) {
    const statuses = (): Record<RecordedStatus, number> => ({ GIVEN: 0, MISSED: 0, REFUSED: 0, NOT_GIVEN: 0, HELD: 0 });
    return {
      period: { from, to, days },
      /** Look-ahead windows from Settings → Reviews & reminders, so labels match the counts. */
      windows,
      today: { recorded: 0, exceptions: 0, byStatus: statuses() },
      doses: {
        recorded: 0,
        exceptions: 0,
        byStatus: statuses(),
        givenPct: null as number | null,
        timed: 0,
        onTime: 0,
        late: 0,
        early: 0,
        /** Regular doses given with no due time to compare with: not on time, late or early. */
        noDueTime: 0,
        onTimePct: null as number | null,
        timeCriticalLate: 0,
        prnGiven: 0,
        controlledGiven: 0,
        controlledWithoutWitness: 0,
        awaitingReview: 0,
      },
      medicines: {
        active: 0,
        regular: 0,
        prn: 0,
        serviceUsersOnMedication: 0,
        controlled: 0,
        timeCritical: 0,
        endingSoon: 0,
        expired: 0,
      },
      support: {
        recorded: 0,
        notRecorded: 0,
        fromProfile: 0,
        fromAssessment: 0,
        selfAdministers: 0,
        prompt: 0,
        assist: 0,
        carerAdministers: 0,
        othersProvide: 0,
      },
      allergies: { serviceUsersWithAllergies: 0, onMedicationWithAllergies: 0 },
      reviews: { overdue: 0, dueSoon: 0, neverReviewed: 0 },
      /** Active controlled drugs: running balance from the stock register. */
      controlledStock: { withBalance: 0, noBalance: 0, belowZero: 0 },
      /** Carers who gave medicines in the period. `setUp`: a Medication competency exists in Learning. */
      competency: { setUp: false, carers: 0, current: 0 },
      packs: {
        active: 0,
        draft: 0,
        reviewDue: 0,
        prescriptionNotChecked: 0,
        deliveriesAwaitingCountersign: 0,
        deliveriesFlagged: 0,
        deliveriesDamaged: 0,
      },
      stock: { ADDED: 0, USED: 0, ADJUSTED: 0, WASTED: 0 } as Record<MedicationStockMovementType, number>,
    };
  }
}
