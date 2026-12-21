import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Headers,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import {
  AnyPermission,
  Permissions,
} from '../common/decorators/permissions.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { getRequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { CrmService } from './crm.service';
import { CreateEnquiryDto } from './dto/create-enquiry.dto';
import { UpdateEnquiryDto } from './dto/update-enquiry.dto';
import { MoveEnquiryDto, RecordAssessmentOutcomeDto, ReopenEnquiryDto, RequestEnquiryConversionDto } from './dto/move-enquiry.dto';
import { EnquiryNoteDto } from './dto/note-enquiry.dto';
import { ListEnquiriesQueryDto } from './dto/list-enquiries-query.dto';
import { EnquiryDuplicatesQueryDto } from './dto/duplicates-query.dto';
import { ConvertEnquiryDto } from './dto/convert-enquiry.dto';
import { ActivateEnquiryServiceUserDto, EnquiryPersonChoiceDto, LinkEnquiryServiceUserDto } from './dto/enquiry-person.dto';
import { EnquiryConversionService } from './enquiry-conversion.service';
import { RecordScopeGuard } from '../common/scope/record-scope.guard';
import { EnquiryScope } from '../common/scope/record-scope.decorator';
import { EnquiryMergeService } from './enquiry-merge.service';
import { EnquiryAssessmentBookingService } from './enquiry-assessment-booking.service';
import { FurtherReferralDto, MergeEnquiryDto } from './dto/enquiry-merge.dto';

@ApiTags('CRM / Enquiries')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, RecordScopeGuard)
@Controller('crm/enquiries')
export class CrmController {
  constructor(
    private readonly service: CrmService,
    private readonly conversion: EnquiryConversionService,
    private readonly merges: EnquiryMergeService,
    private readonly assessmentBooking: EnquiryAssessmentBookingService,
  ) {}

  @Get()
  @AnyPermission('crm.read', 'crm.manage')
  @ApiOperation({ summary: 'List enquiries (branch-scoped)' })
  list(@CurrentUser() user: RequestUser, @Query() query: ListEnquiriesQueryDto) {
    return this.service.list(user, query);
  }

  @Get('summary')
  @AnyPermission('crm.read', 'crm.manage')
  @ApiOperation({ summary: 'Enquiry funnel counts, win rate, follow-ups due, lost reasons' })
  @ApiQuery({ name: 'locationId', required: false })
  summary(@CurrentUser() user: RequestUser, @Query() query: ListEnquiriesQueryDto) {
    return this.service.summary(user, query.locationId);
  }

  @Get('funding-types')
  @AnyPermission('crm.read', 'crm.manage')
  @ApiOperation({ summary: 'Funding types (shared lookup) for the enquiry form' })
  fundingTypes() {
    return this.service.fundingTypes();
  }

  @Get('funders')
  @AnyPermission('crm.read', 'crm.manage')
  @ApiOperation({ summary: 'Active funders (shared lookup) for the funders on a quote' })
  funders() {
    return this.service.funders();
  }

  @Get('care-plans')
  @AnyPermission('crm.read', 'crm.manage')
  @ApiOperation({ summary: 'Published care plans the enquiry form can list under care needs' })
  carePlans() {
    return this.service.carePlans();
  }

  @Get('owners')
  @AnyPermission('crm.read', 'crm.manage')
  @ApiOperation({ summary: 'Office users an enquiry can be assigned to' })
  owners() {
    return this.service.owners();
  }

  @Get('my-assessment-visits')
  @AnyPermission('crm.read', 'crm.manage')
  @ApiOperation({
    summary:
      'B2: assessment visits the signed-in user is the assessor for (My tasks)',
  })
  myAssessmentVisits(@CurrentUser() user: RequestUser) {
    return this.assessmentBooking.myVisits(user);
  }

  /** POST because the name, date of birth, phone and NHS number must not be in a web address (SET-1). */
  @Post('duplicates')
  @HttpCode(200)
  @AnyPermission('crm.read', 'crm.manage')
  @ApiOperation({ summary: 'Possible duplicate enquiries / service users for a person' })
  duplicates(@CurrentUser() user: RequestUser, @Body() body: EnquiryDuplicatesQueryDto) {
    return this.service.duplicates(user, body);
  }

