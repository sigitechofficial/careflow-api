import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayUnique, IsArray, IsBoolean, IsOptional, IsString } from 'class-validator';

export class SetUserRolesDto {
  @ApiProperty({ type: [String], example: ['Branch Admin'] })
  @IsArray()
  @ArrayUnique()
  @IsString({ each: true })
  roleNames!: string[];

  @ApiPropertyOptional({
    description: 'Save although the person would have no access (care policy "Office users with no access" on Warn).',
  })
  @IsOptional()
  @IsBoolean()
  confirmNoAccess?: boolean;
}
