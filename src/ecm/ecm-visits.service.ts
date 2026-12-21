import { buildAttendanceTrust, type AttendanceTrust } from './attendance-trust.util';
import { isSyncedLate } from '../employee-app/employee-app-device-time.util';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { attendanceEventMethodLabel } from './ecm-attendance-method.util';
import { computeCarerArrivals, type CarerArrival } from './ecm-carer-arrival.util';
import {
  carerAppCheckIn,
  loadCheckInMethodsByJobIds,
  type VisitCheckInMethod,
  type VisitCheckInMethodCode,
} from './ecm-check-in-method.util';
import {
  AllocationStatus,
  EcmArrivalClassification,
  EcmLifecycleStatus,
  EcmMissedClassification,
  EcmVisitEvaluation,
  Prisma,
  ScheduledJobStatus,
  VisitAreaLockStatus,
  VisitAttendanceEventType,
  VisitCheckInMethodGrantStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import {
  OrgScopeService,
  scheduledJobLocationIdsScope,
} from '../common/org-scope/org-scope.service';
import { formatScheduleDate } from '../schedules/schedules-date.util';
import { EcmEvaluationService } from './ecm-evaluation.service';
import { EcmScheduleVersionService } from './ecm-schedule-version.service';
import { EcmThresholdLookupsService } from './ecm-threshold-lookups.service';
import type { EcmLiveDashboardQueryDto, EcmLiveListBucket } from './dto/ecm-live-dashboard.dto';
import { clockOutMissingWhere, VISIT_OVER_STATUSES } from './open-visit.util';
import type { EcmTimesheetQueryDto, EcmVisitsTableQueryDto } from './dto/ecm-visits-table.dto';
import {
  emptyTimesheetCounts,
  matchesTimesheetCard,
  timesheetBucket,
  type TimesheetCard,
} from './timesheet-buckets.util';
import { buildEmployeeListWhere } from '../employees/employee-list-where.util';
import { localVisitDateFromStart } from './ecm-evaluation.mapper';
import { scheduledJobLocationScope } from './ecm-location-scope.util';
import {
  addDaysToOperationalIso,
  operationalDayBounds,
  operationalTodayIso,
} from '../common/utils/operational-day.util';
import { OrganisationGeneralSettingsService } from '../organisation-general-settings/organisation-general-settings.service';
import { VisitCheckInMethodGrantService } from './visit-check-in-method-grant.service';
import { loadVisitRefsByScheduledVisitIds } from '../scheduling/visit-ref-lookup.util';
import {
  SU_VISIT_BUCKET_KEYS,
  suVisitBucketWhere,
  type SuVisitBucketKey,
} from './su-visit-buckets.util';

function resolveLiveDateRange(
  query: Pick<EcmLiveDashboardQueryDto, 'date' | 'dateFrom' | 'dateTo'>,
  timeZone: string,
): {
  dateFrom: string;
  dateTo: string;
} {
  if (query.dateFrom) {
    const dateFrom = query.dateFrom.slice(0, 10);
    const dateTo = (query.dateTo ?? query.dateFrom).slice(0, 10);
    return dateFrom <= dateTo
      ? { dateFrom, dateTo }
      : { dateFrom: dateTo, dateTo: dateFrom };
  }
  const day = (query.date ?? operationalTodayIso(new Date(), timeZone)).slice(0, 10);
  return { dateFrom: day, dateTo: day };
}

function plannedOperationalDayKey(plannedStart: Date, timeZone: string): string {
  return formatScheduleDate(localVisitDateFromStart(plannedStart, timeZone));
}

const ACTIVE_ALLOCATION: AllocationStatus[] = [
  AllocationStatus.PENDING_CONFIRMATION,
  AllocationStatus.ALLOCATED,
  AllocationStatus.CONFIRMED,
];

const CLOCK_EVENT_TYPES: VisitAttendanceEventType[] = [
  VisitAttendanceEventType.CHECK_IN,
  VisitAttendanceEventType.CHECK_OUT,
];

const EVAL_INCLUDE = {
  scheduledJob: {
    select: {
      id: true,
      jobName: true,
      serviceUserId: true,
      status: true,
      address: true,
      postcode: true,
      scheduledStartDateTime: true,
      scheduledEndDateTime: true,
      serviceUser: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          preferredName: true,
        },
      },
      visits: {
        where: { deletedAt: null, isActive: true },
        orderBy: { scheduledStartDateTime: 'asc' as const },
        take: 1,
        select: {
          visitName: true,
          visitPlanSlot: {
            select: { slotCode: true, medicationRoundCode: true },
          },
        },
      },
      allocations: {
        where: {
          deletedAt: null,
          isActive: true,
          unallocatedAt: null,
          status: { in: ACTIVE_ALLOCATION },
        },
        select: {
          isLeadCarer: true,
          scheduledStartDateTime: true,
          actualStartDateTime: true,
          actualEndDateTime: true,
          employee: {
            select: {
              id: true,
              personalDetail: {
                select: { firstName: true, lastName: true },
              },
            },
          },
        },
      },
      // Per-carer clock-in/out for double-up rows.
      attendanceEvents: {
        where: { supersededByResetId: null, eventType: { in: CLOCK_EVENT_TYPES } },
        select: { employeeId: true, eventType: true, occurredAt: true },
      },
    },
  },
} as const;

type LiveRowJob = Prisma.ScheduledJobGetPayload<{
  select: (typeof EVAL_INCLUDE)['scheduledJob']['select'];
}>;

type LiveRowEvaluation = Pick<
  EcmVisitEvaluation,
  | 'scheduledJobId'
  | 'scheduledVisitId'
  | 'localVisitDate'
  | 'plannedStartDateTime'
  | 'plannedEndDateTime'
  | 'actualCheckInAt'
  | 'actualCheckOutAt'
  | 'plannedDurationMinutes'
  | 'actualDurationMinutes'
  | 'lifecycleStatus'
  | 'arrivalClassification'
  | 'departureClassification'
  | 'durationClassification'
  | 'missedClassification'
  | 'confidence'
  | 'criticality'
  | 'startVarianceMinutes'
  | 'endVarianceMinutes'
  | 'durationVarianceMinutes'
  | 'appliedSettingsLevel'
  | 'operationalExceptionCodes'
  | 'lateArrivalToleranceMinutes'
>;

/** Upper bound for one service user's / employee's visits table request. */
const VISITS_TABLE_MAX_JOBS = 500;

/** Upper bound for one Timesheets page period (every employee at the chosen branches). */
const TIMESHEET_MAX_JOBS = 10000;

function previewToEvaluation(
  data: Prisma.EcmVisitEvaluationUncheckedCreateInput,
): LiveRowEvaluation {
  const toDate = (v: Date | string | null | undefined) =>
    v ? new Date(v) : null;
  return {
    scheduledJobId: data.scheduledJobId,
    scheduledVisitId: data.scheduledVisitId ?? null,
    localVisitDate: new Date(data.localVisitDate),
    plannedStartDateTime: new Date(data.plannedStartDateTime),
    plannedEndDateTime: toDate(data.plannedEndDateTime),
    actualCheckInAt: toDate(data.actualCheckInAt),
    actualCheckOutAt: toDate(data.actualCheckOutAt),
    plannedDurationMinutes: data.plannedDurationMinutes ?? null,
    actualDurationMinutes: data.actualDurationMinutes ?? null,
    lifecycleStatus: data.lifecycleStatus as EcmLifecycleStatus,
    arrivalClassification:
      data.arrivalClassification as EcmArrivalClassification,
    departureClassification:
      data.departureClassification as LiveRowEvaluation['departureClassification'],
    durationClassification:
      data.durationClassification as LiveRowEvaluation['durationClassification'],
    missedClassification: data.missedClassification as EcmMissedClassification,
    confidence: data.confidence as LiveRowEvaluation['confidence'],
    criticality: data.criticality as LiveRowEvaluation['criticality'],
    startVarianceMinutes: data.startVarianceMinutes ?? null,
    endVarianceMinutes: data.endVarianceMinutes ?? null,
    durationVarianceMinutes: data.durationVarianceMinutes ?? null,
    appliedSettingsLevel:
      data.appliedSettingsLevel as LiveRowEvaluation['appliedSettingsLevel'],
    operationalExceptionCodes: Array.isArray(data.operationalExceptionCodes)
      ? data.operationalExceptionCodes
      : [],
    lateArrivalToleranceMinutes: data.lateArrivalToleranceMinutes,
  };
}

/** Jobs excluded from ECM live-dashboard backfill (not operational visits). */
const SKIP_BACKFILL_JOB: ScheduledJobStatus[] = [
  ScheduledJobStatus.DRAFT,
  ScheduledJobStatus.CANCELLED,
  ScheduledJobStatus.CALLED_OFF,
];

type DashboardBucket =
  | 'dueNow'
  | 'startingSoon'
  | 'inProgress'
  | 'earlyArrival'
  | 'lateArrival'
  | 'veryLateArrival'
  | 'potentialMissed'
  | 'confirmedMissed'
  | 'missingCheckout'
  | 'outsideGeofence'
  | 'manualAttendance'
  | 'leftVisitArea'
  | 'completed'
  | 'completedOnTime'
  | 'completedLate'
  /** Closed as NOT_DELIVERED (D1): over, but not completed care and not outstanding. */
  | 'notDelivered';

const OPEN_EARLIER_LIST_LIMIT = 200;

/** "Outstanding" on the summary strip: not completed, not missed, not closed as not delivered. */
export function isInListBucket(buckets: DashboardBucket[], bucket: EcmLiveListBucket): boolean {
  if (bucket !== 'outstanding') return buckets.includes(bucket);
  return (['completed', 'confirmedMissed', 'notDelivered'] as const).every((b) => !buckets.includes(b));
}

