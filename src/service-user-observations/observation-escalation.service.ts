import { ObservationThresholdsService } from './observation-thresholds.service';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { CarePolicyService } from '../care-policies/care-policy.service';
import { type BowelGrade, gradeBowel, isLooseStool } from './observation-bowel.util';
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
    private readonly thresholds: ObservationThresholdsService,
    @Optional() private readonly policies?: CarePolicyService,
  ) {}

  /** Organisation thresholds, the client's own overrides, then their usual-parameter bands. */
  /** Kept for callers; the ranges now live in ObservationThresholdsService (D40). */
  thresholdsFor(observationTypeId: string, serviceUserId: string): Promise<ThresholdRow[]> {
    return this.thresholds.thresholdsFor(observationTypeId, serviceUserId);
  }

  /** OB-V1: refuses a reading outside the accepted range (every write path calls this first). */
  assertReadingPossible(input: Parameters<ObservationThresholdsService['assertReadingPossible']>[0]) {
    return this.thresholds.assertReadingPossible(input);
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
    let bowel: BowelGrade | null = null;

    if (typeCode === 'BOWEL_MOVEMENT') {
      // BW1: loose stools (Type 6–7) and blood are abnormal; the office alert follows "Bowel alerts".
      bowel = gradeBowel(input.payload ?? {});
      severity = bowel.severity;
    } else if (typeCode === 'NEWS2') {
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

    const bowelAlert = bowel ? await this.bowelAlert(input, bowel) : null;
    const kind = bowel ? (bowelAlert?.kind ?? null) : this.alertKind(severity, news2);
    let alert: CareAlertResult | null = null;
    if (kind) {
      const employeeName = await this.employeeName(input.employeeId);
      const by = employeeName ? ` Recorded by ${employeeName}.` : '';
      const { title, detail } = bowelAlert
        ? { title: bowelAlert.title, detail: `${bowelAlert.detail}${by}` }
        : this.alertText(input, severity, grades, news2, employeeName);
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
          escalationMessage: this.carerMessage(severity, news2, alert, bowel),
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
      message: this.carerMessage(severity, news2, alert, bowel),
    };
  }

  /**
   * BW1: blood always goes to the office (route BOWEL_BLOOD); loose stools once the count in 24
   * hours reaches BOWEL_LOOSE_STOOL_ALERT_COUNT (once per 24-hour run, not on every stool after).
   */
  private async bowelAlert(
    input: { observationId: string; observationTypeId: string; serviceUserId: string },
    bowel: BowelGrade,
  ): Promise<{ kind: CareAlertKind; title: string; detail: string } | null> {
    if (bowel.blood) {
      return {
        kind: 'BOWEL_BLOOD',
        title: 'Bowels: blood or black stool',
        detail: `${bowel.reasons.join('. ')}.`,
      };
    }
    if (!bowel.loose) return null;
    const threshold = this.policies
      ? await this.policies.value<number | null>('BOWEL_LOOSE_STOOL_ALERT_COUNT', {
          serviceUserId: input.serviceUserId,
        })
      : 2;
    if (threshold == null) return null;
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const recent = await this.prisma.serviceUserObservation.findMany({
      where: {
        serviceUserId: input.serviceUserId,
        observationTypeId: input.observationTypeId,
        deletedAt: null,
        recordedAt: { gte: since },
      },
      select: { id: true, payload: true, escalationAlertId: true },
    });
    const loose = recent.filter(
      (r) =>
        r.id === input.observationId ||
        isLooseStool(
          r.payload && typeof r.payload === 'object' && !Array.isArray(r.payload)
            ? (r.payload as Record<string, unknown>)
            : null,
        ),
    );
    const count = loose.some((r) => r.id === input.observationId) ? loose.length : loose.length + 1;
    const alreadyAlerted = loose.some((r) => Boolean(r.escalationAlertId));
    if (count < threshold || alreadyAlerted) return null;
    return {
      kind: 'BOWEL_LOOSE_STOOLS',
      title: `Bowels: ${count} loose stool${count === 1 ? '' : 's'} in 24 hours`,
      detail: `${bowel.reasons.join('. ')}. ${count} loose stool${count === 1 ? '' : 's'} (type 6–7) in the last 24 hours: check for infection and dehydration.`,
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
    bowel?: BowelGrade | null,
  ): string | null {
    if (severity === 'NORMAL' && !news2?.total) return null;
    const what = bowel
      ? `${bowel.reasons.join('. ')} recorded.`
      : news2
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
