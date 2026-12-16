import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayUnique, IsArray, IsBoolean, IsOptional, IsUUID } from 'class-validator';

export class SetUserLocationsDto {
  @ApiProperty({ type: [String], format: 'uuid' })
  @IsArray()
  @ArrayUnique()
  @IsUUID('4', { each: true })
  locationIds!: string[];

  @ApiPropertyOptional({
    description: 'Save although the person would have no access (care policy "Office users with no access" on Warn).',
  })
  @IsOptional()
  @IsBoolean()
  confirmNoAccess?: boolean;
}
