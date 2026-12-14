import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { CarePolicyService } from '../care-policies/care-policy.service';
import { EmployeeEmergencyContactsService } from '../employee-emergency-contacts/employee-emergency-contacts.service';
import { CreateEmergencyContactDto } from '../employee-emergency-contacts/dto/create-emergency-contact.dto';
import { UpdateEmergencyContactDto } from '../employee-emergency-contacts/dto/update-emergency-contact.dto';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { getRequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { EmployeeAppAuthGuard } from './guards/employee-app-auth.guard';
import { EmployeeAppProfileService } from './employee-app-profile.service';

/**
 * Carer "My profile", scoped to JWT employeeId. Read-only, except the carer's own emergency contacts
 * (ME-P2, D42; setting CARER_EDITS_EMERGENCY_CONTACTS).
 */
@ApiTags('Employee App Profile')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, EmployeeAppAuthGuard)
@Controller('employee-app/me')
export class EmployeeAppProfileController {
  constructor(
    private readonly profileService: EmployeeAppProfileService,
    private readonly emergencyContacts: EmployeeEmergencyContactsService,
    private readonly carePolicies: CarePolicyService,
  ) {}

  /** ME-P2: CARER_EDITS_EMERGENCY_CONTACTS (default yes). */
  private async canEditContacts(): Promise<boolean> {
    return (await this.carePolicies.value<string>('CARER_EDITS_EMERGENCY_CONTACTS', {})) !== 'NO';
  }

  private async assertCanEditContacts() {
    if (!(await this.canEditContacts())) {
      throw new ForbiddenException('Ask the office to change your emergency contacts.');
    }
  }

  @Post('emergency-contacts')
  @ApiOperation({ summary: 'Add one of my emergency contacts (setting: carers can change their own emergency contacts)' })
  async addEmergencyContact(@CurrentUser() user: RequestUser, @Body() dto: CreateEmergencyContactDto, @Req() req: Request) {
    await this.assertCanEditContacts();
    return this.emergencyContacts.create(user.id, user.employeeId!, dto, getRequestAuditMeta(req));
  }

  @Patch('emergency-contacts/:contactId')
  @ApiOperation({ summary: 'Correct one of my emergency contacts' })
  async updateEmergencyContact(
    @CurrentUser() user: RequestUser,
    @Param('contactId', ParseUUIDPipe) contactId: string,
    @Body() dto: UpdateEmergencyContactDto,
    @Req() req: Request,
  ) {
    await this.assertCanEditContacts();
    return this.emergencyContacts.update(user.id, user.employeeId!, contactId, dto, getRequestAuditMeta(req));
  }

  @Delete('emergency-contacts/:contactId')
  @ApiOperation({ summary: 'Remove one of my emergency contacts' })
  async removeEmergencyContact(
    @CurrentUser() user: RequestUser,
    @Param('contactId', ParseUUIDPipe) contactId: string,
    @Req() req: Request,
  ) {
    await this.assertCanEditContacts();
    return this.emergencyContacts.remove(user.id, user.employeeId!, contactId, getRequestAuditMeta(req));
  }

  @Get('profile')
  @ApiOperation({
    summary: 'My full profile (read-only)',
    description:
      'Personal details, employment, current-period earnings, leave this year, HR documents, compliance checklist, training, certifications, skills, reviews and working pattern.',
  })
  async myProfile(@CurrentUser() user: RequestUser) {
    const profile = await this.profileService.getMyProfile(user.employeeId!);
    // ME-P2: the app shows or hides add / edit / remove from this, before the carer tries.
    return { ...profile, data: { ...profile.data, canEditEmergencyContacts: await this.canEditContacts() } };
  }

  @Get('incidents')
  @ApiOperation({
    summary: 'Incidents I reported (read-only status)',
    description: 'Reference, category, severity, status and who it was about. No review or investigation detail.',
  })
  myIncidents(@CurrentUser() user: RequestUser) {
    return this.profileService.getMyIncidents(user.employeeId!);
  }

  @Get('documents/:documentId/download')
  @ApiOperation({ summary: 'Download one of my HR documents' })
  async downloadDocument(
    @CurrentUser() user: RequestUser,
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const file = await this.profileService.getMyDocumentFile(
      user.employeeId!,
      documentId,
      getRequestAuditMeta(req),
    );
    res.setHeader('Content-Type', file.mimeType);
    return res.download(file.path, file.name);
  }

  @Get('compliance-documents/:documentId/download')
  @ApiOperation({ summary: 'Download one of my compliance evidence files' })
  async downloadComplianceDocument(
    @CurrentUser() user: RequestUser,
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const file = await this.profileService.getMyComplianceDocumentFile(
      user.employeeId!,
      documentId,
      getRequestAuditMeta(req),
    );
    res.setHeader('Content-Type', file.mimeType);
    return res.download(file.path, file.name);
  }
}