  /** For admin tabs opened before the SET-1 release. TODO remove in the next release. */
  @Get('duplicates')
  @AnyPermission('crm.read', 'crm.manage')
  @ApiOperation({ deprecated: true, summary: 'Use POST. Removed in the next release.' })
  duplicatesFromAddress(@CurrentUser() user: RequestUser, @Query() query: EnquiryDuplicatesQueryDto) {
    return this.service.duplicates(user, query);
  }

  @Get(':id/possible-people')
  @EnquiryScope('id')
  @AnyPermission('crm.read', 'crm.manage')
  @ApiOperation({
    summary: 'A4: existing service users this enquiry is likely about (same check as creating a person)',
  })
  possiblePeople(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.service.possiblePeople(user, id);
  }

  @Post(':id/link-service-user')
  @EnquiryScope('id')
  @Permissions('crm.manage', 'service_users.create')
  @ApiOperation({ summary: 'A4: link the enquiry to an existing service user instead of making a new person' })
  linkServiceUser(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: LinkEnquiryServiceUserDto,
    @Req() req: Request,
  ) {
    return this.service.linkExistingServiceUser(user, id, dto.serviceUserId, getRequestAuditMeta(req));
  }

  @Get(':id')
  @EnquiryScope('id')
  @AnyPermission('crm.read', 'crm.manage')
  @ApiOperation({ summary: 'Get an enquiry with its timeline' })
  async getById(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    const res = await this.service.getById(user, id);
    return { data: { ...res.data, ...(await this.merges.enquiryExtras(id)) } };
  }

  @Post(':id/further-referrals')
  @EnquiryScope('id')
  @Permissions('crm.manage')
  @ApiOperation({ summary: "A4b: add a referral to this person's open enquiry instead of opening a second one" })
  addFurtherReferral(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: FurtherReferralDto,
    @Req() req: Request,
  ) {
    return this.merges.addFurtherReferral(user, id, dto, getRequestAuditMeta(req));
  }

  @Get(':id/possible-duplicates')
  @EnquiryScope('id')
  @AnyPermission('crm.read', 'crm.manage')
  @ApiOperation({ summary: 'A4b: other open enquiries for the same person, side by side, for Merge' })
  possibleDuplicates(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.merges.possibleDuplicates(user, id);
  }

  @Post(':id/merge')
  @EnquiryScope('id')
  @Permissions('crm.manage')
  @ApiOperation({ summary: 'A4b: merge a duplicate open enquiry into this one (the other closes as Merged, not deleted)' })
  merge(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: MergeEnquiryDto,
    @Req() req: Request,
  ) {
    return this.merges.merge(user, id, dto.mergeId, getRequestAuditMeta(req));
  }

  @Post()
  @Permissions('crm.manage')
  @ApiOperation({ summary: 'Capture a new enquiry' })
  async create(
    @CurrentUser() user: RequestUser,
    @Body() dto: CreateEnquiryDto,
    @Req() req: Request,
  ) {
    // B2: a booking warning (assessment time in the past) travels in meta, where the response envelope keeps it.
    const { warning, ...created } = await this.service.create(
      user,
      dto,
      getRequestAuditMeta(req),
    );
    return warning ? { data: created, meta: { warning } } : created;
  }

  @Patch(':id')
  @EnquiryScope('id')
  @Permissions('crm.manage')
  @ApiOperation({ summary: 'Update enquiry details' })
  async update(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: UpdateEnquiryDto,
    @Req() req: Request,
  ) {
    const { warning, ...result } = await this.service.update(
      user,
      id,
      dto,
      getRequestAuditMeta(req),
    );
    return warning ? { ...result, meta: { warning } } : result;
  }

  @Post(':id/move')
  @EnquiryScope('id')
  @Permissions('crm.manage')
  @ApiOperation({ summary: 'Move an enquiry to another pipeline stage (LOST needs a reason)' })
  move(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: MoveEnquiryDto,
    @Req() req: Request,
  ) {
    return this.service.move(user, id, dto, getRequestAuditMeta(req));
  }

  @Post(':id/side-effects/:effectId/retry')
  @EnquiryScope('id')
  @Permissions('crm.manage')
  @ApiOperation({ summary: 'Retry a conversion step that did not complete (draft initial assessment or care package; RP-13)' })
  retrySideEffect(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Param('effectId') effectId: string,
    @Req() req: Request,
  ) {
    return this.conversion.retrySideEffect(user, id, effectId, getRequestAuditMeta(req));
  }

