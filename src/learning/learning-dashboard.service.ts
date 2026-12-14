import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { LEARNING_TASK } from './learning-tasks.service';
import {
  AttentionIssue,
  currentlyExpiredCertificates,
  lowestCompletion,
  rankAttentionCarers,
} from './learning-dashboard.util';

const OPEN_NOT_OVERDUE = ['ASSIGNED', 'NOT_STARTED', 'IN_PROGRESS', 'AWAITING_ASSESSMENT', 'AWAITING_APPROVAL'];
const DONE_STATUSES = ['COMPLETED', 'PASSED'];
const DAY_MS = 86_400_000;

@Injectable()
export class LearningDashboardService {
  constructor(private readonly prisma: PrismaService) {}

  async summary(locationId?: string) {
    let assignmentWhere: { employeeId: { not: null }; OR?: unknown[] } = {
      employeeId: { not: null },
    };
    // Only carers' assignments (1 Dec 2026): role / location rows have no employeeId and were counted as overdue.
    let overdueWhere: { status: 'OVERDUE'; employeeId: { not: null }; OR?: unknown[] } = {
      status: 'OVERDUE',
      employeeId: { not: null },
    };
    // Certificates / external training belong to a carer: scope them by the carer's location (17 Nov 2026).
    let employeeScope: { employeeId?: { in: string[] } } = {};
    let scopedEmployeeIds: string[] | null = null;

    if (locationId) {
      const employmentRows = await this.prisma.employeeEmployment.findMany({
        where: {
          OR: [
            { locationId },
            { baseLocationId: locationId },
            { floorLocations: { some: { locationId } } },
          ],
        },
        select: { employeeId: true },
      });
      const employeeIds = [...new Set(employmentRows.map((r) => r.employeeId))];
      const locationScope = [
        { locationId },
        ...(employeeIds.length ? [{ employeeId: { in: employeeIds } }] : []),
      ];
      assignmentWhere = { employeeId: { not: null }, OR: locationScope };
      overdueWhere = { status: 'OVERDUE', employeeId: { not: null }, OR: locationScope };
      employeeScope = { employeeId: { in: employeeIds } };
      scopedEmployeeIds = employeeIds;
    }

    const now = new Date();
    const [
      categories,
      courses,
      publishedCourses,
      assignments,
      overdueAssignments,
      certificates,
      competencies,
      trainingEvents,
      externalTrainingPending,
    ] = await Promise.all([
      this.prisma.learningCategory.count({ where: { deletedAt: null, isActive: true } }),
      this.prisma.learningCourse.count({ where: { deletedAt: null } }),
      this.prisma.learningCourse.count({ where: { deletedAt: null, status: 'PUBLISHED' } }),
      this.prisma.learningAssignment.count({ where: assignmentWhere as never }),
      this.prisma.learningAssignment.count({ where: overdueWhere as never }),
      this.prisma.learningCertificate.count({ where: { status: 'ACTIVE', ...employeeScope } }),
      this.prisma.learningCompetency.count({ where: { deletedAt: null, isActive: true } }),
      // Upcoming = not finished yet; sessions whose end time has passed are not upcoming (17 Nov 2026).
      this.prisma.learningTrainingEvent.count({
        where: { status: { in: ['SCHEDULED', 'IN_PROGRESS'] }, endAt: { gte: now } },
      }),
      this.prisma.learningExternalTraining.count({
        where: { deletedAt: null, verificationStatus: 'PENDING', ...employeeScope },
      }),
    ]);

    // Assignment outcomes for compliance KPIs (cancelled / exempt ones are not owed).
    const in30 = new Date(now.getTime() + 30 * 86_400_000);
    const owed = { ...(assignmentWhere as object), status: { notIn: ['CANCELLED', 'EXEMPT'] } };
    const DONE = ['COMPLETED', 'PASSED'];
    const [byStatus, mandatoryOwed, mandatoryDone, dueNext30, certificatesExpiring30, certificatesExpired, policyTypeCourses] =
      await Promise.all([
        this.prisma.learningAssignment.groupBy({
          by: ['status'],
          where: assignmentWhere as never,
          orderBy: { status: 'asc' },
          _count: { _all: true },
        }),
        this.prisma.learningAssignment.count({ where: { ...owed, isMandatory: true } as never }),
        this.prisma.learningAssignment.count({
          where: { ...(assignmentWhere as object), isMandatory: true, status: { in: DONE } } as never,
        }),
        this.prisma.learningAssignment.count({
          where: {
            ...(assignmentWhere as object),
            status: { notIn: [...DONE, 'CANCELLED', 'EXEMPT'] },
            dueAt: { gte: now, lte: in30 },
          } as never,
        }),
        this.prisma.learningCertificate.count({
          where: { status: 'ACTIVE', expiresAt: { gte: now, lte: in30 }, ...employeeScope },
        }),
        this.prisma.learningCertificate.count({
          where: { OR: [{ status: 'EXPIRED' }, { status: 'ACTIVE', expiresAt: { lt: now } }], ...employeeScope },
        }),
        // Read-and-sign belongs in the Policy Library; these are legacy 'policy' courses still in Learning.
        this.prisma.learningCourse.count({ where: { deletedAt: null, courseType: 'POLICY' } }),
      ]);
    const assignmentsByStatus: Record<string, number> = {};
    for (const g of byStatus) {
      const c = g._count;
      assignmentsByStatus[g.status] = typeof c === 'object' && c ? (c._all ?? 0) : 0;
    }
    const count = (...k: string[]) => k.reduce((n, key) => n + (assignmentsByStatus[key] ?? 0), 0);

    const extras = await this.dashboardExtras(assignmentWhere, now);
    const redesign = await this.redesignExtras(assignmentWhere, scopedEmployeeIds, now);

    return {
      ...extras,
      ...redesign,
      assignmentsByStatus,
      owedAssignments: assignments - count('CANCELLED', 'EXEMPT'),
      completedAssignments: count('COMPLETED', 'PASSED'),
      awaitingSignOff: count('AWAITING_ASSESSMENT', 'AWAITING_APPROVAL'),
      failedAssignments: count('FAILED'),
      expiredAssignments: count('EXPIRED'),
      mandatoryOwed,
      mandatoryCompleted: mandatoryDone,
      dueNext30,
      certificatesExpiring30,
      certificatesExpired,
      policyTypeCourses,
      categories,
      courses,
      publishedCourses,
      assignments,
      overdueAssignments,
      activeCertificates: certificates,
      competencies,
      upcomingTrainingEvents: trainingEvents,
      externalTrainingPending,
    };
  }

