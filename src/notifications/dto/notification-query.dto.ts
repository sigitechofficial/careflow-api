import { ApiPropertyOptional } from '@nestjs/swagger';
import { NotificationModule, NotificationSeverity, NotificationType } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsDate, IsEnum, IsOptional } from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';

/** "true"/"false" from a query string as a boolean (Type(() => Boolean) reads "false" as true). */
const queryBoolean = ({ value }: { value: unknown }) =>
  value === 'false' || value === false ? false : value === 'true' || value === true ? true : value;

export class NotificationQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  unreadOnly?: boolean;

  @ApiPropertyOptional({ enum: NotificationType })
  @IsOptional()
  @IsEnum(NotificationType)
  type?: NotificationType;

  @ApiPropertyOptional({ enum: NotificationModule })
  @IsOptional()
  @IsEnum(NotificationModule)
  module?: NotificationModule;

  @ApiPropertyOptional({ enum: NotificationSeverity })
  @IsOptional()
  @IsEnum(NotificationSeverity)
  severity?: NotificationSeverity;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  dateFrom?: Date;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  dateTo?: Date;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  includeDismissed?: boolean;

  /** Resolved alerts are listed (as history) unless this is false. */
  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  includeResolved?: boolean;

  @ApiPropertyOptional({ enum: ['createdAt'] })
  @IsOptional()
  @IsEnum(['createdAt'] as const)
  sortBy?: 'createdAt';

  @ApiPropertyOptional({ enum: ['asc', 'desc'] })
  @IsOptional()
  @IsEnum(['asc', 'desc'] as const)
  sortOrder?: 'asc' | 'desc';
}
