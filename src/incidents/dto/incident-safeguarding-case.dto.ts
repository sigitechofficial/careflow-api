import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';

/** SG-1: open a safeguarding case for an incident, or link it to an open one. */
export class IncidentSafeguardingCaseDto {
  @ApiPropertyOptional({
    description: 'An open case to link to; leave out to open a new case.',
  })
  @IsOptional()
  @IsUUID()
  caseId?: string;
}
