import { Body, Controller, Delete, ForbiddenException, Get, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { AllowIndependentReviewer } from '../../common/auth/independent-reviewer';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { RequestUser } from '../../common/decorators/current-user.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { StartTwoStepSetUpDto, TwoStepCodeDto } from './dto/two-step.dto';
import { TwoStepService } from './two-step.service';

/** Two-step sign-in is for office accounts only. */
function officeUserId(user: RequestUser): string {
  if (user.accountKind && user.accountKind !== 'user')
    throw new ForbiddenException('Two-step sign-in is not available for this account type');
  return user.id;
}

@ApiTags('Auth')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('auth/me/two-step')
export class MyTwoStepController {
  constructor(
    private readonly twoStep: TwoStepService,
    private readonly audit: AuditLogsService,
  ) {}

  @Get()
  @AllowIndependentReviewer()
  async status(@CurrentUser() user: RequestUser) {
    return { data: await this.twoStep.status(officeUserId(user)) };
  }

  @Post('set-up')
  @AllowIndependentReviewer()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Start setting up an authenticator app (needs the current password, and a code when one is set up)' })
  async begin(@CurrentUser() user: RequestUser, @Body() dto: StartTwoStepSetUpDto, @Req() req: Request) {
    return { data: await this.twoStep.beginSetUp(officeUserId(user), dto, this.audit.getRequestMeta(req)) };
  }

  @Post('set-up/confirm')
  @AllowIndependentReviewer()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async confirm(@CurrentUser() user: RequestUser, @Body() dto: TwoStepCodeDto, @Req() req: Request) {
    const data = await this.twoStep.confirmSetUp(officeUserId(user), dto.code, this.audit.getRequestMeta(req));
    return { message: 'Authenticator app set up', data };
  }

  @Post('recovery-codes')
  @AllowIndependentReviewer()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async recoveryCodes(@CurrentUser() user: RequestUser, @Body() dto: StartTwoStepSetUpDto, @Req() req: Request) {
    const data = await this.twoStep.replaceRecoveryCodes(officeUserId(user), dto, this.audit.getRequestMeta(req));
    return { message: 'New recovery codes created', data };
  }

  @Delete('devices/:id')
  @AllowIndependentReviewer()
  async forget(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    await this.twoStep.forgetDevice(officeUserId(user), id, this.audit.getRequestMeta(req));
    return { message: 'Device removed', data: { id } };
  }
}

@ApiTags('Users')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('users')
export class OfficeTwoStepController {
  constructor(
    private readonly twoStep: TwoStepService,
    private readonly audit: AuditLogsService,
  ) {}

  @Post(':id/two-step/reset')
  @Permissions('users.create')
  @ApiOperation({ summary: 'Reset someone’s two-step sign-in when they lost their phone (audited; never your own)' })
  reset(@CurrentUser() actor: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    return this.twoStep.officeReset(actor, id, this.audit.getRequestMeta(req));
  }
}
