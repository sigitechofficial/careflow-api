import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { CareStartReadinessService } from './care-start-readiness.service';
import { deriveOnboarding, ONBOARDING_STEPS, type OnboardingState, type OnboardingStepCode } from './onboarding.util';
import { personEnquiryOrder, pickPersonEnquiry } from '../crm/person-enquiry.util';

type Db = Prisma.TransactionClient | PrismaService;

const SIDE_EFFECT_LABEL: Record<string, string> = {
  INITIAL_ASSESSMENT_DRAFT: 'Draft initial assessment',
  CARE_PACKAGE_DRAFT: 'Draft care package from the accepted quote',
};

/** Statuses that are not onboarding (care has ended or paused indefinitely). */
const NOT_ONBOARDING = ['DECEASED', 'DISCHARGED', 'INACTIVE'];

/**
 * RP-16: onboarding stage per person and the Onboarding queue (who is between conversion and an
 * established care start, what blocks them, for how long, and who owns it). Built on the care-start
 * readiness evaluation (RP-12), so the tracker and the gates can never disagree.
 */
@Injectable()
export class OnboardingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orgScope: OrgScopeService,
    private readonly readiness: CareStartReadinessService,
  ) {}

  async forPeople(db: Db, ids: string[]): Promise<Map<string, OnboardingState>> {
    const out = new Map<string, OnboardingState>();
    const unique = [...new Set(ids)];
    if (!unique.length) return out;
    const [people, enquiries, assessments, effects, readiness] = await Promise.all([
      db.serviceUser.findMany({
        where: { id: { in: unique }, deletedAt: null },
        select: { id: true, firstName: true, lastName: true, createdAt: true, status: { select: { code: true, name: true } } },
      }),
      db.enquiry.findMany({
        where: { convertedServiceUserId: { in: unique }, deletedAt: null },
        orderBy: personEnquiryOrder,
        select: { id: true, referenceNumber: true, stage: true, stageChangedAt: true, ownerId: true, convertedServiceUserId: true },
      }),
      db.initialAssessmentSubmission.findMany({
        where: { serviceUserId: { in: unique }, deletedAt: null, status: { in: ['SUBMITTED', 'REVIEWED'] } },
        orderBy: { updatedAt: 'desc' },
        distinct: ['serviceUserId'],
        select: { serviceUserId: true, reviewedAt: true, submittedAt: true },
      }),
      db.conversionSideEffect.findMany({ where: { serviceUserId: { in: unique } }, orderBy: { createdAt: 'asc' } }),
      this.readiness.evaluateMany(db, unique),
    ]);
    const ownerIds = [...new Set(enquiries.map((e) => e.ownerId).filter((x): x is string => !!x))];
    const owners = ownerIds.length
      ? await db.user.findMany({ where: { id: { in: ownerIds } }, select: { id: true, firstName: true, lastName: true } })
      : [];
    const ownerName = new Map(owners.map((u) => [u.id, `${u.firstName ?? ''} ${u.lastName ?? ''}`.trim() || null]));
    for (const p of people) {
      const r = readiness.get(p.id);
      if (!r) continue;
      const e = pickPersonEnquiry(enquiries, p.id);
      const ia = assessments.find((a) => a.serviceUserId === p.id) ?? null;
      out.set(
        p.id,
        deriveOnboarding({
          serviceUserId: p.id,
          name: `${p.firstName ?? ''} ${p.lastName ?? ''}`.trim(),
          statusCode: p.status?.code ?? null,
          statusName: p.status?.name ?? null,
          createdAt: p.createdAt,
          enquiry: e
            ? {
                id: e.id,
                referenceNumber: e.referenceNumber,
                stage: e.stage,
                convertedAt: e.stage === 'WON' ? e.stageChangedAt : null,
                ownerId: e.ownerId,
                ownerName: e.ownerId ? (ownerName.get(e.ownerId) ?? null) : null,
              }
            : null,
          readiness: r,
          assessmentDoneAt: ia?.reviewedAt ?? ia?.submittedAt ?? null,
          sideEffects: effects
            .filter((x) => x.serviceUserId === p.id)
            .map((x) => ({ id: x.id, label: SIDE_EFFECT_LABEL[x.kind] ?? x.kind, status: x.status, lastError: x.lastError })),
        }),
      );
    }
    return out;
  }

  /** GET /service-users/:id/onboarding (branch-checked by the route and here). */
  async getForServiceUser(actor: RequestUser, serviceUserId: string) {
    await this.orgScope.assertServiceUserInScope(this.orgScope.fromRequestUser(actor), serviceUserId);
    const state = (await this.forPeople(this.prisma, [serviceUserId])).get(serviceUserId);
    if (!state) throw new NotFoundException('Service user not found');
    return { data: state };
  }

  /**
   * GET /onboarding/queue: people still onboarding in the actor's branches (or the branch asked for),
   * optionally at one stage or owned by one person, longest waiting first.
   */
  async queue(actor: RequestUser, query: { locationId?: string; stage?: string; ownerId?: string }) {
    const scope = this.orgScope.fromRequestUser(actor);
    const locationIds = this.orgScope.resolveListLocationIds(scope, query.locationId ?? null);
    if (locationIds && !locationIds.length) return { data: [], meta: { total: 0, byStage: {} } };
    const where: Prisma.ServiceUserWhereInput = {
      deletedAt: null,
      OR: [{ statusId: null }, { status: { code: { notIn: NOT_ONBOARDING } } }],
      ...(locationIds
        ? { AND: [{ OR: [{ locationId: { in: locationIds } }, { assignments: { some: { deletedAt: null, locationId: { in: locationIds } } } }] }] }
        : {}),
    };
    const people = await this.prisma.serviceUser.findMany({ where, select: { id: true, locationId: true, location: { select: { name: true } } }, take: 2000 });
    const states = await this.forPeople(this.prisma, people.map((p) => p.id));
    const branch = new Map(people.map((p) => [p.id, { id: p.locationId, name: p.location?.name ?? null }]));
    const stage = query.stage && (ONBOARDING_STEPS as readonly string[]).includes(query.stage) ? (query.stage as OnboardingStepCode) : null;
    const rows = [...states.values()]
      .filter((s) => !s.complete)
      .filter((s) => !stage || s.stage === stage)
      .filter((s) => !query.ownerId || s.owner.id === query.ownerId)
      .sort((a, b) => b.daysInStage - a.daysInStage)
      .map((s) => ({ ...s, branch: branch.get(s.serviceUserId) ?? { id: null, name: null } }));
    const byStage: Record<string, number> = {};
    for (const s of [...states.values()].filter((x) => !x.complete)) byStage[s.stage] = (byStage[s.stage] ?? 0) + 1;
    return { data: rows, meta: { total: rows.length, byStage } };
  }
}
