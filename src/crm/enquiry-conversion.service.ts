import { Injectable, Logger } from '@nestjs/common';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { CrmService } from './crm.service';
import { QuotationsService } from './quotations/quotations.service';
import type { ConvertEnquiryDto } from './dto/convert-enquiry.dto';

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
  ) {}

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
      },
      meta,
    );
    let carePackage: { visitPlanId: string | null; created: boolean; error: string | null } | null = null;
    if (result.quotationVersionId && dto.createCarePackage !== false) {
      carePackage = await this.quotations.carePackageForConversion(actor, enquiryId, result.quotationVersionId, meta).catch((e: unknown) => {
        const error = e instanceof Error ? e.message : 'The draft care package could not be made';
        this.log.warn(`Draft care package not created on converting enquiry ${enquiryId}: ${error}`);
        return { visitPlanId: null, created: false, error };
      });
    }
    return {
      message: result.created ? 'Service user created from the enquiry' : 'Enquiry converted to its service user',
      data: { ...result, carePackage },
    };
  }
}
