import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { TWO_STEP_METHODS, type TwoStepMethod } from '../two-step.util';

export class SignInChallengeDto {
  @ApiProperty()
  @IsUUID()
  challengeId!: string;
}

export class ConfirmEnrolSignInDto extends SignInChallengeDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(30)
  code!: string;

  /** Don't ask for a code on this device again for the number of days in General settings. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  rememberDevice?: boolean;
}

export class VerifySignInCodeDto extends ConfirmEnrolSignInDto {
  @ApiProperty({ enum: TWO_STEP_METHODS })
  @IsIn(TWO_STEP_METHODS)
  method!: TwoStepMethod;
}

export class StartTwoStepSetUpDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  currentPassword!: string;

  /** When an authenticator app is already set up: a code from it, or a recovery code. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(30)
  code?: string;
}

export class TwoStepCodeDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(30)
  code!: string;
}
