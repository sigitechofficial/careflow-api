import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsObject, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';

export class NotificationKindPreferenceItemDto {
  @ApiProperty()
  @IsString()
  @MaxLength(80)
  kind!: string;

  @ApiPropertyOptional() @IsOptional() @IsBoolean() inAppEnabled?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() soundEnabled?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() emailEnabled?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() smsEnabled?: boolean;
}

export class UpdateNotificationKindPreferencesDto {
  @ApiProperty({ type: [NotificationKindPreferenceItemDto] })
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => NotificationKindPreferenceItemDto)
  preferences!: NotificationKindPreferenceItemDto[];
}

export class UpdateNotificationKindSettingDto {
  @ApiProperty()
  @IsBoolean()
  enabled!: boolean;

  /** Required (10+ characters) to turn off a safety-critical kind. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  /** Numbers for this kind, e.g. { "hoursBefore": 24 } (limits per kind). */
  @ApiPropertyOptional({ type: 'object', additionalProperties: { type: 'number' } })
  @IsOptional()
  @IsObject()
  config?: Record<string, number>;
}