  /** Learning dashboard (17 Nov 2026): sessions needing attendance, next sessions, weakest mandatory courses. */
  private async dashboardExtras(assignmentWhere: object, now: Date) {
    const OPEN_EVENT = ['SCHEDULED', 'IN_PROGRESS', 'COMPLETED'] as const;
    const UNRECORDED = ['INVITED', 'BOOKED'] as const;
    const [sessionsNeedAttendance, nextEvents, mandatoryRows] = await Promise.all([
      // Session has ended but someone on it still has no attendance recorded.
      this.prisma.learningTrainingEvent.count({
        where: {
          status: { in: [...OPEN_EVENT] },
          endAt: { lt: now },
          attendees: { some: { attendanceStatus: { in: [...UNRECORDED] } } },
        } as never,
      }),
      this.prisma.learningTrainingEvent.findMany({
        where: { status: { in: ['SCHEDULED', 'IN_PROGRESS'] }, endAt: { gte: now } },
        orderBy: { startAt: 'asc' },
        take: 5,
        select: {
          id: true,
          title: true,
          startAt: true,
          endAt: true,
          trainerName: true,
          location: true,
          virtualMeetingUrl: true,
          capacity: true,
          course: { select: { title: true } },
          // Same rule as the booking capacity check (bookingStatus BOOKED), 1 Dec 2026.
          _count: { select: { attendees: { where: { bookingStatus: 'BOOKED' } } } },
        },
      }),
      this.prisma.learningAssignment.groupBy({
        by: ['courseId', 'status'],
        where: {
          ...(assignmentWhere as object),
          isMandatory: true,
          status: { notIn: ['CANCELLED', 'EXEMPT'] },
        } as never,
        orderBy: { courseId: 'asc' },
        _count: { _all: true },
      }),
    ]);

    const byCourse = new Map<string, { owed: number; done: number }>();
    for (const r of mandatoryRows as Array<{ courseId: string; status: string; _count: { _all?: number } }>) {
      const row = byCourse.get(r.courseId) ?? { owed: 0, done: 0 };
      const n = r._count?._all ?? 0;
      row.owed += n;
      if (r.status === 'COMPLETED' || r.status === 'PASSED') row.done += n;
      byCourse.set(r.courseId, row);
    }
    const weakest = [...byCourse.entries()]
      .filter(([, v]) => v.done < v.owed)
      .sort((a, b) => a[1].done / a[1].owed - b[1].done / b[1].owed || b[1].owed - a[1].owed)
      .slice(0, 5);
    const titles = weakest.length
      ? await this.prisma.learningCourse.findMany({
          where: { id: { in: weakest.map(([id]) => id) } },
          select: { id: true, title: true },
        })
      : [];
    const titleOf = new Map(titles.map((c) => [c.id, c.title]));

    return {
      sessionsNeedAttendance,
      nextSessions: nextEvents.map((e) => ({
        id: e.id,
        title: e.title,
        courseTitle: e.course?.title ?? null,
        startAt: e.startAt,
        endAt: e.endAt,
        booked: e._count.attendees,
        trainerName: e.trainerName,
        location: e.location,
        isOnline: !!e.virtualMeetingUrl,
        capacity: e.capacity,
      })),
      mandatoryCoursesLowest: weakest.map(([courseId, v]) => ({
        courseId,
        title: titleOf.get(courseId) ?? 'Course',
        owed: v.owed,
        completed: v.done,
      })),
    };
  }

