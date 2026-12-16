import { Body, Controller, ForbiddenException, Get, HttpCode, HttpStatus, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { Public } from '../common/decorators/public.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { AllowIndependentReviewer } from '../common/auth/independent-reviewer';
import { AuthService } from './auth.service';
import { TwoStepService } from './two-step/two-step.service';
import { ConfirmEnrolSignInDto, SignInChallengeDto, VerifySignInCodeDto } from './two-step/dto/two-step.dto';
import { LoginDto } from './dto/login.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { TemporaryInspectorLoginDto } from './dto/temporary-inspector-login.dto';
import { ServiceUserPortalLoginDto } from './dto/service-user-portal-login.dto';

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly twoStep: TwoStepService,
  ) {}

  @Public()
  @Post('login')
  @Throttle({ default: { limit: 21, ttl: 60_000 } })
  login(@Body() dto: LoginDto, @Req() req: Request) {
    return this.authService.login(dto, req);
  }

  // SEC-1: the second step, after a right password (POST login answers with a challengeId and no tokens).

  @Public()
  @Post('login/verify')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 21, ttl: 60_000 } })
  verifySignInCode(@Body() dto: VerifySignInCodeDto, @Req() req: Request) {
    return this.authService.verifySignInCode(dto, req);
  }

  @Public()
  @Post('login/email-code')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async emailSignInCode(@Body() dto: SignInChallengeDto) {
    return { message: 'Code sent', data: await this.twoStep.sendEmailCode(dto.challengeId) };
  }

  @Public()
  @Post('login/set-up')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async beginEnrolAtSignIn(@Body() dto: SignInChallengeDto) {
    return { data: await this.twoStep.beginEnrolAtSignIn(dto.challengeId) };
  }

  @Public()
  @Post('login/set-up/confirm')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 21, ttl: 60_000 } })
  confirmEnrolAtSignIn(@Body() dto: ConfirmEnrolSignInDto, @Req() req: Request) {
    return this.authService.confirmEnrolAtSignIn(dto, req);
  }

  @Public()
  @Post('login/temporary-inspector')
  @Throttle({ default: { limit: 21, ttl: 60_000 } })
  temporaryInspectorLogin(@Body() dto: TemporaryInspectorLoginDto, @Req() req: Request) {
    return this.authService.temporaryInspectorLogin(dto, req);
  }

  @Public()
  @Post('service-user/login')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  serviceUserPortalLogin(@Body() dto: ServiceUserPortalLoginDto, @Req() req: Request) {
    return this.authService.serviceUserPortalLogin(dto, req);
  }

  // There is deliberately no public POST /auth/register. Office logins are only made by an
  // administrator (POST /users, or from a staff record), never by self-registration.

  @Public()
  @Post('refresh')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  refresh(@Body() dto: RefreshTokenDto, @Req() req: Request) {
    return this.authService.refresh(dto, req);
  }

  @Post('forgot-password')
  @Public()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 15 * 60_000 } })
  forgotPassword(@Body() dto: ForgotPasswordDto, @Req() req: Request) {
    return this.authService.forgotPassword(dto, req);
  }

  @Post('reset-password')
  @Public()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 15, ttl: 60_000 } })
  resetPassword(@Body() dto: ResetPasswordDto, @Req() req: Request) {
    return this.authService.resetPassword(dto, req);
  }

  @Post('change-password')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @AllowIndependentReviewer()
  changePassword(@CurrentUser() user: RequestUser, @Body() dto: ChangePasswordDto, @Req() req: Request) {
    if (user.accountKind === 'temporary_inspector' || user.accountKind === 'service_user' || user.accountKind === 'employee') {
      throw new ForbiddenException('Password change is not available for this account type');
    }
    return this.authService.changePassword(user.id, dto, req);
  }

  @Post('logout')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @AllowIndependentReviewer()
  logout(@CurrentUser() user: RequestUser, @Req() req: Request) {
    return this.authService.logout(user, req);
  }

  @Get('me')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @AllowIndependentReviewer()
  me(@CurrentUser() user: RequestUser) {
    return { data: user };
  }

  @Patch('me')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @AllowIndependentReviewer()
  updateMe(@CurrentUser() user: RequestUser, @Body() dto: UpdateProfileDto, @Req() req: Request) {
    if (user.accountKind === 'temporary_inspector' || user.accountKind === 'service_user' || user.accountKind === 'employee') {
      throw new ForbiddenException('Profile update is not available for this account type');
    }
    return this.authService.updateProfile(user.id, dto, req);
  }

  @Get('me/login-history')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @AllowIndependentReviewer()
  myLoginHistory(@CurrentUser() user: RequestUser) {
    if (user.accountKind === 'service_user' || user.accountKind === 'employee') {
      throw new ForbiddenException('Login history is not available for this account type');
    }
    return this.authService.getMyLoginHistory(user.id);
  }
}