  @Post(':id/assessment-outcome')
  @EnquiryScope('id')
  @Permissions('crm.manage')
  @ApiOperation({ summary: 'Record what happened at the booked assessment visit: attended or did not happen (RP-09)' })
  recordAssessmentOutcome(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: RecordAssessmentOutcomeDto,
    @Req() req: Request,
  ) {
    return this.service.recordAssessmentOutcome(user, id, dto, getRequestAuditMeta(req));
  }

  @Post(':id/reopen')
  @EnquiryScope('id')
  @Permissions('crm.manage', 'crm.enquiries.reopen')
  @ApiOperation({ summary: 'Reopen a lost enquiry at an open stage, with a reason (RP-05; audited)' })
  reopen(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: ReopenEnquiryDto,
    @Req() req: Request,
  ) {
    return this.service.reopen(user, id, dto, getRequestAuditMeta(req));
  }

  @Post(':id/request-conversion')
  @EnquiryScope('id')
  @Permissions('crm.manage')
  @ApiOperation({ summary: 'Ask the roles that can convert enquiries to convert this one (RP-05; raises tasks)' })
  requestConversion(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: RequestEnquiryConversionDto,
    @Req() req: Request,
  ) {
    return this.service.requestConversion(user, id, dto, getRequestAuditMeta(req));
  }

  @Post(':id/convert')
  @EnquiryScope('id')
  @Permissions('crm.manage', 'service_users.create')
  @ApiOperation({
    summary:
      'Convert the enquiry to a service user (RP-10): accepted quote or commissioning confirmation, person (Pre-admission, or Active with care-start readiness), Won, billing from the quote, draft care package',
  })
  convert(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: ConvertEnquiryDto,
    @Req() req: Request,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.conversion.convert(user, id, dto, getRequestAuditMeta(req), idempotencyKey);
  }

  @Post(':id/initial-assessment')
  @EnquiryScope('id')
  @Permissions('crm.manage', 'service_users.create')
  @AnyPermission('service_users.initial_assessment.create', 'service_users.update')
  @ApiOperation({
    summary: 'Link a Pre-admission service user (made from the enquiry if needed) for the full initial assessment',
  })
  startInitialAssessment(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: EnquiryPersonChoiceDto,
    @Req() req: Request,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.conversion.startInitialAssessment(user, id, getRequestAuditMeta(req), idempotencyKey, {
      confirmDuplicate: dto?.confirmDuplicate === true,
    });
  }

  @Post(':id/pre-admission')
  @EnquiryScope('id')
  @Permissions('crm.manage', 'service_users.create')
  @ApiOperation({
    summary: 'Link a Pre-admission service user made from the enquiry (no assessment), to add its details',
  })
  createPreAdmission(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: EnquiryPersonChoiceDto,
    @Req() req: Request,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.service.createPreAdmissionServiceUser(user, id, getRequestAuditMeta(req), idempotencyKey, {
      confirmDuplicate: dto?.confirmDuplicate === true,
    });
  }

  @Post(':id/activate-service-user')
  @EnquiryScope('id')
  @Permissions('crm.manage', 'service_users.create')
  @ApiOperation({
    summary: 'Mark the enquiry Won and make its person an active service user (created from the enquiry if needed)',
  })
  activateServiceUser(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: ActivateEnquiryServiceUserDto,
    @Req() req: Request,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.conversion.activateFromEnquiry(user, id, getRequestAuditMeta(req), { reason: dto.overrideReason }, idempotencyKey, {
      confirmDuplicate: dto.confirmDuplicate === true,
    });
  }

  @Post(':id/notes')
  @EnquiryScope('id')
  @Permissions('crm.manage')
  @ApiOperation({ summary: 'Add a timeline note to an enquiry' })
  addNote(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: EnquiryNoteDto,
    @Req() req: Request,
  ) {
    return this.service.addNote(user, id, dto, getRequestAuditMeta(req));
  }

  @Delete(':id')
  @EnquiryScope('id')
  @Permissions('crm.manage')
  @ApiOperation({ summary: 'Soft-delete an enquiry' })
  remove(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Req() req: Request,
  ) {
    return this.service.remove(user, id, getRequestAuditMeta(req));
  }
}