  /**
   * Carers requiring attention (dashboard redesign 1 Dec 2026): carers with an overdue assignment or a
   * certificate that has expired and not been replaced. Carers are counted once.
   */
  async attention(locationId?: string, issue: AttentionIssue = 'ALL', limit = 5) {
    const scopedEmployeeIds = locationId ? await this.employeeIdsAt(locationId) : null;
    const data = await this.attentionData(scopedEmployeeIds, new Date());
    const ranked = rankAttentionCarers(data.carers, issue);
    return {
      total: ranked.length,
      carers: ranked.slice(0, Math.min(Math.max(limit, 1), 50)),
    };
  }

  private async employeeIdsAt(locationId: string): Promise<string[]> {
    const rows = await this.prisma.employeeEmployment.findMany({
      where: {
        OR: [{ locationId }, { baseLocationId: locationId }, { floorLocations: { some: { locationId } } }],
      },
      select: { employeeId: true },
    });
    return [...new Set(rows.map((r) => r.employeeId))];
  }

  private async attentionData(scopedEmployeeIds: string[] | null, now: Date) {
    const employeeFilter = scopedEmployeeIds ? { in: scopedEmployeeIds } : { not: null };
    const [overdue, certs] = await Promise.all([
      this.prisma.learningAssignment.findMany({
        where: { status: 'OVERDUE', employeeId: employeeFilter as never },
        select: { id: true, employeeId: true, dueAt: true, course: { select: { title: true } } },
        orderBy: { dueAt: 'asc' },
      }),
      this.prisma.learningCertificate.findMany({
        where: {
          status: { in: ['ACTIVE', 'EXPIRED'] },
          ...(scopedEmployeeIds ? { employeeId: { in: scopedEmployeeIds } } : {}),
        },
        select: {
          id: true,
          employeeId: true,
          courseId: true,
          status: true,
          expiresAt: true,
          course: { select: { title: true } },
        },
      }),
    ]);
    const expired = currentlyExpiredCertificates(certs, now);

    const ids = [...new Set([...overdue.map((a) => a.employeeId as string), ...expired.map((c) => c.employeeId)])];
    const employees = ids.length
      ? await this.prisma.employee.findMany({
          where: { id: { in: ids }, deletedAt: null },
          select: {
            id: true,
            personalDetail: { select: { firstName: true, lastName: true } },
            employment: { select: { location: { select: { name: true } }, baseLocation: { select: { name: true } } } },
          },
        })
      : [];

    type Item = { kind: 'OVERDUE' | 'EXPIRED'; id: string; courseTitle: string; date: Date | null };
    const byId = new Map(
      employees.map((e) => [
        e.id,
        {
          employeeId: e.id,
          name: [e.personalDetail?.firstName, e.personalDetail?.lastName].filter(Boolean).join(' ').trim() || 'Carer',
          branch: e.employment?.location?.name ?? e.employment?.baseLocation?.name ?? null,
          overdue: 0,
          expired: 0,
          items: [] as Item[],
        },
      ]),
    );
    let overdueAssignments = 0;
    let expiredCertificates = 0;
    for (const a of overdue) {
      const c = byId.get(a.employeeId as string);
      if (!c) continue;
      c.overdue += 1;
      overdueAssignments += 1;
      c.items.push({ kind: 'OVERDUE', id: a.id, courseTitle: a.course?.title ?? 'Course', date: a.dueAt });
    }
    for (const cert of expired) {
      const c = byId.get(cert.employeeId);
      if (!c) continue;
      c.expired += 1;
      expiredCertificates += 1;
      c.items.push({ kind: 'EXPIRED', id: cert.id, courseTitle: cert.course?.title ?? 'Course', date: cert.expiresAt });
    }
    const carers = [...byId.values()].filter((c) => c.overdue + c.expired > 0);
    return { carers, overdueAssignments, expiredCertificates };
  }

