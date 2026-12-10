import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { readingFields, type ThresholdRow } from './observation-classifier';

function dec(v: Prisma.Decimal | null | undefined): number | null {
  return v == null ? null : Number(v);
}

/** One threshold row as the office edits it. */
export type ObservationRangeInput = {
  field: string;
  normalLow?: number | null;
  normalHigh?: number | null;
  criticalLow?: number | null;
  criticalHigh?: number | null;
  acceptedLow?: number | null;
  acceptedHigh?: number | null;
};

const FIELD_LABEL: Record<string, string> = {
  value: '',
  systolic: 'Systolic',
  diastolic: 'Diastolic',
};

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

/**
 * OB-V1 / OB-V2 (run 20): the single source of observation ranges. Grading (RC15), the app's
 * catalogue bands and the "is this reading possible" check all read the same rows: organisation
 * defaults, a client's own rows over them, and the client's usual range as their normal range.
 */
@Injectable()
export class ObservationThresholdsService {
  constructor(private readonly prisma: PrismaService) {}

  async thresholdsFor(
    observationTypeId: string,
    serviceUserId: string | null,
  ): Promise<ThresholdRow[]> {
    const [rows, usual] = await Promise.all([
      this.prisma.observationThreshold.findMany({
        where: {
          observationTypeId,
          isActive: true,
          OR: serviceUserId
            ? [{ serviceUserId: null }, { serviceUserId }]
            : [{ serviceUserId: null }],
        },
      }),
      serviceUserId
        ? this.prisma.serviceUserUsualParameter.findFirst({
            where: { serviceUserId, observationTypeId, enabled: true },
            select: { lowerBand: true, upperBand: true },
          })
        : Promise.resolve(null),
    ]);
    const byField = new Map<string, ThresholdRow>();
    // Organisation defaults first; the client's rows replace them, keeping the organisation's
    // accepted range where the client row has none.
    for (const row of [...rows].sort(
      (a, b) =>
        Number(Boolean(a.serviceUserId)) - Number(Boolean(b.serviceUserId)),
    )) {
      const org = byField.get(row.field);
      byField.set(row.field, {
        field: row.field,
        normalLow: dec(row.normalLow),
        normalHigh: dec(row.normalHigh),
        criticalLow: dec(row.criticalLow),
        criticalHigh: dec(row.criticalHigh),
        acceptedLow: dec(row.acceptedLow) ?? org?.acceptedLow ?? null,
        acceptedHigh: dec(row.acceptedHigh) ?? org?.acceptedHigh ?? null,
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
        acceptedLow: single?.acceptedLow ?? null,
        acceptedHigh: single?.acceptedHigh ?? null,
      });
    }
    return [...byField.values()];
  }

  /**
   * OB-V1: refuses a reading outside the accepted range ("Check the reading: 120 % isn't possible").
   * Separate from the clinical bands: a critical reading is real and must be saved.
   */
  async assertReadingPossible(input: {
    observationTypeId: string;
    typeCode: string;
    serviceUserId: string;
    unit?: string | null;
    numericValue: number | null;
    value?: unknown;
    secondaryValue?: unknown;
    payload?: Record<string, unknown>;
  }): Promise<void> {
    const fields = readingFields(input);
    if (!Object.keys(fields).length) return;
    const thresholds = await this.thresholdsFor(
      input.observationTypeId,
      input.serviceUserId,
    );
    const problem = impossibleReading(fields, thresholds, input.unit ?? null);
    if (problem) {
      throw new BadRequestException({
        code: 'OBSERVATION_NOT_POSSIBLE',
        message: problem,
      });
    }
  }

  /** Settings › Observation ranges: every type with its organisation rows. */
  async listOrganisation() {
    const types = await this.prisma.observationType.findMany({
      where: { isActive: true },
      orderBy: { sortOrder: 'asc' },
      select: {
        id: true,
        code: true,
        name: true,
        unitLabel: true,
        valueKind: true,
        allowsMultipleReadings: true,
      },
    });
    const rows = await this.prisma.observationThreshold.findMany({
      where: { serviceUserId: null, isActive: true },
    });
    // Every active type is listed (FL2: "more than once per visit" is set per type, ranges or not).
    return types.map((t) => ({
      observationTypeId: t.id,
      code: t.code,
      name: t.name,
      unit: t.unitLabel,
      allowsMultipleReadings: t.allowsMultipleReadings,
      ranges: rows.filter((r) => r.observationTypeId === t.id).map(mapRow),
    }));
  }

  /** FL2 (D41): whether carers can record this reading more than once in a visit. */
  async setMultipleReadings(observationTypeId: string, allowed: boolean) {
    const type = await this.prisma.observationType.findFirst({
      where: { id: observationTypeId },
      select: { id: true, name: true, allowsMultipleReadings: true },
    });
    if (!type) throw new NotFoundException('Observation type not found');
    await this.prisma.observationType.update({
      where: { id: observationTypeId },
      data: { allowsMultipleReadings: allowed },
    });
    return { ...type, previous: type.allowsMultipleReadings, allowsMultipleReadings: allowed };
  }

  /** A client's own ranges (over the organisation's). */
  async listForClient(serviceUserId: string) {
    const rows = await this.prisma.observationThreshold.findMany({
      where: { serviceUserId, isActive: true },
      include: {
        observationType: {
          select: { code: true, name: true, unitLabel: true },
        },
      },
    });
    return rows.map((r) => ({
      observationTypeId: r.observationTypeId,
      code: r.observationType.code,
      name: r.observationType.name,
      unit: r.observationType.unitLabel,
      ...mapRow(r),
    }));
  }