const COMPLETED_LIFECYCLES: ReadonlySet<EcmLifecycleStatus> = new Set([
  EcmLifecycleStatus.COMPLETED,
  EcmLifecycleStatus.COMPLETED_WITH_EXCEPTION,
  EcmLifecycleStatus.CHECKED_OUT,
  EcmLifecycleStatus.CLOSED,
]);

/** Per-carer timing fields are set on double-up visits only. */
export type EcmLiveVisitCarer = {
  employeeId: string;
  name: string;
  isLeadCarer: boolean;
  /** This carer's own planned start (assignment time, else the visit time). */
  plannedStartDateTime?: string;
  checkInAt?: string | null;
  checkOutAt?: string | null;
  /** Minutes after own planned start, only when beyond the late tolerance. */
  lateArrivalMinutes?: number | null;
  notClockedIn?: boolean;
};

function carerArrivalFields(arrival: CarerArrival | undefined) {
  if (!arrival) return {};
  return {
    plannedStartDateTime: arrival.plannedStartDateTime.toISOString(),
    checkInAt: arrival.checkInAt?.toISOString() ?? null,
    checkOutAt: arrival.checkOutAt?.toISOString() ?? null,
    lateArrivalMinutes: arrival.lateArrivalMinutes,
    notClockedIn: arrival.notClockedIn,
  };
}

export type EcmLiveVisitRow = {
  scheduledJobId: string;
  /** Scheduled job status (CANCELLED, MISSED, COMPLETED, …): lets the SU Visits tab count cancelled visits. */
  jobStatus?: string;
  scheduledVisitId: string | null;
  /** Visit ID shown on the carer app (VIS-…); null on summary-only rows. */
  visitRef: string | null;
  jobName: string;
  /** Call-slot label (Morning / Midday / …) when known. */
  slotLabel: string | null;
  serviceUserId: string;
  serviceUserName: string;
  carers: Array<EcmLiveVisitCarer>;
  address: string | null;
  postcode: string | null;
  plannedStartDateTime: string;
  plannedEndDateTime: string | null;
  actualCheckInAt: string | null;
  actualCheckOutAt: string | null;
  plannedDurationMinutes: number | null;
  actualDurationMinutes: number | null;
  lifecycleStatus: string;
  arrivalClassification: string;
  departureClassification: string;
  durationClassification: string;
  missedClassification: string;
  confidence: string;
  criticality: string;
  startVarianceMinutes: number | null;
  endVarianceMinutes: number | null;
  durationVarianceMinutes: number | null;
  appliedSettingsLevel: string;
  operationalExceptionCodes: string[];
  buckets: DashboardBucket[];
  /** How the visit was clocked in (GPS / NFC / Manual / Office / NONE). Page rows only. */
  checkInMethod?: VisitCheckInMethodCode;
  checkInMethodLabel?: string;
};

export type EcmLiveDashboardSummary = {
  total: number;
  completed: number;
  completedOnTime: number;
  completedLate: number;
  /** Share of completed with assessed on-time/early arrival (null when none completed). */
  completedOnTimePct: number | null;
  outstanding: number;
  inProgress: number;
  potentialMissed: number;
  confirmedMissed: number;
  /** Closed as care not delivered (D1); not in completed, on-time % or outstanding. */
  notDelivered: number;
  missingCheckout: number;
  /** Past planned start, no check-in, not confirmed missed. */
  missingCheckIn: number;
};