  /** Extra numbers for the redesigned dashboard (1 Dec 2026). Existing fields are kept for Home. */
  private async redesignExtras(assignmentWhere: object, scopedEmployeeIds: string[] | null, now: Date) {
    const in7 = new Date(now.getTime() + 7 * DAY_MS);
    const in30 = new Date(now.getTime() + 30 * DAY_MS);
    const open = { ...assignmentWhere, status: { in: OPEN_NOT_OVERDUE } };

    const [attention, dueNext7, dueDays8to30, lateReviewTasks, gapRows] = await Promise.all([
      this.attentionData(scopedEmployeeIds, now),
      this.prisma.learningAssignment.count({ where: { ...open, dueAt: { gte: now, lte: in7 } } as never }),
      this.prisma.learningAssignment.count({ where: { ...open, dueAt: { gt: in7, lte: in30 } } as never }),
      this.prisma.roleTask.findMany({
        where: { sourceType: LEARNING_TASK.LATE_REVIEW, status: { in: ['OPEN', 'IN_PROGRESS'] } },
        select: { sourceId: true },
      }),
      this.prisma.learningAssignment.groupBy({
        by: ['courseId', 'status'],
        where: { ...assignmentWhere, isMandatory: true, status: { notIn: ['CANCELLED', 'EXEMPT'] } } as never,
        orderBy: { courseId: 'asc' },
        _count: { _all: true },
      }),
    ]);

    // Late training to review = open My tasks items, kept to the selected branch.
    let lateReviews = lateReviewTasks.length;
    if (scopedEmployeeIds) {
      const taskIds = lateReviewTasks.map((t) => t.sourceId).filter(Boolean) as string[];
      lateReviews = taskIds.length
        ? await this.prisma.learningAssignment.count({
            where: { id: { in: taskIds }, employeeId: { in: scopedEmployeeIds } },
          })
        : 0;
    }

    // Course completion gaps, by course and by category. Unit = assignments for both.
    const byCourse = new Map<string, { assigned: number; completed: number }>();
    for (const r of gapRows as Array<{ courseId: string; status: string; _count: { _all?: number } }>) {
      const row = byCourse.get(r.courseId) ?? { assigned: 0, completed: 0 };
      const n = r._count?._all ?? 0;
      row.assigned += n;
      if (DONE_STATUSES.includes(r.status)) row.completed += n;
      byCourse.set(r.courseId, row);
    }
    const courses = byCourse.size
      ? await this.prisma.learningCourse.findMany({
          where: { id: { in: [...byCourse.keys()] }, deletedAt: null },
          select: { id: true, title: true, category: { select: { id: true, name: true } } },
        })
      : [];
    const courseGroups = courses.map((c) => ({ id: c.id, title: c.title, ...byCourse.get(c.id)! }));
    const byCategory = new Map<string, { id: string; title: string; assigned: number; completed: number }>();
    for (const c of courses) {
      const key = c.category?.id ?? 'none';
      const g = byCategory.get(key) ?? { id: key, title: c.category?.name ?? 'No category', assigned: 0, completed: 0 };
      const v = byCourse.get(c.id)!;
      g.assigned += v.assigned;
      g.completed += v.completed;
      byCategory.set(key, g);
    }

    return {
      carersNeedingAttention: attention.carers.length,
      attentionOverdueAssignments: attention.overdueAssignments,
      attentionExpiredCertificates: attention.expiredCertificates,
      dueNext7,
      dueDays8to30,
      lateReviews,
      courseGaps: {
        hasAssignments: courseGroups.some((g) => g.assigned > 0),
        byCourse: lowestCompletion(courseGroups),
        byCategory: lowestCompletion([...byCategory.values()]),
      },
    };
  }
}
