import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, Matches } from 'class-validator';

/** SU-1: the first day whose visits are cancelled (default: day of death, else today). */
export class ServiceUserLeftCareDto {
  @ApiPropertyOptional({
    example: '2027-01-15',
    description:
      'YYYY-MM-DD. Default: the day of death for someone who has died, else today.',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'fromDate must be YYYY-MM-DD' })
  fromDate?: string;
}
