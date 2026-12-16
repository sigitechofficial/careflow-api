import { Injectable } from '@nestjs/common';
import { MedicationKind, Prisma, ScheduledVisitStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import { OrganisationGeneralSettingsService } from '../organisation-general-settings/organisation-general-settings.service';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import {
  addDaysToOperationalIso,
  dayKeyInTimeZone,
  formatHmInTimeZone,
  operationalDayBounds,
  operationalTodayIso,
} from '../common/utils/operational-day.util';
import { MAR_SETTINGS_SELECT, parseMarSettings } from '../organisation-general-settings/mar-settings.util';
import { MAR_DUE_SELECT } from '../medications/mar-due-time.util';
import { VISIT_DUE_MEDICATION_SELECT } from '../medications/medication-visit-due.util';
import {
  completionPercent,
  countMarCompletion,
  type CompletionMedicine,
  type CompletionSlot,
  type VisitWindow,
} from '../medications/mar-completion.util';
import type { MedicationOverviewQueryDto } from './dto/home-signals-query.dto';

const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
const hmOrNull = (v: string | null | undefined) => (v && HM.test(v.trim()) ? v.trim() : null);
const latest = (...dates: Array<Date | null>) => dates.reduce<Date>((a, b) => (b && b > a ? b : a), new Date(0));
const earliest = (...dates: Array<Date | null>) => dates.reduce<Date | null>((a, b) => (b && (!a || b < a) ? b : a), null);

/** M-2: MAR completion over the last N days for the caller's branches, and the people with the most gaps. */
@Injectable()
export class MarCompletionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orgScope: OrgScopeService,
    private readonly orgSettings: OrganisationGeneralSettingsService,
  ) {}

  /** People in the caller's branches, including those who have since left: their doses were due at the time. */
  private people(user: RequestUser, locationId?: string): Prisma.ServiceUserWhereInput | null {
    const ids = this.orgScope.resolveListLocationIds(this.orgScope.fromRequestUser(user), locationId);
    if (ids && ids.length === 0) return null;
    return {
      deletedAt: null,
      ...(ids ? { OR: [{ locationId: { in: ids } }, { assignments: { some: { deletedAt: null, locationId: { in: ids } } } }] } : {}),
    };
  }

  async count(user: RequestUser, q: MedicationOverviewQueryDto, now = new Date()) {
    const days = q.days ?? 30;
    const timeZone = await this.orgSettings.getOperationalTimezone();
    const toDay = operationalTodayIso(now, timeZone);
    const fromDay = addDaysToOperationalIso(toDay, -(days - 1));
    const su = this.people(user, q.locationId);
    const range = { fromDay, toDay, days };
    if (!su) return { range, result: null };

    // A day either side: each record and visit is put on its own day in the organisation's time zone.
    const start = operationalDayBounds(addDaysToOperationalIso(fromDay, -1), timeZone).start;
    const end = operationalDayBounds(addDaysToOperationalIso(toDay, 1), timeZone).end;
    const settings = parseMarSettings(await this.prisma.organisationGeneralSettings.findFirst({ select: MAR_SETTINGS_SELECT }));

    const [medicines, events, visits] = await Promise.all([
      this.prisma.serviceUserMedication.findMany({
        where: { serviceUser: su, createdAt: { lte: end }, OR: [{ deletedAt: null }, { deletedAt: { gte: start } }] },
        select: {
          ...VISIT_DUE_MEDICATION_SELECT,
          id: true,
          serviceUserId: true,
          medicationKind: true,
          status: true,
          statusEndedAt: true,
          doseCoverageResolution: true,
          timeCritical: true,
          timeToleranceMinutes: true,
          createdAt: true,
          deletedAt: true,
          medicationPack: { select: { adminRules: true } },
          statusChanges: { select: { fromStatus: true, toStatus: true, reasonCode: true, effectiveAt: true, createdAt: true } },
          // Replaced times too: they were the due doses until they were replaced.
          schedules: {
            select: {
              id: true,
              dueTime: true,
              daysOfWeek: true,
              startDate: true,
              createdAt: true,
              deletedAt: true,
              round: { select: { time: true } },
            },
          },
          packMemberships: {
            where: { deletedAt: null },
            select: {
              linkedAt: true,
              endedAt: true,
              medicationPack: {
                select: {
                  publishedAt: true,
                  supersededAt: true,
                  endedAt: true,
                  deletedAt: true,
                  compartments: { select: { dueTime: true, createdAt: true, deletedAt: true } },
                },
              },
            },
          },
        },
      }),
      this.prisma.medicationAdministrationEvent.findMany({
        where: {
          serviceUser: su,
          deletedAt: null,
          supersededAt: null,
          isPrn: false,
          OR: [
            { dueDate: { gte: new Date(`${fromDay}T00:00:00.000Z`), lte: new Date(`${toDay}T00:00:00.000Z`) } },
            { scheduledDateTime: { gte: start, lte: end } },
            { actualDateTime: { gte: start, lte: end } },
          ],
        },
        select: {
          ...MAR_DUE_SELECT,
          serviceUserMedicationId: true,
          medicationScheduleId: true,
          actualDateTime: true,
          status: true,
        },
      }),
      this.prisma.scheduledVisit.findMany({
        where: {
          serviceUser: su,
          deletedAt: null,
          status: { notIn: [ScheduledVisitStatus.CANCELLED, ScheduledVisitStatus.CALLED_OFF] },
          scheduledStartDateTime: { gte: start, lte: end },
        },
        select: { serviceUserId: true, scheduledStartDateTime: true, scheduledEndDateTime: true },
      }),
    ]);

    const windows = new Map<string, Map<string, VisitWindow[]>>();
    for (const v of visits) {
      const day = dayKeyInTimeZone(v.scheduledStartDateTime, timeZone);
      const endsAt = v.scheduledEndDateTime ?? new Date(v.scheduledStartDateTime.getTime() + 30 * 60_000);
      const byDay = windows.get(v.serviceUserId) ?? new Map<string, VisitWindow[]>();
      byDay.set(day, [
        ...(byDay.get(day) ?? []),
        { startHm: formatHmInTimeZone(v.scheduledStartDateTime, timeZone), endHm: formatHmInTimeZone(endsAt, timeZone) },
      ]);
      windows.set(v.serviceUserId, byDay);
    }

    const result = countMarCompletion({
      medicines: medicines.map((m): CompletionMedicine => ({ ...m, slots: this.slotsOf(m) })),
      events,
      visits: windows,
      fromDay,
      toDay,
      now,
      timeZone,
      settings,
    });
    return { range, result };
  }

  /** The medicine's own times; with none, the compartments of the published pack it was in (as the MAR chart does). */
  private slotsOf(m: {
    medicationKind: MedicationKind;
    schedules: Array<{
      id: string;
      dueTime: string | null;
      daysOfWeek: string[];
      startDate: Date | null;
      createdAt: Date;
      deletedAt: Date | null;
      round: { time: string | null } | null;
    }>;
    packMemberships: Array<{
      linkedAt: Date;
      endedAt: Date | null;
      medicationPack: {
        publishedAt: Date | null;
        supersededAt: Date | null;
        endedAt: Date | null;
        deletedAt: Date | null;
        compartments: Array<{ dueTime: string; createdAt: Date; deletedAt: Date | null }>;
      };
    }>;
  }): CompletionSlot[] {
    if (m.schedules.length) {
      return m.schedules.map((s) => ({
        scheduleId: s.id,
        dueTime: hmOrNull(s.dueTime) ?? hmOrNull(s.round?.time),
        daysOfWeek: s.daysOfWeek,
        startDate: s.startDate,
        from: s.createdAt,
        until: s.deletedAt,
      }));
    }
    if (m.medicationKind === MedicationKind.PRN) return [];
    return m.packMemberships.flatMap(({ medicationPack: p, ...member }) =>
      p.publishedAt
        ? p.compartments.map((c) => ({
            scheduleId: null,
            dueTime: hmOrNull(c.dueTime),
            daysOfWeek: [],
            from: latest(c.createdAt, member.linkedAt, p.publishedAt),
            until: earliest(c.deletedAt, member.endedAt, p.supersededAt, p.endedAt, p.deletedAt),
          }))
        : [],
    );
  }

  async completion(user: RequestUser, q: MedicationOverviewQueryDto) {
    const { range, result } = await this.count(user, q);
    const head = { rangeStart: range.fromDay, rangeEnd: range.toDay, days: range.days };
    if (!result) {
      return {
        data: {
          ...head,
          percent: null,
          due: 0,
          given: 0,
          notGiven: 0,
          missed: 0,
          noRecord: 0,
          notOnVisit: 0,
          familyOrSelf: 0,
          noSetTimeMedicines: 0,
          unclearMedicines: 0,
          people: [],
        },
      };
    }
    const { byPerson, noSetTime, unclearStatus, ...counts } = result;
    const gaps = [...byPerson].filter(([, c]) => c.noRecord + c.missed + c.notOnVisit > 0);
    const people = await this.prisma.serviceUser.findMany({
      where: { id: { in: gaps.map(([id]) => id) } },
      select: { id: true, firstName: true, lastName: true, location: { select: { name: true } } },
    });
    const byId = new Map(people.map((p) => [p.id, p]));
    return {
      data: {
        ...head,
        percent: completionPercent(counts),
        ...counts,
        noSetTimeMedicines: noSetTime.size,
        unclearMedicines: unclearStatus.size,
        people: gaps
          .map(([id, c]) => {
            const p = byId.get(id);
            return {
              id,
              firstName: p?.firstName ?? null,
              lastName: p?.lastName ?? null,
              branch: p?.location?.name ?? null,
              percent: completionPercent(c),
              ...c,
            };
          })
          .sort((a, b) => b.noRecord + b.missed - (a.noRecord + a.missed) || b.notOnVisit - a.notOnVisit),
      },
    };
  }
}
