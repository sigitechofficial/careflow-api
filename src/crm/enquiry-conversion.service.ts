import { Injectable, Logger } from '@nestjs/common';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { CrmService } from './crm.service';
import { QuotationsService } from './quotations/quotations.service';
import type { ConvertEnquiryDto } from './dto/convert-enquiry.dto';
import { ConversionSideEffectsService, type SideEffectView } from './conversion-side-effects.service';
import type { CareStartOverrideRequest } from '../care-start-readiness/care-start-readiness.service';

/**
 * RP-10: the one conversion flow every entry point launches (enquiry "Convert to service user", Mark
 * as won, a board drop on Won, the quote page). The conversion itself (agreement, person, Won,
 * billing, care start) is one transaction in CrmService.convert; the draft care package from the
 * accepted quote follows, and a failure there is returned, never swallowed.
 */
@Injectable()
export class EnquiryConversionService {
  private readonly log = new Logger(EnquiryConversionService.name);

  constructor(
    private readonly crm: CrmService,
    private readonly quotations: QuotationsService,
    private readonly sideEffects: ConversionSideEffectsService,
  ) {}

  /** The draft care package step as the conversion response has always shown it, from its side effect. */
  private static carePackageOf(effects: SideEffectView[]) {
    const e = effects.find((x) => x.kind === 'CARE_PACKAGE_DRAFT');
    if (!e) return null;
    return { visitPlanId: e.status === 'DONE' ? e.resultId : null, created: e.status === 'DONE', error: e.status === 'DONE' ? null : e.lastError, status: e.status };
  }

  /** Runs the conversion's side effects straight after its commit (failures stay recorded and retried). */
  private async afterCommit(enquiryId: string, serviceUserId: string | null | undefined, actor: RequestUser, meta?: RequestAuditMeta) {
    if (!serviceUserId) return [];
    return this.sideEffects.runForConversion(enquiryId, serviceUserId, actor, meta);
  }

  /** POST /crm/enquiries/:id/initial-assessment: the Pre-admission person, then their draft assessment (outbox). */
  async startInitialAssessment(
    actor: RequestUser,
    enquiryId: string,
    meta?: RequestAuditMeta,
    idempotencyKey?: string | null,
    person: { confirmDuplicate?: boolean } = {},
  ) {
    const r = await this.crm.startInitialAssessment(actor, enquiryId, meta, idempotencyKey, person);
    const sideEffects = await this.afterCommit(enquiryId, r.data.serviceUserId, actor, meta);
    return { ...r, data: { ...r.data, sideEffects } };
  }

  /** "Mark as won" (activate) through the same flow, running its side effects. */
  async activateFromEnquiry(
    actor: RequestUser,
    enquiryId: string,
    meta?: RequestAuditMeta,
    override?: CareStartOverrideRequest,
    idempotencyKey?: string | null,
    person: { confirmDuplicate?: boolean } = {},
  ) {
    const r = await this.crm.activateServiceUserFromEnquiry(actor, enquiryId, meta, override, idempotencyKey, person);
    const sideEffects = await this.afterCommit(enquiryId, r.data.serviceUserId, actor, meta);
    return { ...r, data: { ...r.data, sideEffects } };
  }

  /**
   * The quote page's "Create service user" (after acceptance): the conversion with activation from
   * this accepted version, and its draft care package as a side effect (RP-10 / RP-13).
   */
  async fromQuote(
    actor: RequestUser,
    enquiryId: string,
    versionId: string,
    opts: { createCarePackage: boolean; override?: CareStartOverrideRequest; confirmDuplicate?: boolean },
    meta?: RequestAuditMeta,
  ) {
    const v = await this.quotations.acceptedVersionForConversion(actor, enquiryId, versionId);
    const result = await this.crm.convert(
      actor,
      enquiryId,
      {
        serviceStartDate: v.proposedStartDate,
        quotationVersionId: v.id,
        override: opts.override,
        activate: true,
        action: 'ACTIVATE',
        createCarePackage: opts.createCarePackage,
        confirmDuplicate: opts.confirmDuplicate,
      },
      meta,
    );
    const sideEffects = await this.afterCommit(enquiryId, result.serviceUserId, actor, meta);
    return {
      message: result.created ? 'Service user created' : 'Service user made active',
      data: { serviceUserId: result.serviceUserId, created: result.created, carePackage: EnquiryConversionService.carePackageOf(sideEffects) ?? { created: false, error: null }, billing: result.billing, sideEffects },
    };
  }

  async retrySideEffect(actor: RequestUser, enquiryId: string, effectId: string, meta?: RequestAuditMeta) {
    return this.sideEffects.retry(actor, enquiryId, effectId, meta);
  }

  async convert(actor: RequestUser, enquiryId: string, dto: ConvertEnquiryDto, meta?: RequestAuditMeta, idempotencyKey?: string | null) {
    const result = await this.crm.convert(
      actor,
      enquiryId,
      {
        quotationVersionId: dto.quotationVersionId ?? null,
        commissioning: dto.commissioning
          ? {
              reference: dto.commissioning.reference,
              commissionedBy: dto.commissioning.commissionedBy ?? null,
              confirmedOn: dto.commissioning.confirmedOn ? new Date(dto.commissioning.confirmedOn) : null,
              note: dto.commissioning.note ?? null,
            }
          : null,
        serviceStartDate: dto.serviceStartDate ? new Date(dto.serviceStartDate) : null,
        activate: dto.activate === true,
        override: { reason: dto.overrideReason },
        idempotencyKey,
        createCarePackage: dto.createCarePackage !== false,
        confirmDuplicate: dto.confirmDuplicate === true,
      },
      meta,
    );
    // RP-13: the draft care package was recorded in the conversion's transaction; it is made now,
    // and a failure stays recorded (retried by the job, shown on the person's onboarding), never lost.
    const sideEffects = await this.afterCommit(enquiryId, result.serviceUserId, actor, meta);
    return {
      message: result.created ? 'Service user created from the enquiry' : 'Enquiry converted to its service user',
      data: { ...result, carePackage: EnquiryConversionService.carePackageOf(sideEffects), sideEffects },
    };
  }
}
