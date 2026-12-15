import { ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { IsBoolean, IsOptional } from 'class-validator';
import { CreateCalendarEventTypeDto } from './create-calendar-event-type.dto';

export class UpdateCalendarEventTypeDto extends PartialType(
  CreateCalendarEventTypeDto,
) {
  @ApiPropertyOptional({
    description:
      'Switched off: no longer offered for new events. Existing events keep it.',
  })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
