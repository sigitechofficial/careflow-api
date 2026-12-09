import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  CareAlertService,
  type CareAlertResult,
} from '../care-alerts/care-alert.service';
import type {
  CareAlertKind,
  CarerAction,
} from '../care-alerts/care-alert-policy';
import {
  type FieldGrade,
  gradeReading,
  news2Severity,
  type News2Score,
  type ObservationSeverity,
  parseNews2Payload,
  readingFields,
  scoreNews2,
  type ThresholdRow,
} from './observation-classifier';

export type ObservationEscalation = {
  severity: ObservationSeverity;
  news2: Pick<
    News2Score,
    'total' | 'band' | 'singleParameter3' | 'scale'
  > | null;
  /** True only when the server actually alerted the office (or put it on the board). */
  officeAlerted: boolean;
  alertId: string | null;
  carerAction: CarerAction;
  /** Plain words for the carer: what was flagged and what to do. */
  message: string | null;
};

const FIELD_LABEL: Record<string, string> = {
  systolic: 'systolic',
  diastolic: 'diastolic',
};

const CARER_ACTION_TEXT: Record<CarerAction, string | null> = {
  NONE: null,
  CALL_OFFICE: 'Call the office now.',
  CALL_111:
    'Call the office now and get an urgent clinical review (GP or 111).',
  CALL_999: 'Call 999 now, then the office.',
};

function dec(v: Prisma.Decimal | null): number | null {
  return v == null ? null : Number(v);
}

/**
 * Grades a saved observation and escalates it (RC15). Used by every path that records a
 * reading (carer app create and update, admin), so the grading is the same everywhere
 * and never depends on the flags the app sends.
 */
@Injectable()
export class ObservationEscalationService {
  private readonly logger = new Logger(ObservationEscalationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly careAlerts: CareAlertService,
  ) {}

  /** Organisation thresholds, the client's own overrides, then their usual-parameter bands. */
  async thresholdsFor(
    observationTypeId: string,
    serviceUserId: string,
  ): Promise<ThresholdRow[]> {
    const [rows, usual] = await Promise.all([
      this.prisma.observationThreshold.findMany({
        where: {
          observationTypeId,
          isActive: true,
          OR: [{ serviceUserId: null }, { serviceUserId }],
        },
      }),
      this.prisma.serviceUserUsualParameter.findFirst({
        where: { serviceUserId, observationTypeId, enabled: true },
        select: { lowerBand: true, upperBand: true },
      }),
    ]);
    const byField = new Map<string, ThresholdRow>();
    // Organisation defaults first, the client's rows replace them.
    for (const row of [...rows].sort(
      (a, b) =>
        Number(Boolean(a.serviceUserId)) - Number(Boolean(b.serviceUserId)),
    )) {
      byField.set(row.field, {
        field: row.field,
        normalLow: dec(row.normalLow),
        normalHigh: dec(row.normalHigh),
        criticalLow: dec(row.criticalLow),
        criticalHigh: dec(row.criticalHigh),
      });
    }
    // The client's usual range (set by the office on the client's record) is their normal range.
    const single = byField.get('value');
    if (usual && (usual.lowerBand != null || usual.upperBand != null)) {
      byField.set('value', {
        field: 'value',
        normalLow: dec(usual.lowerBand) ?? single?.normalLow ?? null,
        normalHigh: dec(usual.upperBand) ?? single?.normalHigh ?? null,
        criticalLow: single?.criticalLow ?? null,
        criticalHigh: single?.criticalHigh ?? null,
      });
    }
    return [...byField.values()];
  }

