import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDate,
  IsIn,
  IsOptional,
  IsString,
  Validate,
  ValidatorConstraint,
  ValidatorConstraintInterface,
  ValidationArguments,
} from 'class-validator';

import {
  ABSENCE_BOOKED_VISIT_CHOICES,
  ABSENCE_OVERLAP_RESOLUTIONS,
  type AbsenceBookedVisitChoice,
  type AbsenceOverlapResolution,
} from '../../employee-absences/dto/employee-absence.dto';

@ValidatorConstraint({ name: 'holidayEndAfterStartUpdate', async: false })
class HolidayEndAfterStartUpdate implements ValidatorConstraintInterface {
  validate(_value: unknown, args: ValidationArguments) {
    const obj = args.object as any;
    const from = obj.startDate as Date | undefined;
    const to = obj.endDate as Date | undefined;
    if (!from || !to) return true;
    return to.getTime() >= from.getTime();
  }
  defaultMessage() {
    return 'endDate must be on or after startDate';
  }
}

export class UpdateEmployeeHolidayDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  startDate?: Date;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  @Validate(HolidayEndAfterStartUpdate)
  endDate?: Date;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  notes?: string;

  @ApiPropertyOptional({
    enum: ABSENCE_OVERLAP_RESOLUTIONS,
    description:
      'When the dates overlap another absence of the same person (Care policies › Overlapping absences): SAVE_ANYWAY keeps both; REPLACE shortens or splits the other record.',
  })
  @IsOptional()
  @IsIn(ABSENCE_OVERLAP_RESOLUTIONS)
  overlapResolution?: AbsenceOverlapResolution;

  @ApiPropertyOptional({
    enum: ABSENCE_BOOKED_VISIT_CHOICES,
    description:
      'Visits booked during the holiday (Care policies › When an absence is recorded): UNASSIGN takes the person off them; KEEP leaves them.',
  })
  @IsOptional()
  @IsIn(ABSENCE_BOOKED_VISIT_CHOICES)
  bookedVisits?: AbsenceBookedVisitChoice;

  @ApiPropertyOptional({
    deprecated: true,
    description: 'Older admin tabs only: true = bookedVisits UNASSIGN, false = KEEP. Use bookedVisits.',
  })
  @IsOptional()
  @IsBoolean()
  applyToSchedule?: boolean;
}

