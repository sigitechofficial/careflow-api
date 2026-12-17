import type { EcmSlaTargets } from '../ecm/ecm-sla.util';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { CarePolicyLevel, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { BodyMapRecordType, BodyMapRiskLevel } from '@prisma/client';
import {
  LEAVING_CHECK_ITEMS,
  type LeavingCheckRequirements,
  type MissingLeavingChecksPolicy,
} from '../employee-app/leaving-checks.policy';
import type {
  CareAlertKind,
  CareAlertRoute,
  CareAlertRouteResolver,
} from '../care-alerts/care-alert-policy';
import type { IncidentVisitLookback } from '../employee-app/incident-visit-lookback.policy';
import {
  ALERT_CRITICALITIES,
  alertRoutingKey,
  bodyMapReviewKey,
  CARE_POLICY_LEVEL_ORDER,
  CARE_POLICY_RULES,
  carePolicyRule,
  CarePolicyValueError,
  OBS_ENTRY_MAX_FIELDS,
  type TaskOutcomeReason,
  type CarePolicyLevelCode,
  type CarePolicyRule,
} from './care-policy.catalog';

export const ORGANISATION_SCOPE = 'ORGANISATION';

export type CarePolicyScope = {
  serviceUserId?: string | null;
  /** Branch (Location). Looked up from the service user when not given. */
  locationId?: string | null;
};

export type CarePolicySource = CarePolicyLevelCode | 'DEFAULT';

export type ResolvedCarePolicy<T = unknown> = {
  key: string;
  value: T;
  source: CarePolicySource;
};

export type CarePolicyStoredRow = {
  ruleKey: string;
  level: CarePolicyLevelCode;
  scopeKey: string;
  value: unknown;
};

/**
 * Most specific level wins (service user → branch → organisation → catalogue default).
 * Only levels the rule allows count; a stored value that no longer parses (the catalogue
 * tightened) is skipped, so a bad row can never break resolution.
 */
export function resolveFromRows(
  rule: CarePolicyRule,
  rows: readonly CarePolicyStoredRow[],
  scope: { locationId?: string | null; serviceUserId?: string | null },
): ResolvedCarePolicy {
  const scopeFor: Record<CarePolicyLevelCode, string | null | undefined> = {
    ORGANISATION: ORGANISATION_SCOPE,
    BRANCH: scope.locationId,
    SERVICE_USER: scope.serviceUserId,
  };
  for (const level of [...CARE_POLICY_LEVEL_ORDER].reverse()) {
    if (!rule.levels.includes(level)) continue;
    const scopeKey = scopeFor[level];
    if (!scopeKey) continue;
    const row = rows.find(
      (r) =>
        r.ruleKey === rule.key && r.level === level && r.scopeKey === scopeKey,
    );
    if (!row) continue;
    try {
      return { key: rule.key, value: rule.parse(row.value), source: level };
    } catch {
      continue;
    }
  }
  return { key: rule.key, value: rule.default, source: 'DEFAULT' };
}

/**
 * RC14: resolves care-policy rules for a context and lets the office set them per organisation,
 * branch or service user. Every change is audited.
 */
@Injectable()
export class CarePolicyService {
  private readonly logger = new Logger(CarePolicyService.name);

  constructor(private readonly prisma: PrismaService) {}

  private async locationFor(scope: CarePolicyScope): Promise<string | null> {
    if (scope.locationId) return scope.locationId;
    if (!scope.serviceUserId) return null;
    const su = await this.prisma.serviceUser.findFirst({
      where: { id: scope.serviceUserId },
      select: { locationId: true },
    });
    return su?.locationId ?? null;
  }

  private async rowsFor(
    keys: string[],
    locationId: string | null,
    serviceUserId?: string | null,
  ) {
    const scopes: Prisma.CarePolicySettingWhereInput[] = [
      { level: CarePolicyLevel.ORGANISATION, scopeKey: ORGANISATION_SCOPE },
    ];
    if (locationId)
      scopes.push({ level: CarePolicyLevel.BRANCH, scopeKey: locationId });
    if (serviceUserId) {
      scopes.push({
        level: CarePolicyLevel.SERVICE_USER,
        scopeKey: serviceUserId,
      });
    }
    const rows = await this.prisma.carePolicySetting.findMany({
      where: { ruleKey: { in: keys }, OR: scopes },
      select: { ruleKey: true, level: true, scopeKey: true, value: true },
    });
    return rows as CarePolicyStoredRow[];
  }

  /** The value in force for this context, and where it came from. Never throws for a bad row. */
  async resolve<T>(
    key: string,
    scope: CarePolicyScope = {},
  ): Promise<ResolvedCarePolicy<T>> {
    const rule = carePolicyRule(key);
    if (!rule) throw new Error(`Unknown care policy ${key}`);
    try {
      const locationId = await this.locationFor(scope);
      const rows = await this.rowsFor([key], locationId, scope.serviceUserId);
      return resolveFromRows(rule, rows, {
        locationId,
        serviceUserId: scope.serviceUserId,
      }) as ResolvedCarePolicy<T>;
    } catch (err) {
      // Settings unreadable: behave as the catalogue default rather than fail the care action.
      this.logger.warn(
        `Care policy ${key} fell back to its default: ${String(err)}`,
      );
      return { key, value: rule.default as T, source: 'DEFAULT' };
    }
  }

  async value<T>(key: string, scope: CarePolicyScope = {}): Promise<T> {
    return (await this.resolve<T>(key, scope)).value;
  }

  /**
   * A10 / D19: response and escalation minutes for an alert, from the alert's criticality and
   * the visit's branch. Escalation is never shorter than the response target.
   */
  async alertSlaTargets(
    criticality: string | null | undefined,
    scope: CarePolicyScope & { scheduledJobId?: string | null } = {},
  ): Promise<EcmSlaTargets> {
    const c = (ALERT_CRITICALITIES as readonly string[]).includes(
      criticality ?? '',
    )
      ? (criticality as string)
      : 'STANDARD';
    let serviceUserId = scope.serviceUserId ?? null;
    if (!serviceUserId && !scope.locationId && scope.scheduledJobId) {
      const job = await this.prisma.scheduledJob
        .findFirst({
          where: { id: scope.scheduledJobId },
          select: { serviceUserId: true },
        })
        .catch(() => null);
      serviceUserId = job?.serviceUserId ?? null;
    }
    const at: CarePolicyScope = {
      serviceUserId,
      locationId: scope.locationId ?? null,
    };
    const response = await this.value<number>(
      `ALERT_RESPONSE_MINUTES_${c}`,
      at,
    );
    const escalation = await this.value<number>(
      `ALERT_ESCALATION_MINUTES_${c}`,
      at,
    );
    return {
      responseTargetMinutes: response,
      escalationMinutes: Math.max(response, escalation),
    };
  }

  incidentVisitLookback(): Promise<IncidentVisitLookback> {
    return this.value<IncidentVisitLookback>('INCIDENT_VISIT_LOOKBACK');
  }

  /**
   * X18: how each leaving check is asked for this client, and what happens when an older app
   * sends none. One read for all of them; any failure falls back to the defaults.
   */
  async leavingCheckPolicy(scope: CarePolicyScope): Promise<{
    requirements: LeavingCheckRequirements;
    missingPolicy: MissingLeavingChecksPolicy;
  }> {
    const keys = [
      ...LEAVING_CHECK_ITEMS.map((i) => i.ruleKey),
      'CLOCK_OUT_WITHOUT_LEAVING_CHECKS',
    ];
    const rules = keys.map((k) => carePolicyRule(k)!);
    let rows: CarePolicyStoredRow[] = [];
    let locationId: string | null = null;
    try {
      locationId = await this.locationFor(scope);
      rows = await this.rowsFor(keys, locationId, scope.serviceUserId);
    } catch (err) {
      this.logger.warn(
        `Leaving-check policies fell back to defaults: ${String(err)}`,
      );
    }
    const at = { locationId, serviceUserId: scope.serviceUserId };
    const value = (i: number) => resolveFromRows(rules[i], rows, at).value;
    const requirements = Object.fromEntries(
      LEAVING_CHECK_ITEMS.map((item, i) => [item.key, value(i)]),
    ) as LeavingCheckRequirements;
    return {
      requirements,
      missingPolicy: value(keys.length - 1) as MissingLeavingChecksPolicy,
    };
  }

  /**
   * BM8: when a new body-map record is due for review if nobody set a date; null = no date.
   * High and urgent risk halve it unless the office says otherwise.
   */
  async bodyMapReviewDueAt(input: {
    recordType: BodyMapRecordType;
    riskLevel: BodyMapRiskLevel;
    serviceUserId: string;
    from: Date;
  }): Promise<Date | null> {
    const hours = await this.value<number | null>(
      bodyMapReviewKey(input.recordType),
      {
        serviceUserId: input.serviceUserId,
      },
    );
    if (hours == null) return null;
    const highRisk = input.riskLevel === 'HIGH' || input.riskLevel === 'URGENT';
    const halve =
      highRisk &&
      (await this.value<string>('BODY_MAP_REVIEW_HIGH_RISK')) === 'HALVE';
    const effective = halve ? Math.max(1, hours / 2) : hours;
    return new Date(input.from.getTime() + effective * 3_600_000);
  }

  /** BM5: OFF / OFFER / REQUIRE_BEFORE_CLOCK_OUT. */
  bodyMapSafeguardingIncident(): Promise<string> {
    return this.value<string>('BODY_MAP_SAFEGUARDING_INCIDENT');
  }

  /** TK3: per-entry maximums for this client, and what happens to an unconfirmed entry. */
  async observationEntryMaxPolicy(serviceUserId: string): Promise<{
    limits: Record<string, number | null>;
    unconfirmed: string;
  }> {
    const limits: Record<string, number | null> = {};
    for (const f of OBS_ENTRY_MAX_FIELDS) {
      limits[f.ruleKey] = await this.value<number | null>(f.ruleKey, {
        serviceUserId,
      });
    }
    const unconfirmed = await this.value<string>(
      'OBS_ENTRY_ABOVE_MAX_UNCONFIRMED',
    );
    return { limits, unconfirmed };
  }

  /** TK7 / TK8: the reason list, what a partial or declined task needs, and the consent mode. */
  async taskOutcomePolicy(serviceUserId: string): Promise<{
    reasons: TaskOutcomeReason[];
    requires: string;
    consentMode: string;
  }> {
    return {
      reasons: await this.value<TaskOutcomeReason[]>('TASK_OUTCOME_REASONS'),
      requires: await this.value<string>('TASK_PARTIAL_DECLINED_REQUIRES'),
      consentMode: await this.value<string>('TASK_CONSENT_MODE', {
        serviceUserId,
      }),
    };
  }

  /** Assigning a carer by hand while they are still clocked in to a visit that should have ended. */
  assignWhileClockedIn(scope: CarePolicyScope = {}): Promise<'ALLOW' | 'WARN' | 'BLOCK'> {
    return this.value<'ALLOW' | 'WARN' | 'BLOCK'>('ASSIGN_WHILE_CLOCKED_IN', scope);
  }

  /** A carer clocking in while a visit from an earlier day is still open. */
  clockInWithEarlierOpenVisit(): Promise<'ALLOW' | 'BLOCK'> {
    return this.value<'ALLOW' | 'BLOCK'>('CLOCK_IN_WITH_EARLIER_OPEN_VISIT');
  }

  carerUnsyncedReminderMinutes(): Promise<number | null> {
    return this.value<number | null>('CARER_UNSYNCED_REMINDER_MINUTES');
  }

  alertRoute(
    kind: CareAlertKind,
    scope: CarePolicyScope,
  ): Promise<CareAlertRoute> {
    return this.value<CareAlertRoute>(alertRoutingKey(kind), scope);
  }

  /**
   * For the admin: each rule allowed at this level, with its own value here (if set) and
   * what it inherits from above.
   */
  async listForScope(level: CarePolicyLevelCode, scopeId?: string | null) {
    const scopeKey = this.scopeKeyFor(level, scopeId);
    let locationId: string | null = null;
    let serviceUserId: string | null = null;
    if (level === 'BRANCH') locationId = scopeKey;
    if (level === 'SERVICE_USER') {
      serviceUserId = scopeKey;
      locationId = await this.locationFor({ serviceUserId });
    }
    const rules = CARE_POLICY_RULES.filter((r) => r.levels.includes(level));
    const rows = await this.rowsFor(
      rules.map((r) => r.key),
      locationId,
      serviceUserId,
    );
    const above: Record<
      CarePolicyLevelCode,
      { locationId?: string | null; serviceUserId?: string | null }
    > = {
      ORGANISATION: {},
      BRANCH: {},
      SERVICE_USER: { locationId },
    };
    return rules.map((rule) => {
      const own = rows.find(
        (r) =>
          r.ruleKey === rule.key &&
          r.level === level &&
          r.scopeKey === scopeKey,
      );
      const inherited = resolveFromRows(rule, rows, above[level]);
      const effective = resolveFromRows(rule, rows, {
        locationId,
        serviceUserId,
      });
      return {
        rule: this.describe(rule),
        ownValue: own ? own.value : null,
        isSetHere: Boolean(own),
        inherited,
        effective,
      };
    });
  }

  /** The rule as the admin sees it (everything except its parser). */
  describe(rule: CarePolicyRule): Omit<CarePolicyRule, 'parse'> {
    return Object.fromEntries(
      Object.entries(rule).filter(([k]) => k !== 'parse'),
    ) as Omit<CarePolicyRule, 'parse'>;
  }

  catalogue() {
    return CARE_POLICY_RULES.map((r) => this.describe(r));
  }

  private scopeKeyFor(
    level: CarePolicyLevelCode,
    scopeId?: string | null,
  ): string {
    if (level === 'ORGANISATION') return ORGANISATION_SCOPE;
    const id = scopeId?.trim();
    if (!id)
      throw new BadRequestException(
        'Choose the branch or person this applies to.',
      );
    return id;
  }

  private ruleFor(key: string, level: CarePolicyLevelCode): CarePolicyRule {
    const rule = carePolicyRule(key);
    if (!rule) throw new NotFoundException('Unknown care policy');
    if (!rule.levels.includes(level)) {
      throw new BadRequestException(
        `${rule.label} can't be set at this level.`,
      );
    }
    return rule;
  }

  private async assertScopeExists(
    level: CarePolicyLevelCode,
    scopeKey: string,
  ) {
    if (level === 'BRANCH') {
      const loc = await this.prisma.location.findFirst({
        where: { id: scopeKey },
        select: { id: true },
      });
      if (!loc) throw new NotFoundException('Branch not found');
    }
    if (level === 'SERVICE_USER') {
      const su = await this.prisma.serviceUser.findFirst({
        where: { id: scopeKey },
        select: { id: true },
      });
      if (!su) throw new NotFoundException('Service user not found');
    }
  }

  async set(
    key: string,
    level: CarePolicyLevelCode,
    scopeId: string | null | undefined,
    raw: unknown,
    userId?: string,
  ) {
    const rule = this.ruleFor(key, level);
    const scopeKey = this.scopeKeyFor(level, scopeId);
    await this.assertScopeExists(level, scopeKey);
    let value: unknown;
    try {
      value = rule.parse(raw);
    } catch (err) {
      if (err instanceof CarePolicyValueError)
        throw new BadRequestException(err.message);
      throw err;
    }
    const where = { ruleKey_level_scopeKey: { ruleKey: key, level, scopeKey } };
    const before = await this.prisma.carePolicySetting.findUnique({
      where,
      select: { value: true },
    });
    const json = (value ?? Prisma.JsonNull) as Prisma.InputJsonValue;
    // The change and its audit row are written together, or not at all.
    await this.prisma.$transaction([
      this.prisma.carePolicySetting.upsert({
        where,
        create: {
          ruleKey: key,
          level,
          scopeKey,
          value: json,
          updatedById: userId ?? null,
        },
        update: { value: json, updatedById: userId ?? null },
      }),
      this.prisma.auditLog.create({
        data: this.auditData(
          before ? 'UPDATE' : 'CREATE',
          key,
          level,
          scopeKey,
          before?.value ?? null,
          value,
          userId,
        ),
      }),
    ]);
    return this.resolveForScope(rule, level, scopeKey);
  }

  async clear(
    key: string,
    level: CarePolicyLevelCode,
    scopeId: string | null | undefined,
    userId?: string,
  ) {
    const rule = this.ruleFor(key, level);
    const scopeKey = this.scopeKeyFor(level, scopeId);
    const where = { ruleKey_level_scopeKey: { ruleKey: key, level, scopeKey } };
    const before = await this.prisma.carePolicySetting.findUnique({
      where,
      select: { value: true },
    });
    if (before) {
      await this.prisma.$transaction([
        this.prisma.carePolicySetting.delete({ where }),
        this.prisma.auditLog.create({
          data: this.auditData(
            'DELETE',
            key,
            level,
            scopeKey,
            before.value,
            null,
            userId,
          ),
        }),
      ]);
    }
    return this.resolveForScope(rule, level, scopeKey);
  }

  private async resolveForScope(
    rule: CarePolicyRule,
    level: CarePolicyLevelCode,
    scopeKey: string,
  ) {
    const scope: CarePolicyScope =
      level === 'SERVICE_USER'
        ? { serviceUserId: scopeKey }
        : level === 'BRANCH'
          ? { locationId: scopeKey }
          : {};
    return this.resolve(rule.key, scope);
  }

  private auditData(
    action: 'CREATE' | 'UPDATE' | 'DELETE',
    key: string,
    level: CarePolicyLevelCode,
    scopeKey: string,
    oldValue: unknown,
    newValue: unknown,
    userId?: string,
  ): Prisma.AuditLogUncheckedCreateInput {
    return {
      userId: userId ?? null,
      module: 'care-policies',
      action: `care-policy.${action.toLowerCase()}`,
      eventType: action,
      recordType: 'CarePolicySetting',
      recordId: `${key}:${level}:${scopeKey}`,
      description:
        action === 'DELETE'
          ? `Care policy ${key} reset at ${level.toLowerCase()} level`
          : `Care policy ${key} set at ${level.toLowerCase()} level`,
      oldValues: oldValue ?? Prisma.JsonNull,
      newValues: newValue ?? Prisma.JsonNull,
      metadata: { ruleKey: key, level, scopeKey },
    };
  }
}

/** RC4's route resolver backed by the office's settings (replaces the D21-defaults resolver). */
@Injectable()
export class CarePolicyAlertRouteResolver implements CareAlertRouteResolver {
  constructor(private readonly policies: CarePolicyService) {}

  resolve(
    kind: CareAlertKind,
    ctx: { serviceUserId: string; locationId?: string | null },
  ) {
    return this.policies.alertRoute(kind, ctx);
  }
}