  async gradeAndEscalate(input: {
    observationId: string;
    observationTypeId: string;
    typeCode: string;
    typeName: string;
    serviceUserId: string;
    numericValue: number | null;
    value?: unknown;
    secondaryValue?: unknown;
    unit?: string | null;
    payload?: Record<string, unknown>;
    /** Only readings actually taken are graded ("unable" outcomes are not). */
    recorded: boolean;
    scheduledJobId?: string | null;
    employeeId?: string | null;
  }): Promise<ObservationEscalation> {
    const none: ObservationEscalation = {
      severity: 'NORMAL',
      news2: null,
      officeAlerted: false,
      alertId: null,
      carerAction: 'NONE',
      message: null,
    };
    if (!input.recorded) {
      // "Unable to take" has no grade (and a reading corrected to "unable" loses its old one).
      await this.prisma.serviceUserObservation.update({
        where: { id: input.observationId },
        data: { severity: null, news2Band: null },
      });
      return none;
    }

    const typeCode = input.typeCode.toUpperCase();
    let severity: ObservationSeverity = 'NORMAL';
    let grades: FieldGrade[] = [];
    let news2: News2Score | null = null;

    if (typeCode === 'NEWS2') {
      const params = parseNews2Payload(input.payload ?? {});
      if (params) {
        const su = await this.prisma.serviceUser.findFirst({
          where: { id: input.serviceUserId },
          select: { news2Spo2Scale2: true },
        });
        news2 = scoreNews2(params, { scale2: su?.news2Spo2Scale2 ?? false });
        severity = news2Severity(news2);
      }
    } else {
      const fields = readingFields({
        typeCode,
        numericValue: input.numericValue,
        value: input.value,
        secondaryValue: input.secondaryValue,
        payload: input.payload,
      });
      if (Object.keys(fields).length) {
        const thresholds = await this.thresholdsFor(
          input.observationTypeId,
          input.serviceUserId,
        );
        ({ severity, grades } = gradeReading(fields, thresholds));
      }
    }

    const kind = this.alertKind(severity, news2);
    let alert: CareAlertResult | null = null;
    if (kind) {
      const employeeName = await this.employeeName(input.employeeId);
      const { title, detail } = this.alertText(
        input,
        severity,
        grades,
        news2,
        employeeName,
      );
      alert = await this.careAlerts.raise({
        kind,
        serviceUserId: input.serviceUserId,
        scheduledJobId: input.scheduledJobId ?? null,
        sourceType: 'ServiceUserObservation',
        sourceId: input.observationId,
        title,
        detail,
        employeeId: input.employeeId ?? null,
        employeeName,
        context: {
          observationTypeCode: typeCode,
          severity,
          grades,
          ...(news2
            ? {
                news2: {
                  total: news2.total,
                  band: news2.band,
                  scores: news2.scores,
                  scale: news2.scale,
                },
              }
            : {}),
        },
      });
    }

    // Readers of the payload (admin charts, reports, the visit log) see the server's grade.
    const stored = await this.prisma.serviceUserObservation.findFirst({
      where: { id: input.observationId },
      select: { payload: true },
    });
    const storedPayload =
      stored?.payload &&
      typeof stored.payload === 'object' &&
      !Array.isArray(stored.payload)
        ? (stored.payload as Record<string, unknown>)
        : {};
    await this.prisma.serviceUserObservation.update({
      where: { id: input.observationId },
      data: {
        payload: {
          ...storedPayload,
          abnormal: severity !== 'NORMAL',
          critical: severity === 'CRITICAL',
          serverSeverity: severity,
          // OB1: kept with the reading so every later read tells the carer the truth.
          officeAlerted: alert?.officeAlerted ?? false,
          escalationMessage: this.carerMessage(severity, news2, alert),
        },
        severity,
        news2Band: news2?.band ?? null,
        escalationAlertId: alert?.alertId ?? null,
      },
    });

    const carerAction = alert?.carerAction ?? 'NONE';
    return {
      severity,
      news2: news2
        ? {
            total: news2.total,
            band: news2.band,
            singleParameter3: news2.singleParameter3,
            scale: news2.scale,
          }
        : null,
      officeAlerted: alert?.officeAlerted ?? false,
      alertId: alert?.alertId ?? null,
      carerAction,
      message: this.carerMessage(severity, news2, alert),
    };
  }

  private alertKind(
    severity: ObservationSeverity,
    news2: News2Score | null,
  ): CareAlertKind | null {
    if (news2) {
      if (news2.band === 'EMERGENCY') return 'NEWS2_EMERGENCY';
      if (news2.band === 'URGENT') return 'NEWS2_URGENT';
      return null;
    }
    if (severity === 'CRITICAL') return 'OBSERVATION_CRITICAL';
    if (severity === 'WARNING') return 'OBSERVATION_WARNING';
    return null;
  }

  private alertText(
    input: { typeName: string; unit?: string | null },
    severity: ObservationSeverity,
    grades: FieldGrade[],
    news2: News2Score | null,
    employeeName: string | null,
  ): { title: string; detail: string } {
    const by = employeeName ? ` Recorded by ${employeeName}.` : '';
    if (news2) {
      const band = news2.band === 'EMERGENCY' ? 'emergency' : 'urgent';
      const why =
        news2.total >= 5
          ? `score ${news2.total}`
          : `score ${news2.total}, one reading scored 3`;
      return {
        title: `NEWS2 ${news2.total} (${band})`,
        detail: `NEWS2 ${why}: ${band} response needed.${by}`,
      };
    }
    const flagged = grades.filter((g) => g.severity !== 'NORMAL');
    const unit = input.unit ? ` ${input.unit}` : '';
    const parts = flagged.map(
      (g) =>
        `${FIELD_LABEL[g.field] ? `${FIELD_LABEL[g.field]} ` : ''}${g.value}${unit} (${g.crossed})`,
    );
    const label =
      severity === 'CRITICAL' ? 'Critical reading' : 'Abnormal reading';
    return {
      title: `${label}: ${input.typeName} ${parts.join(', ')}`.trim(),
      detail: `${input.typeName} ${parts.join(', ')}.${by}`,
    };
  }

  private carerMessage(
    severity: ObservationSeverity,
    news2: News2Score | null,
    alert: CareAlertResult | null,
  ): string | null {
    if (severity === 'NORMAL' && !news2?.total) return null;
    const what = news2
      ? `NEWS2 ${news2.total} (${news2.band === 'LOW' ? 'low' : news2.band.toLowerCase()}).`
      : severity === 'CRITICAL'
        ? 'Critical reading.'
        : 'Outside the usual range.';
    const office = alert?.officeAlerted
      ? ' The office has been alerted.'
      : severity === 'NORMAL'
        ? ''
        : ' The office has not been alerted automatically: tell them if you are worried.';
    const action = CARER_ACTION_TEXT[alert?.carerAction ?? 'NONE'];
    return `${what}${office}${action ? ` ${action}` : ''}`;
  }

  private async employeeName(
    employeeId?: string | null,
  ): Promise<string | null> {
    if (!employeeId) return null;
    try {
      const d = await this.prisma.employeePersonalDetail.findFirst({
        where: { employeeId },
        select: { firstName: true, lastName: true },
      });
      return d ? `${d.firstName} ${d.lastName}`.trim() : null;
    } catch (err) {
      this.logger.warn(`Employee name lookup failed: ${String(err)}`);
      return null;
    }
  }
}