  /** Saves one row (organisation when serviceUserId is null). */
  async save(
    userId: string | null,
    observationTypeId: string,
    serviceUserId: string | null,
    input: ObservationRangeInput,
  ) {
    const field = input.field?.trim() || 'value';
    if (!['value', 'systolic', 'diastolic'].includes(field)) {
      throw new BadRequestException(
        'field must be value, systolic or diastolic',
      );
    }
    validateRange(input);
    const type = await this.prisma.observationType.findFirst({
      where: { id: observationTypeId },
      select: { id: true },
    });
    if (!type) throw new BadRequestException('Unknown observation type');
    const data = {
      normalLow: input.normalLow ?? null,
      normalHigh: input.normalHigh ?? null,
      criticalLow: input.criticalLow ?? null,
      criticalHigh: input.criticalHigh ?? null,
      acceptedLow: input.acceptedLow ?? null,
      acceptedHigh: input.acceptedHigh ?? null,
      updatedById: userId,
      isActive: true,
    };
    const existing = await this.prisma.observationThreshold.findFirst({
      where: { observationTypeId, serviceUserId, field },
      select: { id: true },
    });
    const saved = existing
      ? await this.prisma.observationThreshold.update({
          where: { id: existing.id },
          data: { ...data, source: 'Set by the office' },
        })
      : await this.prisma.observationThreshold.create({
          data: {
            ...data,
            observationTypeId,
            serviceUserId,
            field,
            source: 'Set by the office',
            createdById: userId,
          },
        });
    return mapRow(saved);
  }

  /** Removes a client's own row; the organisation's applies again. */
  async removeForClient(
    serviceUserId: string,
    observationTypeId: string,
    field: string,
  ) {
    await this.prisma.observationThreshold.deleteMany({
      where: { serviceUserId, observationTypeId, field },
    });
    return { removed: true };
  }
}

function mapRow(r: {
  id: string;
  field: string;
  normalLow: Prisma.Decimal | null;
  normalHigh: Prisma.Decimal | null;
  criticalLow: Prisma.Decimal | null;
  criticalHigh: Prisma.Decimal | null;
  acceptedLow: Prisma.Decimal | null;
  acceptedHigh: Prisma.Decimal | null;
  source: string | null;
  updatedAt: Date;
}) {
  return {
    id: r.id,
    field: r.field,
    normalLow: dec(r.normalLow),
    normalHigh: dec(r.normalHigh),
    criticalLow: dec(r.criticalLow),
    criticalHigh: dec(r.criticalHigh),
    acceptedLow: dec(r.acceptedLow),
    acceptedHigh: dec(r.acceptedHigh),
    source: r.source,
    updatedAt: r.updatedAt.toISOString(),
  };
}

/** accepted ≤ critical ≤ normal on each side, so a critical reading can always be saved. */
export function validateRange(r: ObservationRangeInput): void {
  const lowOrder = [r.acceptedLow, r.criticalLow, r.normalLow].filter(
    (v): v is number => v != null,
  );
  const highOrder = [r.normalHigh, r.criticalHigh, r.acceptedHigh].filter(
    (v): v is number => v != null,
  );
  for (const v of [...lowOrder, ...highOrder]) {
    if (!Number.isFinite(v))
      throw new BadRequestException('Ranges must be numbers');
  }
  const ascending = (list: number[]) =>
    list.every((v, i) => i === 0 || v >= list[i - 1]);
  if (!ascending(lowOrder)) {
    throw new BadRequestException(
      'Low limits must go: accepted ≤ critical ≤ normal',
    );
  }
  if (!ascending(highOrder)) {
    throw new BadRequestException(
      'High limits must go: normal ≤ critical ≤ accepted',
    );
  }
  if (
    r.normalLow != null &&
    r.normalHigh != null &&
    r.normalLow > r.normalHigh
  ) {
    throw new BadRequestException('Normal low must not be above normal high');
  }
  if (
    r.acceptedLow != null &&
    r.acceptedHigh != null &&
    r.acceptedLow >= r.acceptedHigh
  ) {
    throw new BadRequestException('Accepted low must be below accepted high');
  }
}

/** The message for the first field outside its accepted range, or null. */
export function impossibleReading(
  fields: Record<string, number>,
  thresholds: ThresholdRow[],
  unit: string | null,
): string | null {
  for (const [field, value] of Object.entries(fields)) {
    const t = thresholds.find((row) => row.field === field);
    if (!t) continue;
    const lo = t.acceptedLow ?? null;
    const hi = t.acceptedHigh ?? null;
    if ((lo != null && value < lo) || (hi != null && value > hi)) {
      const u = unit ? ` ${unit.trim()}` : '';
      const label = FIELD_LABEL[field] ? `${FIELD_LABEL[field]} ` : '';
      const range =
        lo != null && hi != null
          ? `${fmt(lo)}–${fmt(hi)}`
          : lo != null
            ? `at least ${fmt(lo)}`
            : `up to ${fmt(hi!)}`;
      return `Check the reading: ${label}${fmt(value)}${u} isn't possible (accepted ${range}${u}). Re-take it, or record "Unable to take" with a reason.`;
    }
  }
  return null;
}