@Injectable()
export class EcmVisitsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly evaluation: EcmEvaluationService,
    private readonly scheduleVersions: EcmScheduleVersionService,
    private readonly thresholdLookups: EcmThresholdLookupsService,
    private readonly orgSettings: OrganisationGeneralSettingsService,
    private readonly orgScope: OrgScopeService,
    private readonly checkInMethodGrants: VisitCheckInMethodGrantService,
  ) {}

  async getLiveDashboard(query: EcmLiveDashboardQueryDto, actor?: RequestUser) {
    const timeZone = await this.orgSettings.getOperationalTimezone();
    const { dateFrom, dateTo } = resolveLiveDateRange(query, timeZone);
    const singleDay = dateFrom === dateTo;
    const date = singleDay ? dateFrom : dateTo;
    const pageLimit = query.limit ?? 150;
    const now = new Date();
    const operationalToday = operationalTodayIso(now, timeZone);
    const windows = await this.thresholdLookups.getDashboardWindows();
    const soonMs = windows.startingSoonMinutes * 60_000;
    const dueWindowMs = windows.dueNowWindowMinutes * 60_000;

    const scope = actor ? this.orgScope.fromRequestUser(actor) : null;
    const scopedLocationIds = scope
      ? this.orgScope.resolveListLocationIds(scope, query.locationId, undefined)
      : query.locationId
        ? [query.locationId]
        : undefined;

    if (scopedLocationIds && scopedLocationIds.length === 0) {
      return this.emptyLiveDashboard(dateFrom, dateTo, date, pageLimit);
    }

    if (scope && query.scheduleAreaId) {
      await this.orgScope.assertScheduleAreaInScope(scope, query.scheduleAreaId);
    }
    if (scope && query.serviceUserId) {
      await this.orgScope.assertServiceUserInScope(scope, query.serviceUserId);
    }

    const effectiveLocationId =
      scopedLocationIds?.length === 1 ? scopedLocationIds[0] : undefined;

    const scheduledJobAnd: Prisma.ScheduledJobWhereInput[] = [];
    if (effectiveLocationId) {
      scheduledJobAnd.push(scheduledJobLocationScope(effectiveLocationId));
    } else if (scopedLocationIds && scopedLocationIds.length > 1) {
      scheduledJobAnd.push(scheduledJobLocationIdsScope(scopedLocationIds));
    } else if (scope) {
      const jobScope = this.orgScope.scheduledJobScopeWhere(scope);
      if (jobScope) scheduledJobAnd.push(jobScope);
    }
    if (query.search?.trim()) {
      const q = query.search.trim();
      scheduledJobAnd.push({
        OR: [
          { jobName: { contains: q, mode: 'insensitive' } },
          {
            serviceUser: {
              OR: [
                { preferredName: { contains: q, mode: 'insensitive' } },
                { firstName: { contains: q, mode: 'insensitive' } },
                { lastName: { contains: q, mode: 'insensitive' } },
              ],
            },
          },
        ],
      });
    }

    const localDateFilter: Prisma.DateTimeFilter = singleDay
      ? { equals: new Date(`${dateFrom}T00:00:00.000Z`) }
      : {
          gte: new Date(`${dateFrom}T00:00:00.000Z`),
          lte: new Date(`${dateTo}T00:00:00.000Z`),
        };

    const scheduledJobWhere: Prisma.ScheduledJobWhereInput = {
      deletedAt: null,
      isActive: true,
      ...(query.scheduleAreaId ? { scheduleAreaId: query.scheduleAreaId } : {}),
      ...(query.serviceUserId ? { serviceUserId: query.serviceUserId } : {}),
      ...(scheduledJobAnd.length ? { AND: scheduledJobAnd } : {}),
    };
    const where: Prisma.EcmVisitEvaluationWhereInput = {
      localVisitDate: localDateFilter,
      ...(query.arrivalClassification
        ? { arrivalClassification: query.arrivalClassification }
        : {}),
      ...(query.missedClassification
        ? { missedClassification: query.missedClassification }
        : {}),
      ...(query.lifecycleStatus ? { lifecycleStatus: query.lifecycleStatus } : {}),
      scheduledJob: scheduledJobWhere,
    };

    // Catch-up only: today ±1 intersected with the requested range (not full YTD on read).
    const catchFrom = addDaysToOperationalIso(operationalToday, -1);
    const catchTo = addDaysToOperationalIso(operationalToday, 1);
    const ensureFrom = catchFrom > dateFrom ? catchFrom : dateFrom;
    const ensureTo = catchTo < dateTo ? catchTo : dateTo;
    if (ensureFrom <= ensureTo) {
      await this.ensureEvaluationsForDateRange({
        dateFrom: ensureFrom,
        dateTo: ensureTo,
        now,
        evaluateBudget: 120,
        candidateLimit: 400,
        scheduleAreaId: query.scheduleAreaId,
        serviceUserId: query.serviceUserId,
        locationId: effectiveLocationId,
        timeZone,
      });
    }

    const total = await this.prisma.ecmVisitEvaluation.count({ where });

    // Light rows for period-wide tiles/summary (no heavy includes).
    const lightEvals = await this.prisma.ecmVisitEvaluation.findMany({
      where,
      take: 10_000,
      orderBy: [{ plannedStartDateTime: 'asc' }, { scheduledJobId: 'asc' }],
      select: {
        scheduledJobId: true,
        plannedStartDateTime: true,
        plannedEndDateTime: true,
        actualCheckInAt: true,
        actualCheckOutAt: true,
        lifecycleStatus: true,
        arrivalClassification: true,
        departureClassification: true,
        durationClassification: true,
        missedClassification: true,
        operationalExceptionCodes: true,
        localVisitDate: true,
        startVarianceMinutes: true,
        endVarianceMinutes: true,
        durationVarianceMinutes: true,
        scheduledJob: { select: { status: true } },
      },
    });

    const jobIdsForFlags = lightEvals.map((ev) => ev.scheduledJobId);
    const [lockedVisitJobIds, mockedVisitJobIds, checkInRequestJobIds] = await Promise.all([
      this.lockedVisitJobIds(jobIdsForFlags),
      this.mockedVisitJobIds(jobIdsForFlags),
      this.pendingCheckInGrantJobIds(jobIdsForFlags),
    ]);

    const summaryRows: EcmLiveVisitRow[] = lightEvals
      .map((ev) => {
        const visitOperationalDay = formatScheduleDate(ev.localVisitDate);
        const buckets = this.classifyBuckets(
          ev as never,
          now,
          soonMs,
          dueWindowMs,
          visitOperationalDay === operationalToday,
        );
        return {
          scheduledJobId: ev.scheduledJobId,
          scheduledVisitId: null,
          visitRef: null,
          jobName: '',
          slotLabel: null,
          serviceUserId: '',
          serviceUserName: '',
          carers: [],
          address: null,
          postcode: null,
          plannedStartDateTime: ev.plannedStartDateTime.toISOString(),
          plannedEndDateTime: ev.plannedEndDateTime?.toISOString() ?? null,
          actualCheckInAt: ev.actualCheckInAt?.toISOString() ?? null,
          actualCheckOutAt: ev.actualCheckOutAt?.toISOString() ?? null,
          plannedDurationMinutes: null,
          actualDurationMinutes: null,
          lifecycleStatus: ev.lifecycleStatus,
          arrivalClassification: ev.arrivalClassification,
          departureClassification: ev.departureClassification,
          durationClassification: ev.durationClassification,
          missedClassification: ev.missedClassification,
          confidence: '',
          criticality: '',
          startVarianceMinutes: ev.startVarianceMinutes,
          endVarianceMinutes: ev.endVarianceMinutes,
          durationVarianceMinutes: ev.durationVarianceMinutes,
          appliedSettingsLevel: '',
          operationalExceptionCodes: ev.operationalExceptionCodes,
          buckets,
        };
      })
      .map((row) =>
        this.withCheckInMethodRequest(
          this.withMockLocation(
            this.withLeftVisitArea(row, lockedVisitJobIds),
            mockedVisitJobIds,
          ),
          checkInRequestJobIds,
        ),
      );

    const cursor = this.parseLiveCursor(query.cursor);
    // A tile's visits are picked here, from the same rows it was counted on, so the list always
    // holds every visit in the count however many visits the period has.
    const bucketRows = query.bucket
      ? summaryRows.filter((row) => isInListBucket(row.buckets, query.bucket!))
      : null;
    const bucketPage = bucketRows
      ?.filter((row) => {
        if (!cursor) return true;
        const start = new Date(row.plannedStartDateTime).getTime();
        const after = cursor.plannedStart.getTime();
        return start > after || (start === after && row.scheduledJobId > cursor.scheduledJobId);
      })
      .slice(0, pageLimit + 1);
    const pageWhere: Prisma.EcmVisitEvaluationWhereInput = bucketPage
      ? {
          AND: [
            where,
            { scheduledJobId: { in: bucketPage.slice(0, pageLimit).map((r) => r.scheduledJobId) } },
          ],
        }
      : cursor
      ? {
          AND: [
            where,
            {
              OR: [
                { plannedStartDateTime: { gt: cursor.plannedStart } },
                {
                  plannedStartDateTime: cursor.plannedStart,
                  scheduledJobId: { gt: cursor.scheduledJobId },
                },
              ],
            },
          ],
        }
      : where;

    let pageEvals = await this.prisma.ecmVisitEvaluation.findMany({
      where: pageWhere,
      take: pageLimit,
      orderBy: [{ plannedStartDateTime: 'asc' }, { scheduledJobId: 'asc' }],
      include: EVAL_INCLUDE,
    });

    const staleEvaluations = pageEvals
      .filter((ev) => this.isStaleEvaluation(ev, ev.scheduledJob.status, now))
      .slice(0, 40);

    if (staleEvaluations.length > 0) {
      await this.evaluateJobsInChunks(
        staleEvaluations.map((e) => e.scheduledJobId),
        now,
      );
      pageEvals = await this.prisma.ecmVisitEvaluation.findMany({
        where: pageWhere,
        take: pageLimit,
        orderBy: [{ plannedStartDateTime: 'asc' }, { scheduledJobId: 'asc' }],
        include: EVAL_INCLUDE,
      });
    }

    const refreshed = pageEvals;
    const last = refreshed[refreshed.length - 1];
    const hasMore = bucketPage ? bucketPage.length > pageLimit : refreshed.length === pageLimit;
    const nextCursor =
      hasMore && last
        ? `${last.plannedStartDateTime.toISOString()}|${last.scheduledJobId}`
        : null;

    // Visits from before today with no clock-out, whatever period is chosen: they need the office
    // until the clock-out is recorded. Oldest first.
    const openEarlierWhere: Prisma.EcmVisitEvaluationWhereInput = {
      ...clockOutMissingWhere(now),
      localVisitDate: { lt: new Date(`${operationalToday}T00:00:00.000Z`) },
      scheduledJob: { ...scheduledJobWhere, status: { notIn: VISIT_OVER_STATUSES } },
    };
    const [openEarlierTotal, openEarlierEvals] = await Promise.all([
      this.prisma.ecmVisitEvaluation.count({ where: openEarlierWhere }),
      this.prisma.ecmVisitEvaluation.findMany({
        where: openEarlierWhere,
        take: OPEN_EARLIER_LIST_LIMIT,
        orderBy: [{ plannedStartDateTime: 'asc' }, { scheduledJobId: 'asc' }],
        include: EVAL_INCLUDE,
      }),
    ]);
    const listed = [...refreshed, ...openEarlierEvals];

    const visitRefs = await loadVisitRefsByScheduledVisitIds(
      this.prisma,
      listed
        .map((ev) => ev.scheduledVisitId)
        .filter((id): id is string => Boolean(id)),
    );
    const rowCtx = { now, soonMs, dueWindowMs, operationalToday, visitRefs };
    const methodByJob = await loadCheckInMethodsByJobIds(
      this.prisma,
      listed.map((ev) => ev.scheduledJobId),
    );
    const openEarlierRows: EcmLiveVisitRow[] = openEarlierEvals.map((ev) =>
      this.withCheckInMethod(this.toLiveRow(ev, ev.scheduledJob, rowCtx), methodByJob),
    );
    const rows: EcmLiveVisitRow[] = refreshed
      .map((ev) => this.toLiveRow(ev, ev.scheduledJob, rowCtx))
      .map((row) =>
        this.withCheckInMethod(
          this.withCheckInMethodRequest(
            this.withMockLocation(
              this.withLeftVisitArea(row, lockedVisitJobIds),
              mockedVisitJobIds,
            ),
            checkInRequestJobIds,
          ),
          methodByJob,
        ),
      );

    const counts = {
      dueNow: 0,
      startingSoon: 0,
      inProgress: 0,
      earlyArrival: 0,
      lateArrival: 0,
      veryLateArrival: 0,
      potentialMissed: 0,
      confirmedMissed: 0,
      notDelivered: 0,
      missingCheckout: 0,
      outsideGeofence: 0,
      manualAttendance: 0,
      leftVisitArea: 0,
      completed: 0,
      completedOnTime: 0,
      completedLate: 0,
      total,
    };
    for (const row of summaryRows) {
      for (const b of row.buckets) {
        counts[b] += 1;
      }
    }

    const summary = this.buildSummary(summaryRows, now);

    return {
      data: {
        date,
        dateFrom,
        dateTo,
        operationalToday,
        operationalTimezone: timeZone,
        refreshedAt: now.toISOString(),
        windows,
        counts,
        summary,
        total,
        /** Visits in the chosen tile (`bucket`), across all pages. */
        ...(bucketRows ? { bucket: query.bucket, bucketTotal: bucketRows.length } : {}),
        nextCursor,
        visits: rows,
        openFromEarlierDays: { total: openEarlierTotal, visits: openEarlierRows },
      },
    };
  }

  private async emptyLiveDashboard(
    dateFrom: string,
    dateTo: string,
    date: string,
    _pageLimit: number,
  ) {
    const timeZone = await this.orgSettings.getOperationalTimezone();
    const now = new Date();
    const windows = await this.thresholdLookups.getDashboardWindows();
    const counts = {
      dueNow: 0,
      startingSoon: 0,
      inProgress: 0,
      earlyArrival: 0,
      lateArrival: 0,
      veryLateArrival: 0,
      potentialMissed: 0,
      confirmedMissed: 0,
      notDelivered: 0,
      missingCheckout: 0,
      outsideGeofence: 0,
      manualAttendance: 0,
      completed: 0,
      completedOnTime: 0,
      completedLate: 0,
      total: 0,
    };
    return {
      data: {
        date,
        dateFrom,
        dateTo,
        operationalToday: operationalTodayIso(now, timeZone),
        operationalTimezone: timeZone,
        refreshedAt: now.toISOString(),
        windows,
        counts,
        summary: this.buildSummary([], now),
        total: 0,
        nextCursor: null,
        visits: [],
        openFromEarlierDays: { total: 0, visits: [] },
      },
    };
  }

  private parseLiveCursor(
    cursor: string | undefined,
  ): { plannedStart: Date; scheduledJobId: string } | null {
    if (!cursor?.trim()) return null;
    const sep = cursor.indexOf('|');
    if (sep <= 0) return null;
    const plannedStart = new Date(cursor.slice(0, sep));
    const scheduledJobId = cursor.slice(sep + 1).trim();
    if (Number.isNaN(plannedStart.getTime()) || !scheduledJobId) return null;
    return { plannedStart, scheduledJobId };
  }

  /**
   * Ensure every active scheduled job in [dateFrom, dateTo] (organisation ops day)
   * has an ECM evaluation row. Period filters must not silently omit days.
   */
  private async ensureEvaluationsForDateRange(params: {
    dateFrom: string;
    dateTo: string;
    now: Date;
    evaluateBudget: number;
    candidateLimit: number;
    scheduleAreaId?: string;
    serviceUserId?: string;
    locationId?: string;
    timeZone?: string;
  }): Promise<void> {
    const timeZone = params.timeZone ?? (await this.orgSettings.getOperationalTimezone());
    const padStart = operationalDayBounds(
      addDaysToOperationalIso(params.dateFrom, -1),
      timeZone,
    ).start;
    const padEnd = operationalDayBounds(
      addDaysToOperationalIso(params.dateTo, 1),
      timeZone,
    ).end;

    const candidateJobs = await this.prisma.scheduledJob.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        status: { notIn: SKIP_BACKFILL_JOB },
        scheduledStartDateTime: { gte: padStart, lte: padEnd },
        ...(params.scheduleAreaId ? { scheduleAreaId: params.scheduleAreaId } : {}),
        ...(params.serviceUserId ? { serviceUserId: params.serviceUserId } : {}),
        ...(params.locationId ? scheduledJobLocationScope(params.locationId) : {}),
      },
      take: params.candidateLimit,
      orderBy: { scheduledStartDateTime: 'asc' },
      select: {
        id: true,
        scheduledStartDateTime: true,
        visits: {
          where: { deletedAt: null, isActive: true },
          orderBy: { scheduledStartDateTime: 'asc' },
          take: 1,
          select: { scheduledStartDateTime: true },
        },
      },
    });

    const jobsInPeriod = candidateJobs.filter((job) => {
      const plannedStart =
        job.visits[0]?.scheduledStartDateTime ?? job.scheduledStartDateTime;
      const day = plannedOperationalDayKey(plannedStart, timeZone);
      return day >= params.dateFrom && day <= params.dateTo;
    });
    if (jobsInPeriod.length === 0) return;

    const existing = await this.prisma.ecmVisitEvaluation.findMany({
      where: { scheduledJobId: { in: jobsInPeriod.map((j) => j.id) } },
      select: { scheduledJobId: true },
    });
    const haveEval = new Set(existing.map((e) => e.scheduledJobId));
    const missingIds = jobsInPeriod
      .filter((j) => !haveEval.has(j.id))
      .map((j) => j.id)
      .slice(0, params.evaluateBudget);

    await this.evaluateJobsInChunks(missingIds, params.now);
  }

  private async evaluateJobsInChunks(
    jobIds: string[],
    now: Date,
    chunkSize = 8,
  ): Promise<void> {
    const unique = [...new Set(jobIds)];
    for (let i = 0; i < unique.length; i += chunkSize) {
      const chunk = unique.slice(i, i + chunkSize);
      await Promise.all(
        chunk.map((jobId) => this.evaluation.evaluateJobSafe(jobId, { now })),
      );
    }
  }

  /** Saved evaluation no longer matches the job (live dashboard re-evaluates these). */
  private isStaleEvaluation(
    ev: Pick<
      LiveRowEvaluation,
      | 'actualCheckInAt'
      | 'actualCheckOutAt'
      | 'plannedStartDateTime'
      | 'missedClassification'
      | 'lifecycleStatus'
    >,
    jobStatus: ScheduledJobStatus,
    now: Date,
  ): boolean {
    const evalCompleted = this.isCompletedEvaluation(ev);

    // Not delivered (D1) may have no check-in or check-out at all (unable to start before
    // clock-in): it is stale only until the evaluation records it as closed.
    if (jobStatus === ScheduledJobStatus.NOT_DELIVERED) {
      return ev.lifecycleStatus !== EcmLifecycleStatus.COMPLETED_WITH_EXCEPTION;
    }
    if (
      jobStatus === ScheduledJobStatus.COMPLETED &&
      (!ev.actualCheckOutAt || !evalCompleted)
    ) {
      return true;
    }
    if (jobStatus === ScheduledJobStatus.IN_PROGRESS && evalCompleted) {
      return true;
    }
    if (
      jobStatus === ScheduledJobStatus.MISSED &&
      ev.missedClassification === EcmMissedClassification.NONE
    ) {
      return true;
    }
    return (
      !ev.actualCheckInAt &&
      ev.plannedStartDateTime.getTime() < now.getTime() &&
      (ev.missedClassification === EcmMissedClassification.NONE ||
        ev.missedClassification === EcmMissedClassification.POTENTIAL_MISSED)
    );
  }

  /**
   * Visits for one service user or one employee over a date range, in the live-dashboard
   * row shape. Missing or stale evaluations are classified on the fly and not saved, so
   * opening a visits tab never raises ECM exceptions or office alerts.
   */
  /**
   * ECM table rows for these jobs (saved or freshly previewed evaluations, with visit refs and check-in
   * details). `dayFilter` keeps only visits on those operational days (the padded day-range query).
   */
  private async rowsForJobs(
    jobs: LiveRowJob[],
    ctx: {
      now: Date;
      operationalToday: string;
      windows: { startingSoonMinutes: number; dueNowWindowMinutes: number };
    },
    dayFilter?: { dateFrom: string; dateTo: string },
  ): Promise<EcmLiveVisitRow[]> {
    const evaluationByJob = await this.evaluationsForJobs(jobs, ctx.now);
    const entries = jobs.flatMap((job) => {
      const ev = evaluationByJob.get(job.id);
      if (!ev) return [];
      if (!dayFilter) return [{ job, ev }];
      const day = formatScheduleDate(ev.localVisitDate);
      return day >= dayFilter.dateFrom && day <= dayFilter.dateTo ? [{ job, ev }] : [];
    });
    return this.rowsForEntries(entries, ctx);
  }

  /**
   * Saved evaluation per job, or a fresh preview (not saved) where it is missing or stale.
   * A job whose preview fails keeps its saved row, or is left out when it has none.
   */
  private async evaluationsForJobs(
    jobs: Array<{ id: string; status: ScheduledJobStatus }>,
    now: Date,
  ): Promise<Map<string, LiveRowEvaluation>> {
    const jobIds = jobs.map((job) => job.id);
    const saved = await this.prisma.ecmVisitEvaluation.findMany({
      where: { scheduledJobId: { in: jobIds } },
    });
    const evaluationByJob = new Map<string, LiveRowEvaluation>();
    for (const ev of saved) evaluationByJob.set(ev.scheduledJobId, ev);
    const toPreview = jobs
      .filter((job) => {
        const ev = evaluationByJob.get(job.id);
        return !ev || this.isStaleEvaluation(ev, job.status, now);
      })
      .map((job) => job.id);
    for (let i = 0; i < toPreview.length; i += 8) {
      await Promise.all(
        toPreview.slice(i, i + 8).map(async (jobId) => {
          try {
            const data = await this.evaluation.previewJob(jobId, { now });
            evaluationByJob.set(jobId, previewToEvaluation(data));
          } catch {
            // Keep the saved row (if any); the visit is still listed from it.
          }
        }),
      );
    }
    return evaluationByJob;
  }

  /** Table rows (visit refs, check-in details) for jobs paired with their evaluations. */
  private async rowsForEntries(
    entries: Array<{ job: LiveRowJob; ev: LiveRowEvaluation }>,
    ctx: {
      now: Date;
      operationalToday: string;
      windows: { startingSoonMinutes: number; dueNowWindowMinutes: number };
    },
  ): Promise<EcmLiveVisitRow[]> {
    const { now, operationalToday, windows } = ctx;
    const entryJobIds = entries.map((e) => e.job.id);
    const [
      visitRefs,
      lockedVisitJobIds,
      mockedVisitJobIds,
      checkInRequestJobIds,
      methodByJob,
    ] = await Promise.all([
      loadVisitRefsByScheduledVisitIds(
        this.prisma,
        entries
          .map((e) => e.ev.scheduledVisitId)
          .filter((id): id is string => Boolean(id)),
      ),
      this.lockedVisitJobIds(entryJobIds),
      this.mockedVisitJobIds(entryJobIds),
      this.pendingCheckInGrantJobIds(entryJobIds),
      loadCheckInMethodsByJobIds(this.prisma, entryJobIds),
    ]);
    const rowCtx = {
      now,
      soonMs: windows.startingSoonMinutes * 60_000,
      dueWindowMs: windows.dueNowWindowMinutes * 60_000,
      operationalToday,
      visitRefs,
    };
    const rows = entries.map(({ job, ev }) =>
      this.withCheckInMethod(
        this.withCheckInMethodRequest(
          this.withMockLocation(
            this.withLeftVisitArea(
              this.toLiveRow(ev, job, rowCtx),
              lockedVisitJobIds,
            ),
            mockedVisitJobIds,
          ),
          checkInRequestJobIds,
        ),
        methodByJob,
      ),
    );
    return rows;
  }

  async getVisitsTable(query: EcmVisitsTableQueryDto, actor: RequestUser) {
    if (!query.serviceUserId && !query.employeeId) {
      throw new BadRequestException('serviceUserId or employeeId is required');
    }
    const scope = this.orgScope.fromRequestUser(actor);
    if (query.serviceUserId) {
      await this.orgScope.assertServiceUserInScope(scope, query.serviceUserId);
    }
    if (query.employeeId) {
      await this.orgScope.assertEmployeeInScope(scope, query.employeeId);
    }

    const timeZone = await this.orgSettings.getOperationalTimezone();
    const { dateFrom, dateTo } = resolveLiveDateRange(
      { dateFrom: query.dateFrom, dateTo: query.dateTo },
      timeZone,
    );
    const now = new Date();
    const operationalToday = operationalTodayIso(now, timeZone);
    const windows = await this.thresholdLookups.getDashboardWindows();
    const padStart = operationalDayBounds(
      addDaysToOperationalIso(dateFrom, -1),
      timeZone,
    ).start;
    const padEnd = operationalDayBounds(
      addDaysToOperationalIso(dateTo, 1),
      timeZone,
    ).end;
    const jobScope = this.orgScope.scheduledJobScopeWhere(scope);

    const jobs = await this.prisma.scheduledJob.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        scheduledStartDateTime: { gte: padStart, lte: padEnd },
        ...(query.serviceUserId ? { serviceUserId: query.serviceUserId } : {}),
        ...(query.employeeId
          ? {
              allocations: {
                some: {
                  employeeId: query.employeeId,
                  deletedAt: null,
                  isActive: true,
                  unallocatedAt: null,
                },
              },
            }
          : {}),
        ...(jobScope ? { AND: [jobScope] } : {}),
      },
      orderBy: { scheduledStartDateTime: 'asc' },
      take: VISITS_TABLE_MAX_JOBS,
      select: EVAL_INCLUDE.scheduledJob.select,
    });
    const rows = await this.rowsForJobs(
      jobs,
      { now, operationalToday, windows },
      { dateFrom, dateTo },
    );

    return {
      message: 'ECM visits',
      data: {
        dateFrom,
        dateTo,
        operationalTimezone: timeZone,
        rows,
        truncated: jobs.length === VISITS_TABLE_MAX_JOBS,
      },
    };
  }

  /**
   * Timesheets page (T-1): visits of every employee at the chosen branches over a period, in one
   * request. Cards and per-employee counts cover the whole period; only the requested page gets
   * full table rows. A visit with two carers is listed once and counted for each of them.
   * Employees are the ones the Employees list shows for the same branches (including new starters
   * not yet on a branch whom that office added).
   */
  async getTimesheet(query: EcmTimesheetQueryDto, actor: RequestUser) {
    const scope = this.orgScope.fromRequestUser(actor);
    const timeZone = await this.orgSettings.getOperationalTimezone();
    const { dateFrom, dateTo } = resolveLiveDateRange(
      { dateFrom: query.dateFrom, dateTo: query.dateTo },
      timeZone,
    );
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 500);
    const page = Math.max(query.page ?? 1, 1);
    const card: TimesheetCard = query.card ?? 'all';
    const empty = {
      message: 'Timesheet visits',
      data: {
        dateFrom,
        dateTo,
        operationalTimezone: timeZone,
        rows: [] as EcmLiveVisitRow[],
        total: 0,
        page,
        limit,
        counts: emptyTimesheetCounts(),
        visitCountsByEmployee: {} as Record<string, number>,
        truncated: false,
      },
    };

    const locationIds = this.orgScope.resolveListLocationIds(scope, undefined, query.locationIds);
    if (locationIds && locationIds.length === 0) return empty;
    if (query.employeeId) await this.orgScope.assertEmployeeInScope(scope, query.employeeId);
    const { listWhere: employeeWhere, isEmpty } = await buildEmployeeListWhere(
      this.prisma,
      { locationIds },
      locationIds?.length
        ? { unassignedStaffCreatorIds: await this.orgScope.unassignedStaffCreatorIds(locationIds, actor.id) }
        : {},
    );
    if (isEmpty) return empty;

    const now = new Date();
    const operationalToday = operationalTodayIso(now, timeZone);
    const allocationWhere: Prisma.JobAllocationWhereInput = {
      deletedAt: null,
      isActive: true,
      unallocatedAt: null,
      employee: employeeWhere,
    };
    const jobScope = this.orgScope.scheduledJobScopeWhere(scope);
    const jobs = await this.prisma.scheduledJob.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        scheduledStartDateTime: {
          gte: operationalDayBounds(addDaysToOperationalIso(dateFrom, -1), timeZone).start,
          lte: operationalDayBounds(addDaysToOperationalIso(dateTo, 1), timeZone).end,
        },
        allocations: { some: allocationWhere },
        ...(jobScope ? { AND: [jobScope] } : {}),
      },
      orderBy: { scheduledStartDateTime: 'asc' },
      take: TIMESHEET_MAX_JOBS,
      select: {
        id: true,
        status: true,
        allocations: { where: allocationWhere, select: { employeeId: true } },
      },
    });
    const evaluationByJob = await this.evaluationsForJobs(jobs, now);

    const counts = emptyTimesheetCounts();
    const visitCountsByEmployee: Record<string, number> = {};
    const listed: Array<{ jobId: string; ev: LiveRowEvaluation }> = [];
    for (const job of jobs) {
      const ev = evaluationByJob.get(job.id);
      if (!ev) continue;
      const day = formatScheduleDate(ev.localVisitDate);
      if (day < dateFrom || day > dateTo) continue;
      const employeeIds = [...new Set(job.allocations.map((a) => a.employeeId))];
      for (const id of employeeIds) visitCountsByEmployee[id] = (visitCountsByEmployee[id] ?? 0) + 1;
      if (query.employeeId && !employeeIds.includes(query.employeeId)) continue;
      const item = { bucket: timesheetBucket(ev, now), isToday: day === operationalToday };
      counts.all += 1;
      counts[item.bucket] += 1;
      if (item.isToday) counts.today += 1;
      if (matchesTimesheetCard(item, card)) listed.push({ jobId: job.id, ev });
    }
    // Latest first.
    listed.sort(
      (a, b) =>
        b.ev.plannedStartDateTime.getTime() - a.ev.plannedStartDateTime.getTime() ||
        a.jobId.localeCompare(b.jobId),
    );
    const pageItems = listed.slice((page - 1) * limit, page * limit);
    const fullJobs = pageItems.length
      ? await this.prisma.scheduledJob.findMany({
          where: { id: { in: pageItems.map((p) => p.jobId) } },
          select: EVAL_INCLUDE.scheduledJob.select,
        })
      : [];
    const jobById = new Map(fullJobs.map((job) => [job.id, job]));
    const rows = await this.rowsForEntries(
      pageItems.flatMap(({ jobId, ev }) => {
        const job = jobById.get(jobId);
        return job ? [{ job, ev }] : [];
      }),
      { now, operationalToday, windows: await this.thresholdLookups.getDashboardWindows() },
    );

    return {
      message: 'Timesheet visits',
      data: {
        ...empty.data,
        rows,
        total: listed.length,
        counts,
        visitCountsByEmployee,
        truncated: jobs.length === TIMESHEET_MAX_JOBS,
      },
    };
  }

  /**
   * SU Visits tab (2 Dec 2026): where for one service user's visits in a period (all time when no dates),
   * in the viewer's scope. Period = whole operational days in the organisation timezone.
   */
  private async suVisitsWhere(
    query: { serviceUserId: string; dateFrom?: string; dateTo?: string },
    actor: RequestUser,
  ): Promise<{ where: Prisma.ScheduledJobWhereInput; timeZone: string }> {
    const scope = this.orgScope.fromRequestUser(actor);
    await this.orgScope.assertServiceUserInScope(scope, query.serviceUserId);
    const timeZone = await this.orgSettings.getOperationalTimezone();
    const jobScope = this.orgScope.scheduledJobScopeWhere(scope);
    const from = query.dateFrom ? operationalDayBounds(query.dateFrom.slice(0, 10), timeZone).start : null;
    const to = query.dateTo ? operationalDayBounds(query.dateTo.slice(0, 10), timeZone).end : null;
    const where: Prisma.ScheduledJobWhereInput = {
      deletedAt: null,
      isActive: true,
      serviceUserId: query.serviceUserId,
      ...(from || to
        ? { scheduledStartDateTime: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } }
        : {}),
      ...(jobScope ? { AND: [jobScope] } : {}),
    };
    return { where, timeZone };
  }

  /** SU Visits tab counts: All, Completed, Upcoming, In progress, Past (see su-visit-buckets.util). */
  async getServiceUserVisitCounts(
    query: { serviceUserId: string; dateFrom?: string; dateTo?: string },
    actor: RequestUser,
  ) {
    const { where } = await this.suVisitsWhere(query, actor);
    const now = new Date();
    const counts = await Promise.all(
      SU_VISIT_BUCKET_KEYS.map((bucket) =>
        this.prisma.scheduledJob.count({ where: { AND: [where, suVisitBucketWhere(bucket, now)] } }),
      ),
    );
    return {
      message: 'Service user visit counts',
      data: Object.fromEntries(SU_VISIT_BUCKET_KEYS.map((k, i) => [k, counts[i]])) as Record<
        SuVisitBucketKey,
        number
      >,
    };
  }

  /** SU Visits tab table: one page of ECM rows, newest first, optionally one group only. */
  async getServiceUserVisitPage(
    query: {
      serviceUserId: string;
      dateFrom?: string;
      dateTo?: string;
      bucket?: SuVisitBucketKey;
      page?: number;
      limit?: number;
    },
    actor: RequestUser,
  ) {
    const { where, timeZone } = await this.suVisitsWhere(query, actor);
    const now = new Date();
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 100);
    const page = Math.max(query.page ?? 1, 1);
    const fullWhere: Prisma.ScheduledJobWhereInput = {
      AND: [where, suVisitBucketWhere(query.bucket ?? 'all', now)],
    };
    const [total, jobs] = await Promise.all([
      this.prisma.scheduledJob.count({ where: fullWhere }),
      this.prisma.scheduledJob.findMany({
        where: fullWhere,
        orderBy: [{ scheduledStartDateTime: 'desc' }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
        select: EVAL_INCLUDE.scheduledJob.select,
      }),
    ]);
    const windows = await this.thresholdLookups.getDashboardWindows();
    const rows = await this.rowsForJobs(jobs, {
      now,
      operationalToday: operationalTodayIso(now, timeZone),
      windows,
    });
    return {
      message: 'Service user visits',
      data: { rows, total, page, limit, operationalTimezone: timeZone },
    };
  }

  /** One ECM table row from a saved (or previewed) evaluation and its scheduled job. */
  private toLiveRow(
    ev: LiveRowEvaluation,
    job: LiveRowJob,
    ctx: {
      now: Date;
      soonMs: number;
      dueWindowMs: number;
      operationalToday: string;
      visitRefs: Map<string, string>;
    },
  ): EcmLiveVisitRow {
    const su = job.serviceUser;
    const name =
      su.preferredName?.trim() ||
      [su.firstName, su.lastName].filter(Boolean).join(' ').trim() ||
      'Service user';

    const visitOperationalDay = formatScheduleDate(ev.localVisitDate);
    const buckets = this.classifyBuckets(
      { ...ev, scheduledJob: { status: job.status } },
      ctx.now,
      ctx.soonMs,
      ctx.dueWindowMs,
      visitOperationalDay === ctx.operationalToday,
    );
    const primaryVisit = job.visits?.[0];
    const slotFromPlan =
      primaryVisit?.visitPlanSlot?.medicationRoundCode ??
      primaryVisit?.visitPlanSlot?.slotCode ??
      null;
    const slotLabel =
      primaryVisit?.visitName?.trim() ||
      (slotFromPlan
        ? slotFromPlan
            .replace(/_/g, ' ')
            .toLowerCase()
            .replace(/\b\w/g, (c) => c.toUpperCase())
        : null) ||
      this.slotLabelFromJobName(job.jobName);

    const arrivals = computeCarerArrivals({
      allocations: job.allocations.map((a) => ({
        employeeId: a.employee.id,
        scheduledStartDateTime: a.scheduledStartDateTime,
        actualStartDateTime: a.actualStartDateTime,
        actualEndDateTime: a.actualEndDateTime,
      })),
      events: job.attendanceEvents,
      visitPlannedStart: ev.plannedStartDateTime,
      lateArrivalToleranceMinutes: ev.lateArrivalToleranceMinutes,
      visitCompleted: COMPLETED_LIFECYCLES.has(ev.lifecycleStatus),
      visitMissed: ev.missedClassification === EcmMissedClassification.CONFIRMED_MISSED,
      now: ctx.now,
    });
    const carers: EcmLiveVisitCarer[] = job.allocations.map((a) => {
      const carerName = [
        a.employee.personalDetail?.firstName,
        a.employee.personalDetail?.lastName,
      ]
        .filter(Boolean)
        .join(' ')
        .trim();
      return {
        employeeId: a.employee.id,
        name: carerName || a.employee.id,
        isLeadCarer: a.isLeadCarer,
        ...carerArrivalFields(arrivals.get(a.employee.id)),
      };
    });

    return {
      scheduledJobId: ev.scheduledJobId,
      scheduledVisitId: ev.scheduledVisitId,
      visitRef: ev.scheduledVisitId
        ? (ctx.visitRefs.get(ev.scheduledVisitId) ?? null)
        : null,
      jobName: job.jobName,
      slotLabel,
      serviceUserId: job.serviceUserId,
      serviceUserName: name,
      carers,
      address: job.address ?? null,
      postcode: job.postcode ?? null,
      plannedStartDateTime: ev.plannedStartDateTime.toISOString(),
      plannedEndDateTime: ev.plannedEndDateTime?.toISOString() ?? null,
      actualCheckInAt: ev.actualCheckInAt?.toISOString() ?? null,
      actualCheckOutAt: ev.actualCheckOutAt?.toISOString() ?? null,
      plannedDurationMinutes: ev.plannedDurationMinutes ?? null,
      actualDurationMinutes: ev.actualDurationMinutes ?? null,
      jobStatus: job.status,
      lifecycleStatus: ev.lifecycleStatus,
      arrivalClassification: ev.arrivalClassification,
      departureClassification: ev.departureClassification,
      durationClassification: ev.durationClassification,
      missedClassification: ev.missedClassification,
      confidence: ev.confidence,
      criticality: ev.criticality,
      startVarianceMinutes: ev.startVarianceMinutes,
      endVarianceMinutes: ev.endVarianceMinutes,
      durationVarianceMinutes: ev.durationVarianceMinutes,
      appliedSettingsLevel: ev.appliedSettingsLevel,
      operationalExceptionCodes: ev.operationalExceptionCodes,
      buckets,
    };
  }

  /** Public guard for ECM nested routes (history/audit/notifications). */
  async assertJobAccessible(actor: RequestUser, scheduledJobId: string): Promise<void> {
    await this.orgScope.assertScheduledJobInScope(
      this.orgScope.fromRequestUser(actor),
      scheduledJobId,
    );
  }

  async getVisitDetail(
    scheduledJobId: string,
    opts?: { refresh?: boolean },
    actor?: RequestUser,
  ) {
    if (actor) {
      await this.assertJobAccessible(actor, scheduledJobId);
    }
    if (opts?.refresh !== false) {
      await this.evaluation.evaluateJobSafe(scheduledJobId);
    }

    const evaluation = await this.prisma.ecmVisitEvaluation.findUnique({
      where: { scheduledJobId },
    });

    const job = await this.prisma.scheduledJob.findFirst({
      where: { id: scheduledJobId, deletedAt: null },
      include: {
        serviceUser: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            preferredName: true,
          },
        },
        visits: {
          where: { deletedAt: null, isActive: true },
          orderBy: { scheduledStartDateTime: 'asc' },
          take: 1,
          include: {
            visitPlanSlot: {
              select: {
                id: true,
                timeCritical: true,
                timeToleranceMinutes: true,
                slotKind: true,
              },
            },
          },
        },
        allocations: {
          where: { deletedAt: null, isActive: true, unallocatedAt: null },
          select: {
            id: true,
            employeeId: true,
            isLeadCarer: true,
            status: true,
            scheduledStartDateTime: true,
            scheduledEndDateTime: true,
            actualStartDateTime: true,
            actualEndDateTime: true,
            employee: {
              select: {
                id: true,
                personalDetail: {
                  select: { firstName: true, lastName: true },
                },
              },
            },
          },
        },
        attendanceEvents: {
          // Current delivery only (JRY-183): a reset's superseded clock events stay in the visit history.
          where: { supersededByResetId: null },
          orderBy: { occurredAt: 'asc' },
          select: {
            id: true,
            eventType: true,
            verificationMethod: true,
            occurredAt: true,
            deviceCapturedAt: true,
            latitude: true,
            longitude: true,
            accuracyMeters: true,
            isMockLocation: true,
            outsideGeofence: true,
            outsideGeofenceReason: true,
            distanceMeters: true,
            identityConfirmed: true,
            employeeId: true,
            clientEventId: true,
            createdAt: true,
          },
        },
      },
    });

    if (!job) {
      throw new NotFoundException(`Scheduled job ${scheduledJobId} not found`);
    }

    if (!evaluation) {
      // Evaluate once more synchronously so detail always has ECM payload when possible.
      const result = await this.evaluation.evaluateJob(scheduledJobId);
      return this.shapeDetailWithHistory(job, result.evaluation, result.timing.timingSummary);
    }

    const timingSummary = [
      evaluation.arrivalClassification,
      evaluation.durationClassification,
      evaluation.departureClassification,
    ]
      .filter((c) => c !== 'NOT_ASSESSED' && c !== 'ON_TIME')
      .join('; ') || 'On time / not assessed';

    return this.shapeDetailWithHistory(job, evaluation, timingSummary);
  }

  private async shapeDetailWithHistory(
    job: Parameters<EcmVisitsService['shapeDetail']>[0],
    evaluation: Parameters<EcmVisitsService['shapeDetail']>[1],
    timingSummary: string,
  ) {
    const visitId = job.visits[0]?.id;
    const [visitRefs, historyAndGrants] = await Promise.all([
      visitId
        ? loadVisitRefsByScheduledVisitIds(this.prisma, [visitId])
        : Promise.resolve(new Map<string, string>()),
      (async () => {
        try {
          const [history, checkInMethodGrants] = await Promise.all([
            this.scheduleVersions.listForJob(job.id),
            this.checkInMethodGrants.listForJob(job.id),
          ]);
          return { history: history.data, checkInMethodGrants };
        } catch {
          const checkInMethodGrants = await this.checkInMethodGrants.listForJob(job.id);
          return { history: undefined, checkInMethodGrants };
        }
      })(),
    ]);
    const shaped = this.shapeDetail(job, evaluation, timingSummary, {
      attendanceTrust: await this.attendanceTrustForDetail(job.id, evaluation.confidence),
      visitRef: visitId ? visitRefs.get(visitId) ?? null : null,
    });
    return this.withVisitDetailGrants(
      shaped,
      historyAndGrants.checkInMethodGrants,
      historyAndGrants.history,
    );
  }

  private withVisitDetailGrants(
    shaped: ReturnType<EcmVisitsService['shapeDetail']>,
    checkInMethodGrants: Awaited<ReturnType<VisitCheckInMethodGrantService['listForJob']>>,
    scheduleHistory?: unknown,
  ) {
    return {
      ...shaped,
      data: {
        ...shaped.data,
        ...(scheduleHistory ? { scheduleHistory } : {}),
        checkInMethodGrants,
        ecm: {
          ...shaped.data.ecm,
          operationalExceptionCodes: this.overlayCheckInMethodRequestCodes(
            shaped.data.ecm.operationalExceptionCodes,
            checkInMethodGrants,
          ),
        },
      },
    };
  }

  private overlayCheckInMethodRequestCodes(
    codes: string[],
    grants: Array<{ status: string; consumedAt: string | null; expiresAt: string }>,
    now = new Date(),
  ): string[] {
    const open = grants.some(
      (grant) =>
        (grant.status === 'PENDING' || grant.status === 'AUTHORISED') &&
        !grant.consumedAt &&
        new Date(grant.expiresAt).getTime() > now.getTime(),
    );
    if (!open || codes.includes('OUTSIDE_AREA_CHECK_IN_REQUEST')) return codes;
    return ['OUTSIDE_AREA_CHECK_IN_REQUEST', ...codes];
  }

  private shapeDetail(
    job: {
      id: string;
      jobName: string;
      status: ScheduledJobStatus;
      serviceUserId: string;
      scheduledStartDateTime: Date;
      scheduledEndDateTime: Date | null;
      requiredCarers: number;
      address: string | null;
      postcode: string | null;
      /** Carer-app check-in records live here (method, NFC tag name). */
      metadata?: unknown;
      serviceUser: {
        id: string;
        firstName: string | null;
        lastName: string | null;
        preferredName: string | null;
      };
      visits: Array<{
        id: string;
        status: string;
        actualStartDateTime: Date | null;
        actualEndDateTime: Date | null;
        visitPlanSlot: {
          id: string;
          timeCritical: boolean;
          timeToleranceMinutes: number;
          slotKind: string;
        } | null;
      }>;
      allocations: Array<{
        id: string;
        employeeId: string;
        isLeadCarer: boolean;
        status: string;
        scheduledStartDateTime: Date | null;
        scheduledEndDateTime: Date | null;
        actualStartDateTime: Date | null;
        actualEndDateTime: Date | null;
        employee: {
          id: string;
          personalDetail: { firstName: string | null; lastName: string | null } | null;
        };
      }>;
      attendanceEvents: Array<{
        id: string;
        eventType: VisitAttendanceEventType;
        verificationMethod: string;
        occurredAt: Date;
        deviceCapturedAt: Date | null;
        latitude: unknown;
        longitude: unknown;
        accuracyMeters: unknown;
        isMockLocation: boolean;
        outsideGeofence: boolean;
        outsideGeofenceReason: string | null;
        distanceMeters: number | null;
        identityConfirmed: boolean;
        employeeId: string;
        clientEventId: string | null;
        createdAt: Date;
      }>;
    },
    evaluation: {
      id: string;
      plannedStartDateTime: Date;
      plannedEndDateTime: Date | null;
      plannedDurationMinutes: number | null;
      earliestPermittedStart: Date | null;
      latestPermittedStart: Date | null;
      actualCheckInAt: Date | null;
      actualCheckOutAt: Date | null;
      actualDurationMinutes: number | null;
      startVarianceMinutes: number | null;
      endVarianceMinutes: number | null;
      durationVarianceMinutes: number | null;
      arrivalClassification: string;
      departureClassification: string;
      durationClassification: string;
      lifecycleStatus: string;
      missedClassification: string;
      confidence: string;
      criticality: string;
      operationalExceptionCodes: string[];
      appliedSettingsLevel: string;
      lateArrivalToleranceMinutes: number;
      veryLateThresholdMinutes: number;
      shortVisitToleranceMinutes: number;
      longVisitToleranceMinutes: number;
      excessiveOverrunMinutes: number;
      missedVisitThresholdMinutes: number;
      geofenceRadiusMeters: number | null;
      thresholdRuleVersion: string | null;
      localVisitDate: Date;
      timezone: string;
      evaluatedAt: Date;
      requiredCarers: number;
    },
    timingSummary: string,
    opts?: {
      visitRef?: string | null;
      /** RC2 / A8: built by the caller (needs the database). */
      attendanceTrust?: AttendanceTrust | null;
    },
  ) {
    const su = job.serviceUser;
    const serviceUserName =
      su.preferredName?.trim() ||
      [su.firstName, su.lastName].filter(Boolean).join(' ').trim() ||
      'Service user';

    const arrivals = computeCarerArrivals({
      allocations: job.allocations,
      events: job.attendanceEvents,
      visitPlannedStart: evaluation.plannedStartDateTime,
      lateArrivalToleranceMinutes: evaluation.lateArrivalToleranceMinutes,
      visitCompleted: COMPLETED_LIFECYCLES.has(
        evaluation.lifecycleStatus as EcmLifecycleStatus,
      ),
      visitMissed:
        evaluation.missedClassification === EcmMissedClassification.CONFIRMED_MISSED,
      now: new Date(),
    });

    return {
      data: {
        scheduledJobId: job.id,
        jobName: job.jobName,
        jobStatus: job.status,
        serviceUser: {
          id: job.serviceUserId,
          name: serviceUserName,
        },
        location: {
          address: job.address,
          postcode: job.postcode,
        },
        allocatedCarers: job.allocations.map((a) => ({
          allocationId: a.id,
          employeeId: a.employeeId,
          isLeadCarer: a.isLeadCarer,
          status: a.status,
          name: [a.employee.personalDetail?.firstName, a.employee.personalDetail?.lastName]
            .filter(Boolean)
            .join(' ')
            .trim(),
          plannedEndDateTime: arrivals.has(a.employeeId)
            ? (a.scheduledEndDateTime ?? evaluation.plannedEndDateTime)?.toISOString() ?? null
            : undefined,
          ...carerArrivalFields(arrivals.get(a.employeeId)),
        })),
        visit: job.visits[0]
          ? {
              id: job.visits[0].id,
              status: job.visits[0].status,
              actualStartDateTime: job.visits[0].actualStartDateTime?.toISOString() ?? null,
              actualEndDateTime: job.visits[0].actualEndDateTime?.toISOString() ?? null,
              visitRef: opts?.visitRef?.trim() || null,
              visitPlanSlot: job.visits[0].visitPlanSlot,
            }
          : null,
        ecm: {
          evaluationId: evaluation.id,
          lifecycleStatus: evaluation.lifecycleStatus,
          criticality: evaluation.criticality,
          confidence: evaluation.confidence,
          // RC2 / A8: the confidence in words ("Location not trusted: mock location detected"),
          // with how the visit was clocked in and whether the office authorised it.
          attendanceTrust: opts?.attendanceTrust ?? null,
          missedClassification: evaluation.missedClassification,
          operationalExceptionCodes: this.detailExceptionCodes(
            evaluation.operationalExceptionCodes,
            job.attendanceEvents,
          ),
          planned: {
            start: evaluation.plannedStartDateTime.toISOString(),
            end: evaluation.plannedEndDateTime?.toISOString() ?? null,
            durationMinutes: evaluation.plannedDurationMinutes,
            earliestPermittedStart: evaluation.earliestPermittedStart?.toISOString() ?? null,
            latestPermittedStart: evaluation.latestPermittedStart?.toISOString() ?? null,
            localVisitDate: evaluation.localVisitDate.toISOString().slice(0, 10),
            timezone: evaluation.timezone,
            requiredCarers: evaluation.requiredCarers,
          },
          actual: {
            checkInAt: evaluation.actualCheckInAt?.toISOString() ?? null,
            checkOutAt: evaluation.actualCheckOutAt?.toISOString() ?? null,
            durationMinutes: evaluation.actualDurationMinutes,
          },
          timing: {
            startVarianceMinutes: evaluation.startVarianceMinutes,
            endVarianceMinutes: evaluation.endVarianceMinutes,
            durationVarianceMinutes: evaluation.durationVarianceMinutes,
            arrivalClassification: evaluation.arrivalClassification,
            departureClassification: evaluation.departureClassification,
            durationClassification: evaluation.durationClassification,
            summary: timingSummary,
          },
          appliedSettings: {
            level: evaluation.appliedSettingsLevel,
            thresholdRuleVersion: evaluation.thresholdRuleVersion,
            lateArrivalToleranceMinutes: evaluation.lateArrivalToleranceMinutes,
            veryLateThresholdMinutes: evaluation.veryLateThresholdMinutes,
            shortVisitToleranceMinutes: evaluation.shortVisitToleranceMinutes,
            longVisitToleranceMinutes: evaluation.longVisitToleranceMinutes,
            excessiveOverrunMinutes: evaluation.excessiveOverrunMinutes,
            missedVisitThresholdMinutes: evaluation.missedVisitThresholdMinutes,
            geofenceRadiusMeters: evaluation.geofenceRadiusMeters,
          },
          evaluatedAt: evaluation.evaluatedAt.toISOString(),
        },
        attendanceEvents: job.attendanceEvents.map((e) => {
          const appCheckIn =
            e.eventType === 'CHECK_IN' ? carerAppCheckIn(job.metadata, e.employeeId) : null;
          return {
          id: e.id,
          eventType: e.eventType,
          verificationMethod: e.verificationMethod,
          methodLabel: attendanceEventMethodLabel({
            verificationMethod: e.verificationMethod,
            appCheckInMethod: appCheckIn?.method,
            nfcTagLabel: appCheckIn?.nfcTagLabel,
          }),
          occurredAt: e.occurredAt.toISOString(),
          deviceCapturedAt: e.deviceCapturedAt?.toISOString() ?? null,
          // When the server received it; well after occurredAt means an offline clock-in/out.
          receivedAt: e.createdAt.toISOString(),
          syncedLate: isSyncedLate(e.occurredAt, e.createdAt),
          latitude: e.latitude != null ? Number(e.latitude) : null,
          longitude: e.longitude != null ? Number(e.longitude) : null,
          accuracyMeters: e.accuracyMeters != null ? Number(e.accuracyMeters) : null,
          isMockLocation: e.isMockLocation,
          outsideGeofence: e.outsideGeofence,
          outsideGeofenceReason: e.outsideGeofenceReason,
          distanceMeters: e.distanceMeters,
          identityConfirmed: e.identityConfirmed,
          employeeId: e.employeeId,
          clientEventId: e.clientEventId,
          createdAt: e.createdAt.toISOString(),
          };
        }),
      },
    };
  }

  /** Prefer left side of "Morning — Name" job titles when visit-plan slot is missing. */
  private slotLabelFromJobName(jobName: string | null | undefined): string | null {
    const raw = (jobName ?? '').trim();
    if (!raw) return null;
    const sep = ' — ';
    const idx = raw.indexOf(sep);
    if (idx > 0) {
      const left = raw.slice(0, idx).trim();
      if (left) return left;
    }
    return null;
  }

  private isCompletedEvaluation(ev: {
    actualCheckOutAt: Date | null;
    lifecycleStatus: EcmLifecycleStatus;
  }): boolean {
    return Boolean(ev.actualCheckOutAt) || COMPLETED_LIFECYCLES.has(ev.lifecycleStatus);
  }

  /**
   * Completion punctuality from arrival classification (same basis as daily-ops punctuality).
   * Early counts as on time; late / very late as not on time; NOT_ASSESSED is neither.
   */
  private completionPunctuality(
    arrival: EcmArrivalClassification,
  ): 'onTime' | 'late' | null {
    if (
      arrival === EcmArrivalClassification.ON_TIME ||
      arrival === EcmArrivalClassification.EARLY_ARRIVAL
    ) {
      return 'onTime';
    }
    if (
      arrival === EcmArrivalClassification.LATE_ARRIVAL ||
      arrival === EcmArrivalClassification.VERY_LATE_ARRIVAL
    ) {
      return 'late';
    }
    return null;
  }

  private buildSummary(
    rows: EcmLiveVisitRow[],
    now: Date,
  ): EcmLiveDashboardSummary {
    let completed = 0;
    let completedOnTime = 0;
    let completedLate = 0;
    let outstanding = 0;
    let inProgress = 0;
    let potentialMissed = 0;
    let confirmedMissed = 0;
    let notDelivered = 0;
    let missingCheckout = 0;
    let missingCheckIn = 0;

    for (const row of rows) {
      if (row.buckets.includes('notDelivered')) {
        notDelivered += 1;
        continue;
      }
      const hasIn = Boolean(row.actualCheckInAt);
      const isCompleted = row.buckets.includes('completed');
      const isConfirmedMissed = row.buckets.includes('confirmedMissed');

      if (isCompleted) {
        completed += 1;
        if (row.buckets.includes('completedOnTime')) completedOnTime += 1;
        if (row.buckets.includes('completedLate')) completedLate += 1;
      } else if (!isConfirmedMissed) {
        outstanding += 1;
      }

      if (row.buckets.includes('inProgress')) inProgress += 1;
      if (row.buckets.includes('potentialMissed')) potentialMissed += 1;
      if (isConfirmedMissed) confirmedMissed += 1;
      if (row.buckets.includes('missingCheckout')) missingCheckout += 1;

      const startMs = new Date(row.plannedStartDateTime).getTime();
      if (
        !isCompleted &&
        !isConfirmedMissed &&
        !hasIn &&
        Number.isFinite(startMs) &&
        startMs < now.getTime()
      ) {
        missingCheckIn += 1;
      }
    }

    const assessed = completedOnTime + completedLate;
    return {
      total: rows.length,
      completed,
      completedOnTime,
      completedLate,
      completedOnTimePct:
        assessed > 0 ? Math.round((completedOnTime / assessed) * 1000) / 10 : null,
      outstanding,
      inProgress,
      potentialMissed,
      confirmedMissed,
      notDelivered,
      missingCheckout,
      missingCheckIn,
    };
  }

  private classifyBuckets(
    ev: {
      plannedStartDateTime: Date;
      plannedEndDateTime: Date | null;
      actualCheckInAt: Date | null;
      actualCheckOutAt: Date | null;
      arrivalClassification: EcmArrivalClassification;
      lifecycleStatus: EcmLifecycleStatus;
      missedClassification: EcmMissedClassification;
      operationalExceptionCodes: string[];
      scheduledJob?: { status?: string | null } | null;
    },
    now: Date,
    soonMs: number,
    dueWindowMs: number,
    /** Due now / starting soon only for visits whose operational day is today. */
    includeUrgencyTiles = true,
  ): DashboardBucket[] {
    const buckets: DashboardBucket[] = [];
    // D1: not delivered is over; it is neither completed care nor an open visit.
    if (ev.scheduledJob?.status === ScheduledJobStatus.NOT_DELIVERED) {
      buckets.push('notDelivered');
      return buckets;
    }
    const start = ev.plannedStartDateTime.getTime();
    const hasIn = Boolean(ev.actualCheckInAt);
    const hasOut = Boolean(ev.actualCheckOutAt);
    const completed = this.isCompletedEvaluation(ev);

    if (completed) {
      buckets.push('completed');
      const punctuality = this.completionPunctuality(ev.arrivalClassification);
      if (punctuality === 'onTime') buckets.push('completedOnTime');
      if (punctuality === 'late') buckets.push('completedLate');
      // Finished visits stay out of live ops tiles (due/soon/in-progress/active late).
      // Missed / geofence / manual still surface for completed-with-exception review.
    } else {
      if (
        includeUrgencyTiles &&
        !hasIn &&
        start <= now.getTime() + dueWindowMs &&
        start >= now.getTime() - dueWindowMs &&
        ev.missedClassification === EcmMissedClassification.NONE
      ) {
        buckets.push('dueNow');
      }
      if (
        includeUrgencyTiles &&
        !hasIn &&
        start > now.getTime() &&
        start <= now.getTime() + soonMs
      ) {
        buckets.push('startingSoon');
      }
      if (
        ev.lifecycleStatus === EcmLifecycleStatus.IN_PROGRESS ||
        ev.lifecycleStatus === EcmLifecycleStatus.CHECKED_IN ||
        (hasIn && !hasOut)
      ) {
        buckets.push('inProgress');
      }
      // Open early check-in (beyond earlyArrivalTolerance) — parity with late open tiles.
      if (ev.arrivalClassification === EcmArrivalClassification.EARLY_ARRIVAL) {
        buckets.push('earlyArrival');
      }
      if (ev.arrivalClassification === EcmArrivalClassification.LATE_ARRIVAL) {
        buckets.push('lateArrival');
      }
      if (ev.arrivalClassification === EcmArrivalClassification.VERY_LATE_ARRIVAL) {
        buckets.push('veryLateArrival');
      }
      if (
        hasIn &&
        !hasOut &&
        ev.plannedEndDateTime &&
        ev.plannedEndDateTime.getTime() < now.getTime()
      ) {
        buckets.push('missingCheckout');
      }
    }

    if (ev.missedClassification === EcmMissedClassification.POTENTIAL_MISSED) {
      buckets.push('potentialMissed');
    }
    if (ev.missedClassification === EcmMissedClassification.CONFIRMED_MISSED) {
      buckets.push('confirmedMissed');
    }
    if (ev.operationalExceptionCodes.includes('OUTSIDE_GEOFENCE')) {
      buckets.push('outsideGeofence');
    }
    if (ev.operationalExceptionCodes.includes('MANUAL_ATTENDANCE')) {
      buckets.push('manualAttendance');
    }
    if (ev.operationalExceptionCodes.includes('LEFT_VISIT_AREA')) {
      buckets.push('leftVisitArea');
    }
    return buckets;
  }

  private async pendingCheckInGrantJobIds(jobIds: string[]): Promise<Set<string>> {
    const unique = [...new Set(jobIds.filter(Boolean))];
    if (unique.length === 0) return new Set();
    const grants = await this.prisma.visitCheckInMethodGrant.findMany({
      where: {
        supersededByResetId: null,
        scheduledJobId: { in: unique },
        status: {
          in: [
            VisitCheckInMethodGrantStatus.PENDING,
            VisitCheckInMethodGrantStatus.AUTHORISED,
          ],
        },
        consumedAt: null,
        expiresAt: { gt: new Date() },
      },
      select: { scheduledJobId: true },
    });
    return new Set(grants.map((grant) => grant.scheduledJobId));
  }

  private withCheckInMethod(
    row: EcmLiveVisitRow,
    methodByJob: Map<string, VisitCheckInMethod>,
  ): EcmLiveVisitRow {
    const m = methodByJob.get(row.scheduledJobId);
    return m ? { ...row, checkInMethod: m.code, checkInMethodLabel: m.label } : row;
  }

  private withCheckInMethodRequest(
    row: EcmLiveVisitRow,
    requestIds: Set<string>,
  ): EcmLiveVisitRow {
    if (!requestIds.has(row.scheduledJobId)) return row;
    if (row.operationalExceptionCodes.includes('OUTSIDE_AREA_CHECK_IN_REQUEST')) {
      return row;
    }
    return {
      ...row,
      operationalExceptionCodes: [
        'OUTSIDE_AREA_CHECK_IN_REQUEST',
        ...row.operationalExceptionCodes,
      ],
    };
  }

  /** Active mid-visit locks only — each scheduled job is independent. */
  private async lockedVisitJobIds(jobIds: string[]): Promise<Set<string>> {
    const unique = [...new Set(jobIds.filter(Boolean))];
    if (unique.length === 0) return new Set();
    const locks = await this.prisma.visitAreaLock.findMany({
      where: {
        supersededByResetId: null,
        scheduledJobId: { in: unique },
        status: VisitAreaLockStatus.LOCKED,
      },
      select: { scheduledJobId: true },
    });
    return new Set(locks.map((lock) => lock.scheduledJobId));
  }

  private withLeftVisitArea(
    row: EcmLiveVisitRow,
    lockedIds: Set<string>,
  ): EcmLiveVisitRow {
    if (!lockedIds.has(row.scheduledJobId)) return row;
    const codes = row.operationalExceptionCodes.includes('LEFT_VISIT_AREA')
      ? row.operationalExceptionCodes
      : [...row.operationalExceptionCodes, 'LEFT_VISIT_AREA'];
    const buckets: DashboardBucket[] = row.buckets.includes('leftVisitArea')
      ? row.buckets
      : [...row.buckets, 'leftVisitArea'];
    return { ...row, operationalExceptionCodes: codes, buckets };
  }

  /** RC2 / A8: trust summary of the first check-in, read with the evaluated confidence. */
  private async attendanceTrustForDetail(jobId: string, confidence: string | null) {
    const method = (await loadCheckInMethodsByJobIds(this.prisma, [jobId])).get(jobId);
    if (!method?.trustInput) {
      return buildAttendanceTrust({ confidence });
    }
    return buildAttendanceTrust({ ...method.trustInput, confidence });
  }

  private detailExceptionCodes(
    codes: string[],
    events: Array<{ isMockLocation: boolean }>,
  ): string[] {
    if (!events.some((event) => event.isMockLocation)) return codes;
    return ['MOCK_LOCATION', ...codes.filter((code) => code !== 'MOCK_LOCATION')];
  }

  /** Any check-in or check-out mock flag — independent of job status. */
  private async mockedVisitJobIds(jobIds: string[]): Promise<Set<string>> {
    const unique = [...new Set(jobIds.filter(Boolean))];
    if (unique.length === 0) return new Set();
    const events = await this.prisma.visitAttendanceEvent.findMany({
      where: {
        supersededByResetId: null,
        scheduledJobId: { in: unique },
        isMockLocation: true,
      },
      select: { scheduledJobId: true },
    });
    return new Set(events.map((event) => event.scheduledJobId));
  }

  private withMockLocation(
    row: EcmLiveVisitRow,
    mockedIds: Set<string>,
  ): EcmLiveVisitRow {
    if (!mockedIds.has(row.scheduledJobId)) return row;
    const others = row.operationalExceptionCodes.filter(
      (code) => code !== 'MOCK_LOCATION',
    );
    return {
      ...row,
      operationalExceptionCodes: ['MOCK_LOCATION', ...others],
    };
  }
}
