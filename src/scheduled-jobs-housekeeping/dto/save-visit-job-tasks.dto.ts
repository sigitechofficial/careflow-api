import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export class SaveVisitJobTaskItemDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Planner assignment id (planned tasks)' })
  @IsOptional()
  @IsUUID()
  assignmentId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Catalogue task id (extra / ad-hoc tasks)' })
  @IsOptional()
  @IsUUID()
  taskCatalogueTaskId?: string;

  @ApiPropertyOptional({ description: 'True when recording a task not planned for this round' })
  @IsOptional()
  @IsBoolean()
  isExtra?: boolean;

  @ApiProperty()
  @IsBoolean()
  isCompleted!: boolean;

  /**
   * Same outcomes as carer mobile save-task API.
   * When set, encodes notes/recordedValue markers and treats PARTIAL/DECLINED as addressed.
   */
  @ApiPropertyOptional({ enum: ['COMPLETED', 'PARTIAL', 'DECLINED', 'completed', 'partial', 'declined'] })
  @IsOptional()
  @IsString()
  @IsIn(['COMPLETED', 'PARTIAL', 'DECLINED', 'completed', 'partial', 'declined'])
  outcome?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  outcomeReasonCode?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  recordedValue?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  notes?: string;

  @ApiPropertyOptional({
    enum: ['GIVEN', 'DECLINED', 'NOT_ASKED'],
    description: 'TK8: consent for a consent-flagged task, when asked per task',
  })
  @IsOptional()
  @IsIn(['GIVEN', 'DECLINED', 'NOT_ASKED'])
  consent?: 'GIVEN' | 'DECLINED' | 'NOT_ASKED';
}

export class SaveVisitJobTasksDto {
  @ApiProperty({ type: [SaveVisitJobTaskItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => SaveVisitJobTaskItemDto)
  tasks!: SaveVisitJobTaskItemDto[];
}
